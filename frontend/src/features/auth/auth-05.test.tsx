// Mission AUTH-05 — bouton « S'inscrire » et page d'inscription.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

function response(status: number, body?: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
const refusal = (status: number, code: string, message = 'Message du serveur.') => response(status, { error: { code, message } });

function stubApi(signup: ReturnType<typeof response>, login = refusal(401, 'INVALID_CREDENTIALS')) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/auth/signup') && init?.method === 'POST') return signup;
    if (url.endsWith('/auth/login') && init?.method === 'POST') return login;
    return refusal(401, 'UNAUTHENTICATED');
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
async function fill(user: ReturnType<typeof userEvent.setup>, confirmation = 'mot-de-passe-choisi') {
  await user.type(await screen.findByLabelText('Nom'), 'Nouvelle Personne');
  await user.type(screen.getByLabelText('Adresse email'), 'nouvelle@example.test');
  await user.type(screen.getByLabelText('Mot de passe'), 'mot-de-passe-choisi');
  await user.type(screen.getByLabelText('Confirmer le mot de passe'), confirmation);
  await user.click(screen.getByRole('button', { name: 'Envoyer la demande' }));
}

afterEach(() => vi.unstubAllGlobals());

describe('AUTH-05 — inscription', () => {
  it('le bouton de l’écran de connexion ouvre la page, la demande est envoyée', async () => {
    const fetchMock = stubApi(response(202, { status: 'pending' }));
    window.history.replaceState({}, '', '/login');
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'S’inscrire' }));
    expect(await screen.findByRole('heading', { name: 'S’inscrire' })).toBeInTheDocument();
    await fill(user);
    expect(await screen.findByText(/Demande envoyée/)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/auth/signup'));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ displayName: 'Nouvelle Personne', email: 'nouvelle@example.test', password: 'mot-de-passe-choisi' });
  });

  it('mots de passe différents : rien n’est envoyé', async () => {
    const fetchMock = stubApi(response(202, { status: 'pending' }));
    window.history.replaceState({}, '', '/signup');
    render(<App />);
    await fill(userEvent.setup(), 'autre-mot-de-passe');
    expect(await screen.findByText('Les deux mots de passe ne correspondent pas.')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/auth/signup'))).toBe(false);
  });

  it.each([
    ['SIGNUP_RATE_LIMITED', 429, /Trop de demandes/],
    ['SIGNUP_FULL', 503, /momentanément suspendues/],
  ])('refus %s expliqué', async (code, status, text) => {
    stubApi(refusal(status, code));
    window.history.replaceState({}, '', '/signup');
    render(<App />);
    await fill(userEvent.setup());
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('connexion d’une demande en attente : message du serveur affiché', async () => {
    stubApi(response(202), refusal(403, 'SIGNUP_PENDING', 'Votre demande d’inscription attend la validation d’un administrateur.'));
    window.history.replaceState({}, '', '/login');
    render(<App />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Adresse email'), 'nouvelle@example.test');
    await user.type(screen.getByLabelText('Mot de passe'), 'mot-de-passe-choisi');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText(/attend la validation d’un administrateur/)).toBeInTheDocument();
  });
});
