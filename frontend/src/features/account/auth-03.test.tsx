// Mission AUTH-03 — changement d'adresse e-mail et mot de passe oublié côté interface.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

function response(status: number, body?: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
const refusal = (status: number, code: string, message = 'Message du serveur.') => response(status, { error: { code, message } });

const analyst = { id: '64a100000000000000000002', email: 'analyst@example.test', displayName: 'Analyste', role: 'analyst' };
const pending = { maskedEmail: 'n•••@example.test', expiresInSeconds: 900 };
const token = 'A'.repeat(43);

type Route = ReturnType<typeof response> | (() => ReturnType<typeof response>);

function stubApi(routes: Record<string, Route>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes[`${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`];
    if (!route) return response(200, {});
    return typeof route === 'function' ? route() : route;
  });
  vi.stubGlobal('fetch', fetchMock);
  return (method: string, path: string) => fetchMock.mock.calls
    .filter(([url, init]) => String(url) === `/api/v1${path}` && init?.method === method)
    .map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined));
}

function open(path: string) {
  window.history.replaceState({}, '', path);
  render(<App />);
  return userEvent.setup();
}

const visitor = { 'GET /auth/me': refusal(401, 'UNAUTHENTICATED') };

afterEach(() => vi.unstubAllGlobals());

describe('AUTH-03 — changement d’adresse e-mail', () => {
  it('demande le mot de passe, puis le code, et affiche la nouvelle adresse', async () => {
    let email = analyst.email;
    const calls = stubApi({
      'GET /auth/me': () => response(200, { user: { ...analyst, email } }),
      'GET /auth/email': response(200, { available: true, pending: null }),
      'POST /auth/email': response(202, { pending, delivery: 'sent' }),
      'POST /auth/email/confirm': () => { email = 'nouvelle@example.test'; return response(204); },
    });
    const user = open('/');
    await user.click(await screen.findByRole('link', { name: 'Adresse e-mail' }));
    await user.type(await screen.findByLabelText('Nouvelle adresse e-mail'), 'nouvelle@example.test');
    await user.type(screen.getByLabelText('Mot de passe actuel'), 'mot-de-passe-actuel');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    expect(await screen.findByText('n•••@example.test')).toBeInTheDocument();
    expect(calls('POST', '/auth/email')).toEqual([{ newEmail: 'nouvelle@example.test', currentPassword: 'mot-de-passe-actuel' }]);

    const confirm = screen.getByRole('button', { name: 'Confirmer l’adresse' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText('Code de confirmation'), '12a3456');
    await user.click(confirm);
    expect(await screen.findByText(/Adresse e-mail modifiée/)).toBeInTheDocument();
    expect(calls('POST', '/auth/email/confirm')).toEqual([{ code: '123456' }]);
    expect(screen.getByText('nouvelle@example.test')).toBeInTheDocument();
  });

  it('reprend une demande en cours, garde l’écran après un mauvais code et permet d’annuler', async () => {
    const calls = stubApi({
      'GET /auth/me': response(200, { user: analyst }),
      'GET /auth/email': response(200, { available: true, pending }),
      'POST /auth/email/confirm': refusal(400, 'INVALID_EMAIL_CODE', 'Code incorrect. Il reste 4 essais.'),
      'DELETE /auth/email': response(204),
    });
    const user = open('/account/email');
    await user.type(await screen.findByLabelText('Code de confirmation'), '111111');
    await user.click(screen.getByRole('button', { name: 'Confirmer l’adresse' }));
    expect(await screen.findByText('Code incorrect. Il reste 4 essais.')).toBeInTheDocument();
    expect(screen.getByLabelText('Code de confirmation')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByLabelText('Nouvelle adresse e-mail')).toBeInTheDocument();
    expect(calls('DELETE', '/auth/email')).toHaveLength(1);
  });

  it('revient au formulaire quand la demande n’est plus valable', async () => {
    stubApi({
      'GET /auth/me': response(200, { user: analyst }),
      'GET /auth/email': response(200, { available: true, pending }),
      'POST /auth/email/confirm': refusal(409, 'EMAIL_CHANGE_RESTART_REQUIRED'),
    });
    const user = open('/account/email');
    await user.type(await screen.findByLabelText('Code de confirmation'), '111111');
    await user.click(screen.getByRole('button', { name: 'Confirmer l’adresse' }));
    expect(await screen.findByText('Cette demande n’est plus valable. Recommencez.')).toBeInTheDocument();
    expect(screen.getByLabelText('Nouvelle adresse e-mail')).toBeInTheDocument();
  });

  it('explique que la fonction est indisponible sans messagerie', async () => {
    stubApi({ 'GET /auth/me': response(200, { user: analyst }), 'GET /auth/email': response(200, { available: false, pending: null }) });
    open('/account/email');
    expect(await screen.findByText(/n’est pas disponible/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Nouvelle adresse e-mail')).not.toBeInTheDocument();
  });
});

describe('AUTH-03 — mot de passe oublié', () => {
  it('depuis la connexion, envoie l’adresse et répond sans dire si le compte existe', async () => {
    const calls = stubApi({
      ...visitor,
      'GET /auth/password-reset': response(200, { available: true }),
      'POST /auth/password-reset': response(202, { accepted: true }),
    });
    const user = open('/login');
    await user.click(await screen.findByRole('link', { name: 'Mot de passe oublié ?' }));
    await user.type(await screen.findByLabelText('Adresse email'), 'analyst@example.test');
    await user.click(screen.getByRole('button', { name: 'Recevoir un lien' }));
    expect(await screen.findByText(/Si un compte correspond à cette adresse/)).toBeInTheDocument();
    expect(calls('POST', '/auth/password-reset')).toEqual([{ email: 'analyst@example.test' }]);
  });

  it('sans messagerie, renvoie vers un administrateur', async () => {
    stubApi({ ...visitor, 'GET /auth/password-reset': response(200, { available: false }) });
    open('/forgot-password');
    expect(await screen.findByText(/Demandez à un administrateur/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Adresse email')).not.toBeInTheDocument();
  });

  it('le lien ouvre le formulaire, retire le jeton de l’adresse et remplace le mot de passe', async () => {
    const calls = stubApi({ ...visitor, 'POST /auth/password-reset/confirm': response(204) });
    const user = open(`/reset-password#token=${token}`);
    const field = await screen.findByLabelText('Nouveau mot de passe');
    expect(window.location.hash).toBe('');
    await user.type(field, 'nouveau-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'different-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText(/sont différentes/)).toBeInTheDocument();
    expect(calls('POST', '/auth/password-reset/confirm')).toHaveLength(0);

    await user.clear(screen.getByLabelText('Confirmer le nouveau mot de passe'));
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'nouveau-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText(/Mot de passe remplacé/)).toBeInTheDocument();
    expect(calls('POST', '/auth/password-reset/confirm')).toEqual([{ token, newPassword: 'nouveau-mot-de-passe' }]);
  });

  it('lien refusé par le serveur ou sans jeton : propose une nouvelle demande', async () => {
    stubApi({ ...visitor, 'POST /auth/password-reset/confirm': refusal(400, 'INVALID_RESET_TOKEN') });
    const user = open(`/reset-password#token=${token}`);
    await user.type(await screen.findByLabelText('Nouveau mot de passe'), 'nouveau-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le nouveau mot de passe'), 'nouveau-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByRole('link', { name: 'Demander un nouveau lien' })).toBeInTheDocument();
  });

  it('lien incomplet : aucun formulaire', async () => {
    stubApi(visitor);
    open('/reset-password#token=court');
    expect(await screen.findByText(/incomplet, expiré ou déjà utilisé/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Nouveau mot de passe')).not.toBeInTheDocument();
  });
});
