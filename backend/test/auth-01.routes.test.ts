// Mission AUTH-01 — connexion en deux étapes à travers l'application Express complète.
import session from 'express-session';
import type { Db } from 'mongodb';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { MemoryAccountStore } from './helpers/account-fakes.js';
import { CapturingMailer, MemoryOtpStore, wrongCode } from './helpers/otp-fakes.js';

const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-01-route-password';
const roles: UserRole[] = ['admin', 'analyst', 'viewer'];
const loginPath = '/api/v1/auth/login';
const otpPath = '/api/v1/auth/login/otp';
const minute = 60_000;

const baseConfig: AppConfig = {
  nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test', frontendOrigin: origin,
  sessionSecret: 'auth-01-session-secret-long-enough-to-sign', sessionStoreHmacKey: 'auth-01-session-hmac-key-long-enough', isProduction: false,
};
const authOtp = {
  hmacKey: 'auth-01-otp-hmac-key-long-enough-for-tests',
  smtp: { host: '127.0.0.1', port: 9, security: 'none' as const, from: 'noreply@ai-soc.test' },
};

let passwordHash: string;
let users: Map<string, UserDocument>;
let touched: string[];
let mailer: CapturingMailer;
let otpStore: MemoryOtpStore;
let sessionStore: session.MemoryStore;
let logs: SecurityLogEntry[];
let restoreSink: () => void;
let clock: number;
let app: ReturnType<typeof createApp>;

function buildApp(config: AppConfig = { ...baseConfig, authOtp }) {
  const list = () => [...users.values()];
  const store: UserStore = {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => list().find((user) => user.emailNormalized === email.trim().toLowerCase()) ?? null,
    findById: async (id) => users.get(id) ?? null,
    create: async () => { throw new Error('non utilisé'); },
    touchLastLogin: async (id) => { touched.push(id.toHexString()); },
    count: async () => users.size,
    countAdmins: async () => 1,
    updatePassword: async (id, hash) => { users.get(id)!.passwordHash = hash; return true; },
  };
  return createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db, imports: {} as ImportsRepository, users: store, sessionStore,
    config, otpStore, otpMailer: mailer, otpNow: () => new Date(clock), accountStore: new MemoryAccountStore(),
  });
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

beforeEach(() => {
  users = new Map(roles.map((role) => {
    const id = new ObjectId();
    return [id.toHexString(), {
      _id: id, emailNormalized: `${role}@example.test`, displayName: role, passwordHash, role, active: true, createdAt: new Date(), updatedAt: new Date(),
    }];
  }));
  touched = [];
  mailer = new CapturingMailer();
  otpStore = new MemoryOtpStore();
  sessionStore = new session.MemoryStore();
  logs = [];
  restoreSink = setSecurityLogSink((entry) => logs.push(entry));
  clock = Date.now();
  app = buildApp();
});

afterEach(() => restoreSink());

const credentials = (role: UserRole = 'admin') => ({ email: `${role}@example.test`, password });
const cookieOf = (response: request.Response) => response.headers['set-cookie']?.[0] ?? '';
const cookiePair = (response: request.Response) => cookieOf(response).split(';')[0]!;

async function pendingAgent(role: UserRole = 'admin') {
  const agent = request.agent(app);
  const response = await agent.post(loginPath).set(csrf).send(credentials(role)).expect(202);
  return { agent, response };
}

