// Mission AUTH-02 — connexion avec Google à travers l'application Express complète, avec un faux
// serveur Google local. Comptes en mémoire.
import session from 'express-session';
import { ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { readConfig, type AppConfig } from '../src/config/env.js';
import { parseGoogleConfig } from '../src/config/google.js';
import type { UserDocument, UserStore } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { CapturingAccountMailer, MemoryAccountStore } from './helpers/account-fakes.js';
import { FakeGoogle, fakeGoogleClient } from './helpers/fake-google.js';
import { CapturingMailer, MemoryOtpStore } from './helpers/otp-fakes.js';

const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-02-route-password';
const base = '/api/v1/auth/google';
const minute = 60_000;
const baseConfig: AppConfig = {
  nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test', frontendOrigin: origin,
  sessionSecret: 'auth-02-session-secret-long-enough-to-sign', sessionStoreHmacKey: 'auth-02-session-hmac-key-long-enough', isProduction: false,
};
const authOtp = {
  hmacKey: 'auth-02-otp-hmac-key-long-enough-for-tests',
  smtp: { host: '127.0.0.1', port: 9, security: 'none' as const, from: 'noreply@ai-soc.test' },
};

const google = new FakeGoogle();
let passwordHash: string;
let users: Map<string, UserDocument>;
let codes: CapturingMailer;
let mailer: CapturingAccountMailer;
let otpStore: MemoryOtpStore;
let sessionStore: session.MemoryStore;
let logs: SecurityLogEntry[];
let restoreSink: () => void;
let clock: number;
let app: ReturnType<typeof createApp>;

const list = () => [...users.values()];
const account = (role: string) => list().find((user) => user.displayName === role)!;
const events = (name: string) => logs.filter((entry) => entry.event === name);
const copy = (user: UserDocument | undefined) => (user ? { ...user } : null);

function buildApp(overrides: Partial<AppConfig> = {}) {
  const store: UserStore = {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => copy(list().find((user) => user.emailNormalized === email.trim().toLowerCase())),
    findById: async (id) => copy(users.get(id)),
    create: async () => { throw new Error('non utilisé'); },
    touchLastLogin: async () => undefined,
    count: async () => users.size,
    countAdmins: async () => 1,
    findByGoogleSubject: async (subject) => copy(list().find((user) => user.googleLink?.subject === subject)),
    linkGoogle: async (current, link) => {
      const user = users.get(current._id.toHexString())!;
      if (user.googleLink || user.passwordHash !== current.passwordHash || !user.active) return 'stale';
      if (list().some((other) => other.googleLink?.subject === link.subject)) return 'taken';
      user.googleLink = link;
      return 'linked';
    },
    unlinkGoogle: async (id) => {
      const user = users.get(id)!;
      if (!user.googleLink) return null;
      delete user.googleLink;
      user.sessionEpoch = new ObjectId().toHexString();
      return { ...user };
    },
  };
  return createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db, imports: {} as ImportsRepository, users: store, sessionStore,
    config: { ...baseConfig, google: google.config(), ...overrides },
    otpStore, otpMailer: codes, otpNow: () => new Date(clock), accountStore: new MemoryAccountStore(), accountMailer: mailer,
  });
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
  await google.start();
});
afterAll(() => google.stop());

beforeEach(() => {
  users = new Map((['admin', 'analyst', 'viewer'] as const).map((role) => {
    const id = new ObjectId();
    return [id.toHexString(), {
      _id: id, emailNormalized: `${role}@example.test`, displayName: role, passwordHash, role, active: true, createdAt: new Date(), updatedAt: new Date(),
    }];
  }));
  codes = new CapturingMailer();
  mailer = new CapturingAccountMailer();
  otpStore = new MemoryOtpStore();
  sessionStore = new session.MemoryStore();
  logs = [];
  restoreSink = setSecurityLogSink((entry) => logs.push(entry));
  clock = Date.now();
  Object.assign(google, { subject: '100000000000000000001', email: 'personne@gmail.test', claims: {}, tokenResponse: undefined, tokenRequests: 0, now: () => clock });
  app = buildApp();
});
afterEach(() => restoreSink());

