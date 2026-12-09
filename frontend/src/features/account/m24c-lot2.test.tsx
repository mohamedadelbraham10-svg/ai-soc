// Mission 24C — Lot 2 : cache (M24A-04) et mots de passe (M24A-05) côté interface.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { apiRequest } from '../../lib/api';

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const admin = {
  id: '64a100000000000000000001',
  email: 'admin@example.test',
  displayName: 'Administratrice',
  role: 'admin',
  active: true,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
};
const analyst = { ...admin, id: '64a100000000000000000002', email: 'analyst@example.test', displayName: 'Analyste', role: 'analyst' };

afterEach(() => vi.unstubAllGlobals());

describe('M24A-04 — requêtes de l’interface', () => {
  it('demandent explicitement à ne pas utiliser le cache HTTP', async () => {
    const fetchMock = vi.fn(async () => response(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await apiRequest('/auth/me');
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/me', expect.objectContaining({ cache: 'no-store', credentials: 'same-origin' }));
  });
});

describe('M24A-05 — changement de mot de passe', () => {
  function stubFetch(passwordResponse: ReturnType<typeof response>) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') return response(200, { user: analyst });
      if (url === '/api/v1/auth/password') return passwordResponse;
      return response(200, { summary: null });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('est accessible depuis l’accueil et envoie l’ancien et le nouveau mot de passe', async () => {
    window.history.replaceState({}, '', '/');
    const fetchMock = stubFetch(response(204, undefined));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Changer mon mot de passe' }));

    await user.type(screen.getByLabelText('Mot de passe actuel'), 'ancien-mot-de-passe');
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'nouveau-mot-de-passe-solide');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'nouveau-mot-de-passe-solide');
    await user.click(screen.getByRole('button', { name: 'Modifier le mot de passe' }));

    expect(await screen.findByText('Mot de passe modifié. Les autres sessions de ce compte ont été fermées.')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/v1/auth/password') as unknown as [string, RequestInit];
    expect(call[1].method).toBe('POST');
    expect(JSON.parse(String(call[1].body))).toEqual({ currentPassword: 'ancien-mot-de-passe', newPassword: 'nouveau-mot-de-passe-solide' });
    expect(new Headers(call[1].headers).get('X-CSRF-Guard')).toBe('1');
    expect(screen.getByLabelText('Mot de passe actuel')).toHaveValue('');
  });

  it('n’envoie rien si la confirmation diffère', async () => {
    window.history.replaceState({}, '', '/account/password');
    const fetchMock = stubFetch(response(204, undefined));
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText('Mot de passe actuel'), 'ancien-mot-de-passe');
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'nouveau-mot-de-passe-solide');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'autre-mot-de-passe-solide');
    await user.click(screen.getByRole('button', { name: 'Modifier le mot de passe' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Les deux saisies du nouveau mot de passe sont différentes.');
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/v1/auth/password')).toBe(false);
  });

  it('affiche le refus du serveur (ancien mot de passe incorrect)', async () => {
    window.history.replaceState({}, '', '/account/password');
    stubFetch(response(400, { error: { code: 'INVALID_CURRENT_PASSWORD', message: 'Le mot de passe actuel est incorrect.' } }));
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText('Mot de passe actuel'), 'mauvais');
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'nouveau-mot-de-passe-solide');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'nouveau-mot-de-passe-solide');
    await user.click(screen.getByRole('button', { name: 'Modifier le mot de passe' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Le mot de passe actuel est incorrect.');
  });
});

describe('M24A-05 — réinitialisation par un administrateur', () => {
  it('est proposée pour les autres comptes seulement et envoie le nouveau mot de passe', async () => {
    window.history.replaceState({}, '', '/admin');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') return response(200, { user: admin });
      if (url === '/api/v1/admin/users') return response(200, { users: [admin, analyst] });
      if (url === `/api/v1/admin/users/${analyst.id}/password` && init?.method === 'PUT') return response(204, undefined);
      return response(404, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<App />);

    const analystRow = (await screen.findByText('analyst@example.test')).closest('tr')!;
    const adminRow = screen.getByText('admin@example.test').closest('tr')!;
    expect(within(adminRow).queryByRole('button', { name: 'Réinitialiser le mot de passe' })).not.toBeInTheDocument();

    await user.click(within(analystRow).getByRole('button', { name: 'Réinitialiser le mot de passe' }));
    await user.type(screen.getByLabelText('Nouveau mot de passe de Analyste'), 'mot-de-passe-reinitialise');
    await user.click(within(analystRow).getByRole('button', { name: 'Enregistrer' }));

    expect(await screen.findByText('Mot de passe réinitialisé pour Analyste. Ses sessions ont été fermées.')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/password') && init?.method === 'PUT') as unknown as [string, RequestInit];
    expect(JSON.parse(String(call[1].body))).toEqual({ password: 'mot-de-passe-reinitialise' });
    expect(screen.queryByLabelText('Nouveau mot de passe de Analyste')).not.toBeInTheDocument();
  });
});