describe('AUTH-01 — connexion en deux étapes', () => {
  it.each(roles)('%s : mot de passe → 202, code → session ouverte avec le même rôle', async (role) => {
    const { agent, response } = await pendingAgent(role);
    expect(Object.keys(response.body).sort()).toEqual(['codeExpiresInSeconds', 'delivery', 'maskedEmail', 'otpRequired', 'resendInSeconds']);
    expect(response.body).toMatchObject({ otpRequired: true, delivery: 'sent', maskedEmail: `${role[0]}•••@example.test` });
    expect(mailer.messages[0]!.to).toBe(`${role}@example.test`);
    expect(touched).toHaveLength(0);

    const verified = await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
    expect(verified.body.user).toMatchObject({ email: `${role}@example.test`, role });
    expect(verified.body.user).not.toHaveProperty('passwordHash');
    expect(touched).toHaveLength(1);
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user.role).toBe(role);
    await agent.get('/api/v1/admin/status').expect(role === 'admin' ? 200 : 403);
  });

  it('avant le code, aucune route protégée n’est accessible et la session ne désigne aucun compte', async () => {
    const { agent } = await pendingAgent();
    for (const path of ['/auth/me', '/admin/status', '/admin/users', '/events', '/predictions', '/alerts', '/dashboard/summary', '/test/protected']) {
      await agent.get(`/api/v1${path}`).expect(401);
    }
    await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: password, newPassword: 'nouveau-mot-de-passe' }).expect(401);
    await agent.post('/api/v1/auth/logout').set(csrf).expect(401);
    const stored = Object.values((sessionStore as unknown as { sessions: Record<string, string> }).sessions).join('');
    expect(stored).toContain('pendingChallengeId');
    expect(stored).not.toMatch(/userId|authenticatedAt|credentialTag|secondFactorAt/);
  });

  it('change d’identifiant de session à chaque étape ; l’identifiant temporaire ne sert plus', async () => {
    const { agent, response } = await pendingAgent();
    const verified = await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
    for (const cookie of [cookieOf(response), cookieOf(verified)]) {
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
    }
    expect(cookiePair(verified)).not.toBe(cookiePair(response));
    await request(app).get('/api/v1/auth/me').set('Cookie', cookiePair(response)).expect(401);
  });

  it('compte inconnu, désactivé ou mauvais mot de passe : réponse identique, aucun e-mail', async () => {
    [...users.values()].find((user) => user.role === 'viewer')!.active = false;
    const bodies = [];
    for (const body of [{ email: 'inconnu@example.test', password }, credentials('viewer'), { ...credentials(), password: 'faux' }]) {
      bodies.push((await request(app).post(loginPath).set(csrf).send(body).expect(401)).body);
    }
    expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
    expect(mailer.messages).toHaveLength(0);
    expect(otpStore.challenges.size).toBe(0);
  });

  it('code faux : 401 avec essais restants ; au 5e, il faut se reconnecter, même avec le bon code', async () => {
    const { agent } = await pendingAgent();
    for (let index = 1; index <= 4; index += 1) {
      const response = await agent.post(otpPath).set(csrf).send({ code: wrongCode(mailer.lastCode, index) }).expect(401);
      expect(response.body.error).toMatchObject({ code: 'INVALID_OTP', attemptsRemaining: 5 - index });
    }
    const last = await agent.post(otpPath).set(csrf).send({ code: wrongCode(mailer.lastCode, 5) }).expect(401);
    expect(last.body.error.code).toBe('OTP_RESTART_REQUIRED');
    const good = await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(401);
    expect(good.body.error.code).toBe('OTP_RESTART_REQUIRED');
    await agent.get('/api/v1/auth/me').expect(401);
  });

  it('bon code envoyé plusieurs fois en même temps : une seule session ouverte', async () => {
    const { response } = await pendingAgent();
    const results = await Promise.all(Array.from({ length: 6 }, () => request(app).post(otpPath).set(csrf)
      .set('Cookie', cookiePair(response)).send({ code: mailer.lastCode })));
    const winners = results.filter((result) => result.status === 200);
    expect(winners).toHaveLength(1);
    expect(results.filter((result) => result.status >= 500)).toHaveLength(0);
    await request(app).get('/api/v1/auth/me').set('Cookie', cookiePair(winners[0]!)).expect(200);
  });

  it('le code d’un compte ne sert ni à un autre compte ni sans connexion en attente', async () => {
    await pendingAgent('admin');
    const adminCode = mailer.lastCode;
    const { agent } = await pendingAgent('viewer');
    if (adminCode !== mailer.lastCode) await agent.post(otpPath).set(csrf).send({ code: adminCode }).expect(401);
    const other = await request(app).post(otpPath).set(csrf).send({ code: adminCode }).expect(401);
    expect(other.body.error.code).toBe('OTP_RESTART_REQUIRED');
  });

  it('renvoi : trop tôt → 429, puis nouveau code ; l’ancien est refusé ; 3 renvois au plus', async () => {
    const { agent } = await pendingAgent();
    const first = mailer.lastCode;
    expect((await agent.post(`${otpPath}/resend`).set(csrf).expect(429)).body.error.code).toBe('OTP_RESEND_TOO_SOON');
    for (let index = 0; index < 3; index += 1) {
      clock += minute;
      await agent.post(`${otpPath}/resend`).set(csrf).expect(202);
    }
    clock += minute;
    expect((await agent.post(`${otpPath}/resend`).set(csrf).expect(429)).body.error.code).toBe('OTP_RESEND_LIMIT');
    expect(mailer.messages).toHaveLength(4);
    if (first !== mailer.lastCode) await agent.post(otpPath).set(csrf).send({ code: first }).expect(401);
    await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
  });

  it('code expiré après 5 minutes ; défi expiré après 15 minutes', async () => {
    const { agent } = await pendingAgent();
    clock += 5 * minute;
    expect((await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(401)).body.error.code).toBe('INVALID_OTP');
    clock += 10 * minute;
    expect((await agent.get(otpPath).expect(404)).body.error.code).toBe('OTP_NOT_PENDING');
    expect((await agent.post(`${otpPath}/resend`).set(csrf).expect(401)).body.error.code).toBe('OTP_RESTART_REQUIRED');
  });

  it('plafond par compte, même depuis de nouvelles connexions', async () => {
    for (let round = 0; round < 2; round += 1) {
      const { agent } = await pendingAgent();
      for (let index = 1; index <= 5; index += 1) await agent.post(otpPath).set(csrf).send({ code: wrongCode(mailer.lastCode, index) });
    }
    const blocked = await request(app).post(loginPath).set(csrf).send(credentials()).expect(429);
    expect(blocked.body.error.code).toBe('OTP_RATE_LIMITED');
    // Un autre compte continue de fonctionner.
    await pendingAgent('viewer');
  });

  it('reprise après rechargement, puis abandon', async () => {
    const { agent } = await pendingAgent();
    clock += 10_000;
    expect((await agent.get(otpPath).expect(200)).body).toEqual({
      otpRequired: true, maskedEmail: 'a•••@example.test', codeExpiresInSeconds: 290, resendInSeconds: 50,
    });
    await agent.delete(otpPath).set(csrf).expect(204);
    await agent.get(otpPath).expect(404);
    expect(otpStore.challenges.size).toBe(0);
    await agent.delete(otpPath).set(csrf).expect(204);
  });

  it('les routes du code ne ferment pas une session déjà ouverte', async () => {
    const { agent } = await pendingAgent();
    await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
    await agent.delete(otpPath).set(csrf).expect(204);
    await agent.post(otpPath).set(csrf).send({ code: '000000' }).expect(401);
    await agent.get('/api/v1/auth/me').expect(200);
  });

  it('exige la garde CSRF et un code de 6 chiffres exactement', async () => {
    const { agent } = await pendingAgent();
    await agent.post(otpPath).send({ code: mailer.lastCode }).expect(403);
    await agent.post(otpPath).set({ ...csrf, Origin: 'https://pirate.test' }).send({ code: mailer.lastCode }).expect(403);
    await agent.post(`${otpPath}/resend`).expect(403);
    await agent.delete(otpPath).expect(403);
    for (const body of [{}, { code: 123456 }, { code: '12345' }, { code: '1234567' }, { code: '12345a' }, { code: '123456\n' }, { code: '１２３４５６' }, { code: { $ne: '' } }, { code: '123456', userId: 'x' }]) {
      await agent.post(otpPath).set(csrf).send(body).expect(400);
    }
    await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
  });

  it('panne SMTP : 202 « failed », aucune session ouverte, journal sans détail', async () => {
    mailer.failure = Object.assign(new Error('refus pour admin@example.test'), { code: 'ECONNREFUSED' });
    const { agent, response } = await pendingAgent();
    expect(response.body.delivery).toBe('failed');
    await agent.get('/api/v1/auth/me').expect(401);
    expect(logs.find((entry) => entry.event === 'auth.otp.send_failed')).toMatchObject({ reason: 'ECONNREFUSED' });
  });

  it('le changement de mot de passe conserve la session courante et ferme les autres', async () => {
    const first = await pendingAgent();
    await first.agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
    const second = await pendingAgent();
    await second.agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
    await first.agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: password, newPassword: 'auth-01-nouveau-mot-de-passe' }).expect(204);
    await first.agent.get('/api/v1/auth/me').expect(200);
    await second.agent.get('/api/v1/auth/me').expect(401);
  });

  it('activation : une session ouverte sans code est refusée, une nouvelle connexion reste possible', async () => {
    const before = buildApp(baseConfig);
    const opened = await request(before).post(loginPath).set(csrf).send(credentials()).expect(200);
    await request(before).get('/api/v1/auth/me').set('Cookie', cookiePair(opened)).expect(200);
    await request(app).get('/api/v1/auth/me').set('Cookie', cookiePair(opened)).expect(401);
    expect(logs.find((entry) => entry.event === 'auth.session.expired')).toMatchObject({ reason: 'second_factor_missing' });
    await request(app).post(loginPath).set(csrf).set('Cookie', cookiePair(opened)).send(credentials()).expect(202);
  });

  it('désactivée : connexion d’origine, routes du code absentes, aucun défi', async () => {
    const plain = buildApp(baseConfig);
    await request(plain).post(loginPath).set(csrf).send(credentials()).expect(200);
    await request(plain).get(otpPath).expect(404);
    await request(plain).post(otpPath).set(csrf).send({ code: '123456' }).expect(404);
    expect(otpStore.challenges.size).toBe(0);
  });

  it('production : le code aussi exige HTTPS', async () => {
    const production = buildApp({ ...baseConfig, authOtp, isProduction: true, trustProxy: 'loopback' });
    const refused = await request(production).post(otpPath).set(csrf).send({ code: '123456' }).expect(403);
    expect(refused.body.error.code).toBe('HTTPS_REQUIRED');
    await request(production).post(`${otpPath}/resend`).set(csrf).expect(403);
    const secure = await request(production).post(loginPath).set(csrf).set('X-Forwarded-Proto', 'https').send(credentials()).expect(202);
    expect(cookieOf(secure)).toContain('Secure');
  });

  it('aucun code, mot de passe ou identifiant de défi dans le journal de sécurité', async () => {
    const { agent } = await pendingAgent();
    const challengeId = [...otpStore.challenges.keys()][0]!;
    const typed = wrongCode(mailer.lastCode, 7);
    await agent.post(otpPath).set(csrf).send({ code: typed });
    await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
    const values = logs.flatMap((entry) => Object.values(entry).map(String));
    for (const secret of [mailer.lastCode, typed, password, challengeId, passwordHash]) expect(values).not.toContain(secret);
    expect(logs.map((entry) => entry.event)).toEqual(['auth.otp.sent', 'auth.otp.failure', 'auth.login.success']);
    expect(logs.at(-1)).toMatchObject({ scope: 'email_code' });
  });
});