type Agent = ReturnType<typeof request.agent>;
const link = (role: string, subject = google.subject) => { account(role).googleLink = { subject, email: 'personne@gmail.test', linkedAt: new Date() }; };
const local = (url: string) => url.slice(origin.length);

async function loggedIn(role = 'analyst'): Promise<Agent> {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrf).send({ email: `${role}@example.test`, password }).expect(200);
  return agent;
}
async function startLogin(agent: Agent): Promise<string> {
  return (await agent.post(`${base}/start`).set(csrf).expect(200)).body.url as string;
}
async function startLink(agent: Agent): Promise<string> {
  return (await agent.post(`${base}/link`).set(csrf).send({ currentPassword: password }).expect(200)).body.url as string;
}
/** Retour de Google : navigation du navigateur, sans en-tête Origin ni garde CSRF. */
async function comeBack(agent: Agent, callback: string): Promise<string> {
  const response = await agent.get(local(callback)).expect(303);
  expect(response.headers['cache-control']).toBe('no-store');
  return response.headers.location as string;
}
async function googleLogin(agent: Agent = request.agent(app)) {
  return { agent, location: await comeBack(agent, google.approve(await startLogin(agent))) };
}

describe('AUTH-02 — connexion', () => {
  it.each(['admin', 'analyst', 'viewer'])('%s lié : session ouverte avec son rôle', async (role) => {
    link(role);
    const { agent, location } = await googleLogin();
    expect(location).toBe(`${origin}/`);
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user).toMatchObject({ email: `${role}@example.test`, role });
    await agent.get('/api/v1/admin/status').expect(role === 'admin' ? 200 : 403);
    expect(events('auth.login.success').at(-1)).toMatchObject({ scope: 'google', role });
  });

  // Mission AUTH-07 : choix du responsable du projet. Google vérifie déjà l'identité : le code par
  // e-mail n'est demandé que pour la connexion par mot de passe.
  it('2FA active : Google suffit, aucun code envoyé, session valable', async () => {
    app = buildApp({ authOtp });
    link('analyst');
    const { agent, location } = await googleLogin();
    expect(location).toBe(`${origin}/`);
    await agent.get('/api/v1/auth/me').expect(200);
    await agent.get('/api/v1/auth/me').expect(200);
    expect(codes.messages).toHaveLength(0);
    expect(events('auth.login.success').at(-1)).toMatchObject({ scope: 'google' });
    const password = request.agent(app);
    await password.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@example.test', password: 'auth-02-route-password' }).expect(202);
    await password.get('/api/v1/auth/me').expect(401);
    expect(codes.messages).toHaveLength(1);
  });

  it('aucun compte créé ni lié par correspondance d’adresse', async () => {
    google.email = 'analyst@example.test';
    const { agent, location } = await googleLogin();
    expect(location).toBe(`${origin}/login?google=refused`);
    await agent.get('/api/v1/auth/me').expect(401);
    expect(users.size).toBe(3);
    expect(list().every((user) => user.googleLink === undefined)).toBe(true);
  });

  it('compte désactivé : même résultat qu’un compte Google inconnu', async () => {
    link('analyst');
    account('analyst').active = false;
    expect((await googleLogin()).location).toBe(`${origin}/login?google=refused`);
    expect(events('auth.google.failure').at(-1)).toMatchObject({ reason: 'inactive_account' });
  });

  it('change d’identifiant de session au départ et à l’ouverture', async () => {
    link('analyst');
    const agent = request.agent(app);
    const started = await agent.post(`${base}/start`).set(csrf).expect(200);
    const finished = await agent.get(local(google.approve(started.body.url)));
    const id = (response: request.Response) => response.headers['set-cookie']![0]!.split(';')[0];
    expect(id(finished)).not.toBe(id(started));
    expect(finished.headers['set-cookie']![0]).toMatch(/HttpOnly/);
  });

  it('retour sans départ, dans un autre navigateur, avec un mauvais state, rejoué ou trop tardif : refusé', async () => {
    link('analyst');
    const error = `${origin}/login?google=error`;
    const agent = request.agent(app);
    const callback = google.approve(await startLogin(agent));
    expect(await comeBack(request.agent(app), callback)).toBe(error);
    expect(google.tokenRequests).toBe(0);

    expect(await comeBack(agent, callback.replace(/state=[^&]+/, 'state=autre'))).toBe(error);
    expect(await comeBack(agent, callback)).toBe(error);
    expect(google.tokenRequests).toBe(0);

    const late = request.agent(app);
    const lateCallback = google.approve(await startLogin(late));
    clock += 10 * minute;
    expect(await comeBack(late, lateCallback)).toBe(error);

    const { agent: used, location } = await googleLogin();
    expect(location).toBe(`${origin}/`);
    expect(await comeBack(used, callback)).toBe(error);
    expect(events('auth.google.failure').map((entry) => entry.reason)).toEqual([
      'no_pending_flow', 'state_mismatch', 'no_pending_flow', 'no_pending_flow', 'no_pending_flow',
    ]);
  });

  it('refus de l’utilisateur chez Google, ou code absent', async () => {
    const agent = request.agent(app);
    let state = new URL(await startLogin(agent)).searchParams.get('state')!;
    expect(await comeBack(agent, `${origin}${base}/callback?error=access_denied&state=${state}`)).toBe(`${origin}/login?google=cancelled`);
    state = new URL(await startLogin(agent)).searchParams.get('state')!;
    expect(await comeBack(agent, `${origin}${base}/callback?state=${state}`)).toBe(`${origin}/login?google=error`);
    state = new URL(await startLogin(agent)).searchParams.get('state')!;
    expect(await comeBack(agent, `${origin}${base}/callback?state=${state}&code=a&code=b`)).toBe(`${origin}/login?google=error`);
  });

  it.each([
    ['émetteur', { iss: 'https://pirate.example' }, 'issuer_mismatch'],
    ['destinataire', { aud: 'autre-client' }, 'audience_mismatch'],
    ['destinataires multiples', { aud: ['client-de-test', 'autre'] }, 'id_token_malformed'],
    ['client autorisé', { azp: 'autre-client' }, 'audience_mismatch'],
    ['expiré', { exp: 1 }, 'token_expired'],
    ['émis dans le futur', { iat: 99_999_999_999 }, 'token_expired'],
    ['nonce différent', { nonce: 'autre' }, 'nonce_mismatch'],
    ['sans nonce', { nonce: undefined }, 'id_token_malformed'],
    ['sans identifiant', { sub: '' }, 'id_token_malformed'],
    ['identifiant non textuel', { sub: { $ne: null } }, 'id_token_malformed'],
  ])('jeton refusé : %s', async (_label, claims, reason) => {
    link('analyst');
    google.claims = claims;
    const { agent, location } = await googleLogin();
    expect(location).toBe(`${origin}/login?google=error`);
    await agent.get('/api/v1/auth/me').expect(401);
    expect(events('auth.google.failure').at(-1)).toMatchObject({ reason });
  });

  it.each([
    ['erreur HTTP', { status: 500, body: 'secret-interne' }, 'token_http_500'],
    ['réponse illisible', { status: 200, body: '<html>' }, 'token_unreachable'],
    ['jeton absent', { status: 200, body: '{}' }, 'id_token_missing'],
    ['jeton mal formé', { status: 200, body: '{"id_token":"a.b"}' }, 'id_token_malformed'],
  ])('Google en panne : %s', async (_label, tokenResponse, reason) => {
    link('analyst');
    google.tokenResponse = tokenResponse;
    expect((await googleLogin()).location).toBe(`${origin}/login?google=error`);
    expect(events('auth.google.failure').at(-1)).toMatchObject({ reason });
    expect(JSON.stringify(logs)).not.toContain('secret-interne');
  });

  it('départ : garde CSRF, PKCE, aucun secret dans l’adresse ; plafond par adresse IP', async () => {
    await request(app).post(`${base}/start`).expect(403);
    await request(app).get(`${base}/start`).expect(404);
    const url = new URL(await startLogin(request.agent(app)));
    expect(url.origin).toBe(google.origin);
    expect(url.searchParams.get('redirect_uri')).toBe(`${origin}${base}/callback`);
    expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(url.toString()).not.toContain(fakeGoogleClient.clientSecret);
    const stored = JSON.parse(Object.values((sessionStore as unknown as { sessions: Record<string, string> }).sessions)[0]!);
    expect(url.toString()).not.toContain(stored.googleFlow.codeVerifier);
    for (let count = 1; count < 20; count += 1) await request(app).post(`${base}/start`).set(csrf).expect(200);
    await request(app).post(`${base}/start`).set(csrf).expect(429);
  });

  it('une session ouverte ne peut pas lancer une connexion', async () => {
    await (await loggedIn()).post(`${base}/start`).set(csrf).expect(409);
  });
});

