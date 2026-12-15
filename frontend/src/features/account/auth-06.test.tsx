// Mission AUTH-06 — compte créé avec Google : rappel, premier mot de passe, retrait de Google bloqué.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

function response(status: number, body?: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
const base = { id: '64a100000000000000000007', email: 'nouvelle@gmail.test', displayName: 'nouvelle', role: 'viewer' };

function stubApi(routes: Record<string, () => ReturnType<typeof response>>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const handler = routes[`${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`];
    return handler ? handler() : response(404, { error: { code: 'NOT_FOUND', message: 'x' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
function open(path: string) {
  window.history.replaceState({}, '', path);
  render(<App />);
  return userEvent.setup();
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('AUTH-06 — compte créé avec Google', () => {
  it('rappel affiché, puis premier mot de passe sans « mot de passe actuel »', async () => {
    let passwordless = true;
    const fetchMock = stubApi({
      'GET /auth/me': () => response(200, { user: passwordless ? { ...base, passwordless: true } : base }),
      'POST /auth/password/first': () => { passwordless = false; return response(204); },
    });
    const user = open('/');
    await user.click(await screen.findByRole('link', { name: 'Choisir un mot de passe' }));
    expect(await screen.findByRole('heading', { name: 'Choisir un mot de passe' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Mot de passe actuel')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'premier-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'premier-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText(/Mot de passe enregistré/)).toBeInTheDocument();
    expect(screen.getByLabelText('Mot de passe actuel')).toBeInTheDocument();
    expect(screen.queryByText(/n’a pas encore de mot de passe/)).not.toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/auth/password/first'));
    expect(call?.[1]?.body).toBe(JSON.stringify({ newPassword: 'premier-mot-de-passe' }));
  });

  it('saisies différentes : rien n’est envoyé', async () => {
    const fetchMock = stubApi({ 'GET /auth/me': () => response(200, { user: { ...base, passwordless: true } }) });
    const user = open('/account/password');
    await user.type(await screen.findByLabelText('Nouveau mot de passe'), 'premier-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'autre-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText(/différentes/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/auth/password/first'))).toBe(false);
  });

  it('connexion trop ancienne : message du serveur affiché', async () => {
    stubApi({
      'GET /auth/me': () => response(200, { user: { ...base, passwordless: true } }),
      'POST /auth/password/first': () => response(403, { error: { code: 'RECENT_LOGIN_REQUIRED', message: 'Par sécurité, reconnecte-toi avec Google puis recommence.' } }),
    });
    const user = open('/account/password');
    await user.type(await screen.findByLabelText('Nouveau mot de passe'), 'premier-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'premier-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText(/reconnecte-toi avec Google/)).toBeInTheDocument();
  });

  it('page Compte Google : pas de retrait possible, lien vers le mot de passe', async () => {
    stubApi({
      'GET /auth/me': () => response(200, { user: { ...base, passwordless: true } }),
      'GET /auth/google/link': () => response(200, { available: true, linked: true, email: 'nouvelle@gmail.test' }),
    });
    open('/account/google');
    expect(await screen.findByText(/ne pourrez plus vous connecter/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retirer ce compte Google' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Choisir un mot de passe' }).length).toBeGreaterThan(0));
  });

  it('compte avec mot de passe : aucun rappel, formulaire habituel', async () => {
    stubApi({ 'GET /auth/me': () => response(200, { user: base }) });
    open('/account/password');
    expect(await screen.findByLabelText('Mot de passe actuel')).toBeInTheDocument();
    expect(screen.queryByText(/n’a pas encore de mot de passe/)).not.toBeInTheDocument();
  });
});
