import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

// Mission AUTH-01 — écran du code, à travers l'application complète (fetch simulé par route).

type Handler = (init: RequestInit) => [number, unknown];

const unauthenticated: Handler = () => [401, { error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' } }];
const challenge = { otpRequired: true, maskedEmail: 'a•••@example.test', codeExpiresInSeconds: 300, resendInSeconds: 60, delivery: 'sent' };
const admin = { id: 'a', email: 'admin@example.test', displayName: 'Administratrice', role: 'admin' };
const flag = 'ai-soc.otp-pending';

let routes: Record<string, Handler>;
let calls: { route: string; body: unknown; headers: Headers }[];

beforeEach(() => {
  window.history.replaceState({}, '', '/login');
  sessionStorage.clear();
  calls = [];
  routes = { 'GET /auth/me': unauthenticated, 'POST /auth/login': () => [202, challenge] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const route = `${init.method} ${url.replace('/api/v1', '')}`;
    calls.push({ route, body: init.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init.headers) });
    const [status, body] = routes[route]?.(init) ?? [200, {}];
    return { ok: status < 400, status, json: async () => body };
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

async function reachOtpStep() {
  render(<App />);
  await screen.findByRole('heading', { name: 'Connexion' });
  fireEvent.change(screen.getByLabelText('Adresse email'), { target: { value: 'admin@example.test' } });
  fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'mot-de-passe-de-test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
  await screen.findByRole('heading', { name: 'Vérification en deux étapes' });
}

const codeField = () => screen.getByLabelText<HTMLInputElement>('Code de vérification');

function submitCode(value: string) {
  fireEvent.change(codeField(), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Valider le code' }));
}

describe('AUTH-01 — écran du code de vérification', () => {
  it('demande le code après le mot de passe, sans ouvrir l’application', async () => {
    await reachOtpStep();
    expect(screen.getByText('a•••@example.test')).toBeInTheDocument();
    expect(codeField()).toHaveFocus();
    expect(codeField()).toHaveAttribute('autocomplete', 'one-time-code');
    expect(codeField()).toHaveAttribute('inputmode', 'numeric');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Renvoyer le code \(/ })).toBeDisabled();
    // Seul un indicateur sans secret est conservé dans le navigateur.
    expect({ ...sessionStorage }).toEqual({ [flag]: '1' });
    expect(localStorage).toHaveLength(0);
  });

  it('accepte un code collé avec des espaces, puis ouvre la session', async () => {
    routes['POST /auth/login/otp'] = () => [200, { user: admin }];
    await reachOtpStep();
    expect(screen.getByRole('button', { name: 'Valider le code' })).toBeDisabled();
    submitCode(' 048 213 ');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Vérification en deux étapes' })).not.toBeInTheDocument());
    const sent = calls.find((call) => call.route === 'POST /auth/login/otp')!;
    expect(sent.body).toEqual({ code: '048213' });
    expect(sent.headers.get('X-CSRF-Guard')).toBe('1');
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(sessionStorage).toHaveLength(0);
  });

  it('code faux : message du serveur, champ vidé, écran conservé', async () => {
    routes['POST /auth/login/otp'] = () => [401, { error: { code: 'INVALID_OTP', message: 'Code incorrect ou expiré. Il reste 4 essais.' } }];
    await reachOtpStep();
    submitCode('111111');
    expect(await screen.findByRole('alert')).toHaveTextContent('Il reste 4 essais');
    expect(codeField()).toHaveValue('');
    expect(codeField()).toHaveFocus();
  });

  it.each([
    ['OTP_RESTART_REQUIRED', 401, 'Cette vérification n’est plus valable'],
    ['OTP_RATE_LIMITED', 429, 'Trop de tentatives de vérification'],
  ])('%s : retour à la connexion avec une explication', async (code, status, text) => {
    routes['POST /auth/login/otp'] = () => [status, { error: { code, message: 'x' } }];
    await reachOtpStep();
    submitCode('111111');
    await screen.findByRole('heading', { name: 'Connexion' });
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(screen.getByLabelText('Mot de passe')).toHaveValue('');
    expect(sessionStorage).toHaveLength(0);
  });

  it('comptes à rebours, puis renvoi d’un nouveau code', async () => {
    vi.useFakeTimers();
    sessionStorage.setItem(flag, '1');
    routes['POST /auth/login/otp/resend'] = () => [202, { ...challenge, resendInSeconds: null }];
    routes['GET /auth/login/otp'] = () => [200, { ...challenge, delivery: undefined }];
    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Code valable encore 5:00')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
    expect(screen.getByRole('button', { name: 'Renvoyer le code (0:01)' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Renvoyer le code' }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('status')).toHaveTextContent('L’ancien code n’est plus valable');
    expect(screen.getByText('Plus aucun renvoi possible')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(301_000); });
    expect(screen.getByText('Ce code a expiré. Demandez-en un nouveau.')).toBeInTheDocument();
    // Un code de récupération reste saisissable après l'expiration du code envoyé.
    fireEvent.change(codeField(), { target: { value: '123456' } });
    expect(screen.getByRole('button', { name: 'Valider le code' })).toBeEnabled();
  });

  it('e-mail non envoyé : avertissement, sans prétendre le contraire', async () => {
    routes['POST /auth/login'] = () => [202, { ...challenge, delivery: 'failed' }];
    await reachOtpStep();
    expect(screen.getByRole('status')).toHaveTextContent('Le code n’a pas pu être envoyé');
    expect(screen.queryByText(/a été envoyé à|Code valable encore/)).not.toBeInTheDocument();
  });

  it('reprend l’écran du code après un rechargement, ou revient à la connexion s’il a expiré', async () => {
    sessionStorage.setItem(flag, '1');
    routes['GET /auth/login/otp'] = () => [200, { ...challenge, delivery: undefined }];
    const { unmount } = render(<App />);
    await screen.findByRole('heading', { name: 'Vérification en deux étapes' });
    unmount();
    routes['GET /auth/login/otp'] = () => [404, { error: { code: 'OTP_NOT_PENDING', message: 'x' } }];
    render(<App />);
    await screen.findByRole('heading', { name: 'Connexion' });
    expect(sessionStorage).toHaveLength(0);
  });

  it('« Retour à la connexion » annule la vérification côté serveur', async () => {
    routes['DELETE /auth/login/otp'] = () => [204, undefined];
    await reachOtpStep();
    fireEvent.click(screen.getByRole('button', { name: 'Retour à la connexion' }));
    await screen.findByRole('heading', { name: 'Connexion' });
    expect(calls.some((call) => call.route === 'DELETE /auth/login/otp')).toBe(true);
    expect(sessionStorage).toHaveLength(0);
  });
});