describe('AUTH-02 — liaison', () => {
  it('mot de passe exigé, puis compte Google lié, affiché et annoncé au titulaire', async () => {
    app = buildApp({ authOtp });
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@example.test', password }).expect(202);
    await agent.post('/api/v1/auth/login/otp').set(csrf).send({ code: codes.lastCode }).expect(200);
    expect((await agent.get(`${base}/link`).expect(200)).body).toEqual({ available: true, linked: false, email: null });
    expect((await agent.post(`${base}/link`).set(csrf).send({ currentPassword: 'mauvais' }).expect(400)).body.error.code).toBe('INVALID_CURRENT_PASSWORD');

    expect(await comeBack(agent, google.approve(await startLink(agent)))).toBe(`${origin}/account/google?google=linked`);
    expect((await agent.get(`${base}/link`).expect(200)).body).toEqual({ available: true, linked: true, email: 'personne@gmail.test' });
    expect(account('analyst')).toMatchObject({ role: 'analyst', emailNormalized: 'analyst@example.test', googleLink: { subject: google.subject } });
    expect(mailer.messages).toMatchObject([{ to: 'analyst@example.test', subject: 'Un compte Google a été lié à votre compte AI-SOC' }]);
    await agent.post(`${base}/link`).set(csrf).send({ currentPassword: password }).expect(409);
  });

  it('un compte Google ne peut servir qu’à un seul compte', async () => {
    link('viewer');
    const agent = await loggedIn();
    expect(await comeBack(agent, google.approve(await startLink(agent)))).toBe(`${origin}/account/google?google=taken`);
    expect(account('analyst').googleLink).toBeUndefined();
  });

  it('le lien de liaison d’une autre personne ne peut pas être terminé dans ma session', async () => {
    const attacker = await loggedIn('viewer');
    const callback = google.approve(await startLink(attacker));
    const victim = await loggedIn('admin');
    expect(await comeBack(victim, callback)).toBe(`${origin}/login?google=error`);
    await startLink(victim);
    expect(await comeBack(victim, callback)).toBe(`${origin}/account/google?google=error`);
    expect(list().every((user) => user.googleLink === undefined)).toBe(true);
  });

  it('compte modifié pendant l’aller-retour : liaison refusée', async () => {
    const agent = await loggedIn();
    const callback = google.approve(await startLink(agent));
    account('analyst').passwordHash = await hashPassword('un-autre-mot-de-passe');
    expect(await comeBack(agent, callback)).toBe(`${origin}/account/google?google=error`);
    expect(account('analyst').googleLink).toBeUndefined();
  });

  it('retrait : connexion Google refusée ensuite et autres sessions fermées', async () => {
    link('analyst');
    const { agent: other } = await googleLogin();
    const agent = await loggedIn();
    await agent.delete(`${base}/link`).expect(403);
    await agent.delete(`${base}/link`).set(csrf).expect(204);
    await agent.get('/api/v1/auth/me').expect(200);
    await other.get('/api/v1/auth/me').expect(401);
    expect((await googleLogin()).location).toBe(`${origin}/login?google=refused`);
    await agent.delete(`${base}/link`).set(csrf).expect(204);
    expect(events('auth.google.unlinked')).toHaveLength(1);
  });

  it('exige une session et le mot de passe dans un corps strict', async () => {
    await request(app).get(`${base}/link`).expect(401);
    await request(app).post(`${base}/link`).set(csrf).send({ currentPassword: password }).expect(401);
    await request(app).delete(`${base}/link`).set(csrf).expect(401);
    await (await loggedIn()).post(`${base}/link`).set(csrf).send({ currentPassword: password, userId: 'x' }).expect(400);
  });

  it('journaux sans secret, code, jeton, identifiant ni adresse Google', async () => {
    const agent = await loggedIn();
    const callback = google.approve(await startLink(agent));
    await comeBack(agent, callback);
    const output = JSON.stringify(logs);
    const { code, state } = Object.fromEntries(new URL(callback).searchParams) as { code: string; state: string };
    for (const secret of [code, state, google.subject, 'gmail', fakeGoogleClient.clientSecret, password]) expect(output).not.toContain(secret);
  });
});

