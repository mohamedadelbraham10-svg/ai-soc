// Mission AUTH-02 — connexion et liaison Google côté interface.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { goTo } from '../../lib/google';

vi.mock('../../lib/google', async (original) => ({ ...(await original<typeof import('../../lib/google')>()), goTo: vi.fn() }));

function response(status: number, body?: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
const refusal = (status: number, code: string, message = 'Message du serveur.') => response(status, { error: { code, message } });
const analyst = { id: '64a100000000000000000002', email: 'analyst@example.test', displayName: 'Analyste', role: 'analyst' };
const visitor = { 'GET /auth/me': refusal(401, 'UNAUTHENTICATED') };
const url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x';

function stubApi(routes: Record<string, ReturnType<typeof response>>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => (
    routes[`${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`] ?? refusal(404, 'NOT_FOUND')));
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
  vi.mocked(goTo).mockReset();
  sessionStorage.clear();
});

describe('AUTH-02 — écran de connexion', () => {
  it('propose Google si le serveur le permet, et ouvre l’adresse reçue', async () => {
    stubApi({ ...visitor, 'GET /auth/google': response(200, { available: true }), 'POST /auth/google/start': response(200, { url }) });
    const user = open('/login');
    await user.click(await screen.findByRole('button', { name: 'Continuer avec Google' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith(url));
  });

  it('aucun bouton si la fonction est désactivée ou sans réponse', async () => {
    const fetchMock = stubApi({ ...visitor, 'GET /auth/google': response(200, { available: false }) });
    open('/login');
    await screen.findByRole('heading', { name: 'Connexion' });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/google', expect.anything()));
    expect(screen.queryByRole('button', { name: 'Continuer avec Google' })).not.toBeInTheDocument();
  });

  it.each([
    ['refused', /n’est lié à aucun compte actif/],
    ['cancelled', /annulée/],
    ['limited', /Trop de tentatives/],
    ['error', /n’a pas abouti/],
  ])('explique le résultat « %s » et nettoie l’adresse', async (result, text) => {
    stubApi(visitor);
    open(`/login?google=${result}`);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it('ignore un résultat inconnu : le texte de l’adresse n’est jamais affiché', async () => {
    stubApi(visitor);
    open('/login?google=Texte%20pirate');
    await screen.findByRole('heading', { name: 'Connexion' });
    expect(screen.queryByText(/pirate/)).not.toBeInTheDocument();
  });

  it('2FA active : l’écran du code s’ouvre au retour de Google', async () => {
    stubApi({
      ...visitor,
      'GET /auth/login/otp': response(200, { otpRequired: true, maskedEmail: 'a•••@example.test', codeExpiresInSeconds: 300, resendInSeconds: 60 }),
    });
    open('/login?google=otp');
    expect(await screen.findByRole('heading', { name: 'Vérification en deux étapes' })).toBeInTheDocument();
    expect(screen.getByText('a•••@example.test')).toBeInTheDocument();
  });
});

describe('AUTH-02 — compte Google', () => {
  const session = { 'GET /auth/me': response(200, { user: analyst }) };

  it('lie un compte après confirmation du mot de passe', async () => {
    const fetchMock = stubApi({
      ...session, 'GET /auth/google/link': response(200, { available: true, linked: false, email: null }), 'POST /auth/google/link': response(200, { url }),
    });
    const user = open('/');
    await user.click(await screen.findByRole('link', { name: 'Compte Google' }));
    await user.type(await screen.findByLabelText('Mot de passe actuel'), 'mot-de-passe-actuel');
    await user.click(screen.getByRole('button', { name: 'Lier un compte Google' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith(url));
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(call?.[1]?.body).toBe(JSON.stringify({ currentPassword: 'mot-de-passe-actuel' }));
  });

  it('mauvais mot de passe : erreur, sans quitter le site', async () => {
    stubApi({
      ...session, 'GET /auth/google/link': response(200, { available: true, linked: false, email: null }),
      'POST /auth/google/link': refusal(400, 'INVALID_CURRENT_PASSWORD', 'Le mot de passe actuel est incorrect.'),
    });
    const user = open('/account/google');
    await user.type(await screen.findByLabelText('Mot de passe actuel'), 'faux');
    await user.click(screen.getByRole('button', { name: 'Lier un compte Google' }));
    expect(await screen.findByText('Le mot de passe actuel est incorrect.')).toBeInTheDocument();
    expect(goTo).not.toHaveBeenCalled();
  });

  it('affiche le compte lié, puis le retire', async () => {
    stubApi({
      ...session, 'GET /auth/google/link': response(200, { available: true, linked: true, email: 'personne@gmail.test' }), 'DELETE /auth/google/link': response(204),
    });
    const user = open('/account/google?google=linked');
    expect(await screen.findByText('personne@gmail.test')).toBeInTheDocument();
    expect(screen.getByText(/Compte Google lié/)).toBeInTheDocument();
    expect(window.location.search).toBe('');
    await user.click(screen.getByRole('button', { name: 'Retirer ce compte Google' }));
    expect(await screen.findByText(/Compte Google retiré/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lier un compte Google' })).toBeInTheDocument();
  });

  it('explique que la fonction n’est pas configurée', async () => {
    stubApi({ ...session, 'GET /auth/google/link': response(200, { available: false, linked: false, email: null }) });
    open('/account/google');
    expect(await screen.findByText(/n’est pas configurée/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lier un compte Google' })).not.toBeInTheDocument();
  });
});
