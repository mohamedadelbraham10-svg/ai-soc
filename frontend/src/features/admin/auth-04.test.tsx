// Mission AUTH-04 — inscription avec Google côté interface : message au visiteur, décision de l'administrateur.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

function response(status: number, body?: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
const dates = { createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z' };
const admin = { id: '64a100000000000000000001', email: 'admin@example.test', displayName: 'Administratrice', role: 'admin', active: true, ...dates };
const requested = { id: '64a100000000000000000009', email: 'nouvelle@gmail.test', displayName: 'nouvelle', role: 'viewer', active: false, pendingApproval: true, ...dates };

afterEach(() => vi.unstubAllGlobals());

describe('AUTH-04 — écran de connexion', () => {
  it.each([
    ['pending', /attend la validation d’un administrateur/],
    ['signup_full', /momentanément suspendues/],
  ])('explique le résultat « %s »', async (result, text) => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => (
      String(input).endsWith('/auth/google') ? response(200, { available: true }) : response(401, { error: { code: 'UNAUTHENTICATED', message: 'x' } }))));
    window.history.replaceState({}, '', `/login?google=${result}`);
    render(<App />);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(await screen.findByText(/Première visite/)).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });
});

describe('Page Utilisateurs — mot de passe de l’administrateur connecté', () => {
  it('sa propre ligne mène à « Changer mon mot de passe », sans réinitialisation', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/auth/me') return response(200, { user: admin });
      if (String(input) === '/api/v1/admin/users') return response(200, { users: [admin] });
      return response(404, {});
    }));
    window.history.replaceState({}, '', '/admin');
    render(<App />);
    const user = userEvent.setup();
    const row = (await screen.findByText('admin@example.test')).closest('tr')!;
    expect(within(row).queryByRole('button', { name: 'Réinitialiser le mot de passe' })).not.toBeInTheDocument();
    await user.click(within(row).getByRole('link', { name: 'Changer mon mot de passe' }));
    expect(await screen.findByLabelText('Mot de passe actuel')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/account/password');
  });
});

describe('AUTH-04 — administration', () => {
  it.each([
    ['Accepter', true, 'Inscription de nouvelle acceptée.', 'Actif'],
    ['Refuser', false, 'Inscription de nouvelle refusée.', 'Désactivé'],
  ])('« %s » une demande, affichée en tête de liste', async (button, active, message, state) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/v1/auth/me') return response(200, { user: admin });
      if (init?.method === 'PATCH') return response(200, { user: { ...requested, pendingApproval: undefined, active } });
      if (String(input) === '/api/v1/admin/users') return response(200, { users: [admin, requested] });
      return response(404, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState({}, '', '/admin');
    render(<App />);
    const user = userEvent.setup();

    expect(await screen.findByText(/Une demande d’inscription attend/)).toBeInTheDocument();
    const row = screen.getAllByRole('row')[1]!;
    expect(within(row).getByText('nouvelle@gmail.test')).toBeInTheDocument();
    expect(within(row).getByText('En attente')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Réinitialiser le mot de passe' })).not.toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: button }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(call?.[1]?.body).toBe(JSON.stringify({ active }));
    const updated = screen.getByText('nouvelle@gmail.test').closest('tr')!;
    expect(within(updated).getByText(state)).toBeInTheDocument();
    expect(screen.queryByText(/demande d’inscription attend/i)).not.toBeInTheDocument();
  });
});