describe('AUTH-02 — configuration', () => {
  const real = { AI_SOC_GOOGLE_CLIENT_ID: '123-abc.apps.googleusercontent.com', AI_SOC_GOOGLE_CLIENT_SECRET: 'valeur-secrete' };

  it('désactivée par défaut : annoncée indisponible, routes absentes', async () => {
    app = createApp({
      db: { command: async () => ({ ok: 1 }) } as unknown as Db, imports: {} as ImportsRepository, sessionStore, config: baseConfig,
      users: { findById: async () => null } as unknown as UserStore,
    });
    expect((await request(app).get(base).expect(200)).body).toEqual({ available: false });
    await request(app).post(`${base}/start`).set(csrf).expect(404);
    await request(app).get(`${base}/callback`).expect(404);
    expect(parseGoogleConfig({}, true)).toBeUndefined();
  });

  it('adresses de Google fixes ; adresse de test locale, interdite en production', () => {
    expect(parseGoogleConfig(real, true)).toMatchObject({
      authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth', tokenEndpoint: 'https://oauth2.googleapis.com/token',
    });
    const test = { ...real, AI_SOC_GOOGLE_TEST_ORIGIN: 'http://127.0.0.1:4400' };
    expect(parseGoogleConfig(test, false)).toMatchObject({ tokenEndpoint: 'http://127.0.0.1:4400/token' });
    expect(() => parseGoogleConfig(test, true)).toThrow('interdite en production');
    for (const value of ['http://pirate.example:80', 'http://127.0.0.1:80@pirate.example', 'https://127.0.0.1:4400', 'http://127.0.0.1:4400/x']) {
      expect(() => parseGoogleConfig({ ...real, AI_SOC_GOOGLE_TEST_ORIGIN: value }, false)).toThrow('de la forme');
    }
  });

  it('configuration incomplète ou invalide : démarrage refusé sans afficher les valeurs', () => {
    const environment = { SESSION_SECRET: baseConfig.sessionSecret, SESSION_STORE_HMAC_KEY: baseConfig.sessionStoreHmacKey };
    for (const values of [{ AI_SOC_GOOGLE_CLIENT_SECRET: 'valeur-secrete' }, { ...real, AI_SOC_GOOGLE_CLIENT_ID: 'valeur-secrete' }]) {
      let message = '';
      try { readConfig({ ...environment, ...values }); } catch (error) { message = (error as Error).message; }
      expect(message).toContain('AI_SOC_GOOGLE_CLIENT_ID');
      expect(message).not.toContain('valeur-secrete');
    }
    expect(readConfig({ ...environment, ...real }).google?.clientId).toBe(real.AI_SOC_GOOGLE_CLIENT_ID);
    expect(readConfig(environment).google).toBeUndefined();
  });
});
