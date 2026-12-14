import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

type MockResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};

function response(status: number, body: unknown): MockResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * Mission AUTH-02 : l'écran de connexion demande aussi si Google est proposé. Cette question est
 * traitée à part ; tous les autres appels vont à `fetchMock`, dans l'ordre prévu par le test.
 */
function stubLoginFetch(fetchMock: (...args: [RequestInfo | URL, RequestInit?]) => unknown) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => (
    String(input) === '/api/v1/auth/google' ? response(200, { available: false }) : fetchMock(input, init)));
}

const viewer = {
  id: 'user-viewer', email: 'viewer@example.test', displayName: 'Lecteur', role: 'viewer' as const,
};
const admin = {
  id: 'user-admin', email: 'admin@example.test', displayName: 'Administratrice', role: 'admin' as const,
};

describe('régressions Sprint 1 — authentification et rôles', () => {
  beforeEach(() => window.history.replaceState({}, '', '/'));
  afterEach(() => vi.unstubAllGlobals());

  it('redirige un visiteur non connecté vers le formulaire', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(401, {
      error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/me', expect.objectContaining({ credentials: 'same-origin' }));
  });

  it('protège aussi la route des imports pour un visiteur non connecté', async () => {
    window.history.replaceState({}, '', '/imports');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(401, {
      error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
    })));

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Imports de données' })).not.toBeInTheDocument();
  });

  it('montre le message générique d’identifiants invalides', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(401, { error: { message: 'Authentification requise.' } }))
      .mockResolvedValueOnce(response(401, { error: { message: 'Email ou mot de passe invalide.' } }));
    stubLoginFetch(fetchMock);
    const user = userEvent.setup();

    render(<App />);
    await screen.findByRole('heading', { name: 'Connexion' });
    await user.type(screen.getByLabelText('Adresse email'), 'unknown@example.test');
    await user.type(screen.getByLabelText('Mot de passe'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Email ou mot de passe invalide.');
  });

  it('affiche puis masque le mot de passe sans envoyer le formulaire', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(401, { error: { message: 'Authentification requise.' } }))
      .mockResolvedValueOnce(response(401, { error: { message: 'Email ou mot de passe invalide.' } }));
    stubLoginFetch(fetchMock);
    const user = userEvent.setup();

    render(<App />);
    await screen.findByRole('heading', { name: 'Connexion' });
    const password = screen.getByLabelText('Mot de passe');
    await user.type(password, 'a-long-test-password');
    expect(password).toHaveAttribute('type', 'password');

    await user.click(screen.getByRole('button', { name: 'Afficher le mot de passe' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(password).toHaveValue('a-long-test-password');

    await user.click(screen.getByRole('button', { name: 'Masquer le mot de passe' }));
    expect(password).toHaveAttribute('type', 'password');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // L'envoi masque de nouveau un mot de passe laissé visible.
    await user.click(screen.getByRole('button', { name: 'Afficher le mot de passe' }));
    await user.type(screen.getByLabelText('Adresse email'), 'unknown@example.test');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    await screen.findByRole('alert');
    expect(password).toHaveAttribute('type', 'password');
  });

  it('connecte l’utilisateur et conserve le marqueur CSRF sur le POST', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(401, { error: { message: 'Authentification requise.' } }))
      .mockResolvedValueOnce(response(200, { user: viewer }));
    stubLoginFetch(fetchMock);
    const user = userEvent.setup();

    render(<App />);
    await screen.findByRole('heading', { name: 'Connexion' });
    await user.type(screen.getByLabelText('Adresse email'), viewer.email);
    await user.type(screen.getByLabelText('Mot de passe'), 'a-long-test-password');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));

    expect(await screen.findByText('Bonjour Lecteur.')).toBeInTheDocument();
    const requestInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(new Headers(requestInit.headers).get('X-CSRF-Guard')).toBe('1');
  });

  it('masque la route admin à viewer et la montre à admin', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, { user: viewer }));
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState({}, '', '/admin');
    const { unmount } = render(<App />);
    expect(await screen.findByText('Bonjour Lecteur.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Gestion des utilisateurs' })).not.toBeInTheDocument());
    unmount();

    vi.unstubAllGlobals();
    window.history.replaceState({}, '', '/admin');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') return response(200, { user: admin });
      if (url === '/api/v1/admin/users') return response(200, { users: [admin] });
      return response(404, {});
    }));
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Gestion des utilisateurs' })).toBeInTheDocument();
  });

  it('ferme localement la session après un logout réussi', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') return response(200, { user: viewer });
      if (url === '/api/v1/dashboard/summary') return response(200, { summary: { totalEvents: 0, totalPredictions: 0, anomalySignals: 0, normalPredictions: 0 } });
      if (url === '/api/v1/auth/logout') return response(204, {});
      return response(404, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();

    render(<App />);
    expect(await screen.findByText('Bonjour Lecteur.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Se déconnecter' }));

    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/v1/auth/logout')).toBe(true);
  });
});
