// Mission AUTH-03 — changement d'adresse e-mail et mot de passe oublié, à travers l'application
// Express complète. Stockage et messagerie en mémoire.
import session from 'express-session';
import { ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { credentialTagFor } from '../src/middleware/auth.js';
import { runAdminPasswordReset } from '../src/modules/auth/admin-password-reset.js';
import { hashPassword, verifyPassword } from '../src/modules/auth/passwords.js';
import type { RecoveryEvent } from '../src/modules/auth/otp.repository.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { CapturingAccountMailer, MemoryAccountStore } from './helpers/account-fakes.js';
import { CapturingMailer, MemoryOtpStore, wrongCode } from './helpers/otp-fakes.js';

const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-03-route-password';
const newPassword = 'auth-03-nouveau-mot-de-passe';
const newEmail = 'nouvelle@example.test';
const emailPath = '/api/v1/auth/email';
const resetPath = '/api/v1/auth/password-reset';
const minute = 60_000;

const baseConfig: AppConfig = {
  nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test', frontendOrigin: origin,
  sessionSecret: 'auth-03-session-secret-long-enough-to-sign', sessionStoreHmacKey: 'auth-03-session-hmac-key-long-enough', isProduction: false,
};
const authOtp = {
  hmacKey: 'auth-03-otp-hmac-key-long-enough-for-tests',
  smtp: { host: '127.0.0.1', port: 9, security: 'none' as const, from: 'noreply@ai-soc.test' },
};

let passwordHash: string;
let users: Map<string, UserDocument>;
let userStore: UserStore;
let codes: CapturingMailer;
let mailer: CapturingAccountMailer;
let otpStore: MemoryOtpStore;
let accountStore: MemoryAccountStore;
let sessionStore: session.MemoryStore;
let logs: SecurityLogEntry[];
let restoreSink: () => void;
let clock: number;
let app: ReturnType<typeof createApp>;

const list = () => [...users.values()];
const account = (role: UserRole) => list().find((user) => user.displayName === role)!;

function createUserStore(): UserStore {
  return {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => {
      const user = list().find((candidate) => candidate.emailNormalized === email.trim().toLowerCase());
      return user ? { ...user } : null;
    },
    findById: async (id) => {
      const user = users.get(id);
      return user ? { ...user } : null;
    },
    create: async () => { throw new Error('non utilisé'); },
    touchLastLogin: async () => undefined,
    count: async () => users.size,
    countAdmins: async () => 1,
    updatePassword: async (id, hash, expected) => {
      const user = users.get(id);
      if (!user || (expected !== undefined && user.passwordHash !== expected)) return false;
      user.passwordHash = hash;
      return true;
    },
    updateEmail: async (current, email) => {
      const user = users.get(current._id.toHexString());
      if (!user || user.emailNormalized !== current.emailNormalized || user.passwordHash !== current.passwordHash || !user.active) return 'stale';
      if (list().some((other) => other !== user && other.emailNormalized === email)) return 'email_taken';
      user.emailNormalized = email;
      user.sessionEpoch = new ObjectId().toHexString();
      return { ...user };
    },
  };
}

function buildApp(config: AppConfig = { ...baseConfig, authOtp }) {
  return createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db, imports: {} as ImportsRepository, users: userStore, sessionStore,
    config, otpStore, otpMailer: codes, otpNow: () => new Date(clock), accountStore, accountMailer: mailer,
  });
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

beforeEach(() => {
  users = new Map((['admin', 'analyst', 'viewer'] as const).map((role) => {
    const id = new ObjectId();
    return [id.toHexString(), {
      _id: id, emailNormalized: `${role}@example.test`, displayName: role, passwordHash, role, active: true, createdAt: new Date(), updatedAt: new Date(),
    }];
  }));
  userStore = createUserStore();
  codes = new CapturingMailer();
  mailer = new CapturingAccountMailer();
  otpStore = new MemoryOtpStore();
  accountStore = new MemoryAccountStore();
  sessionStore = new session.MemoryStore();
  logs = [];
  restoreSink = setSecurityLogSink((entry) => logs.push(entry));
  clock = Date.now();
  app = buildApp();
});

afterEach(() => restoreSink());

async function loggedIn(email = 'analyst@example.test', secret = password) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrf).send({ email, password: secret }).expect(202);
  await agent.post('/api/v1/auth/login/otp').set(csrf).send({ code: codes.lastCode }).expect(200);
  return agent;
}

type Agent = Awaited<ReturnType<typeof loggedIn>>;
const ask = (agent: Agent, body: object = {}) => agent.post(emailPath).set(csrf).send({ currentPassword: password, newEmail, ...body });
const confirm = (agent: Agent, code: string) => agent.post(`${emailPath}/confirm`).set(csrf).send({ code });
const events = (name: string) => logs.filter((entry) => entry.event === name);

describe('AUTH-03 — changement d’adresse e-mail', () => {
  it('mot de passe puis code : adresse modifiée, ancienne adresse prévenue, autres sessions fermées', async () => {
    const other = await loggedIn();
    const agent = await loggedIn();
    const response = await ask(agent, { newEmail: 'Nouvelle@Example.test' }).expect(202);
    expect(response.body).toEqual({ pending: { maskedEmail: 'n•••@example.test', expiresInSeconds: 900 }, delivery: 'sent' });
    expect(mailer.messages[0]!.to).toBe(newEmail);
    expect(mailer.messages[0]!.subject).not.toMatch(/\d/);
    expect(account('analyst').emailNormalized).toBe('analyst@example.test');
    expect((await agent.get(emailPath).expect(200)).body).toMatchObject({ available: true, pending: { maskedEmail: 'n•••@example.test' } });

    await confirm(agent, mailer.lastCode).expect(204);
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user).toMatchObject({ email: newEmail, role: 'analyst' });
    await other.get('/api/v1/auth/me').expect(401);
    expect(mailer.messages).toHaveLength(2);
    expect(mailer.messages[1]).toMatchObject({ to: 'analyst@example.test', subject: 'Votre adresse AI-SOC a été modifiée' });
    expect(mailer.messages[1]!.text).not.toContain(newEmail);
    expect(events('auth.email.changed')).toHaveLength(1);

    await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@example.test', password }).expect(401);
    await loggedIn(newEmail);
  });

  it('refuse un mauvais mot de passe sans envoyer de message, puis bloque après 5 essais', async () => {
    const agent = await loggedIn();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await ask(agent, { currentPassword: 'mauvais-mot-de-passe' }).expect(400);
      expect(response.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
    }
    await ask(agent).expect(429);
    expect(mailer.messages).toHaveLength(0);
    expect(accountStore.emailChanges.size).toBe(0);
  });

  it('exige une session, l’origine du site et une adresse valide', async () => {
    await request(app).post(emailPath).set(csrf).send({ currentPassword: password, newEmail }).expect(401);
    await request(app).get(emailPath).expect(401);
    await request(app).post(`${emailPath}/confirm`).set(csrf).send({ code: '123456' }).expect(401);
    const agent = await loggedIn();
    await agent.post(emailPath).send({ currentPassword: password, newEmail }).expect(403);
    await ask(agent, { newEmail: 'pas-une-adresse' }).expect(400);
    await ask(agent, { newEmail: 'a@example.test\r\nBcc: b@example.test' }).expect(400);
    await ask(agent, { role: 'admin' }).expect(400);
    expect((await ask(agent, { newEmail: 'ANALYST@example.test' }).expect(400)).body.error.code).toBe('EMAIL_UNCHANGED');
    expect(mailer.messages).toHaveLength(0);
  });

  it('adresse déjà utilisée : réponse identique, et le message ne contient aucun code', async () => {
    const agent = await loggedIn();
    const free = await ask(agent).expect(202);
    const taken = await ask(agent, { newEmail: 'admin@example.test' }).expect(202);
    expect(Object.keys(taken.body)).toEqual(Object.keys(free.body));
    expect(taken.body.delivery).toBe('sent');
    expect(mailer.messages.at(-1)!.to).toBe('admin@example.test');
    expect(mailer.messages.at(-1)!.text).not.toMatch(/\d{6}/);
    await confirm(agent, '000000').expect(400);
    expect(account('analyst').emailNormalized).toBe('analyst@example.test');
  });

  it('adresse prise par un autre compte entre la demande et le code : refus, rien n’est modifié', async () => {
    const agent = await loggedIn();
    await ask(agent).expect(202);
    account('viewer').emailNormalized = newEmail;
    expect((await confirm(agent, mailer.lastCode).expect(409)).body.error.code).toBe('EMAIL_ALREADY_EXISTS');
    expect(account('analyst').emailNormalized).toBe('analyst@example.test');
    await agent.get('/api/v1/auth/me').expect(200);
  });

  it('5 mauvais codes annulent la demande, même avec le bon code ensuite', async () => {
    const agent = await loggedIn();
    await ask(agent).expect(202);
    const code = mailer.lastCode;
    for (let attempt = 1; attempt < 5; attempt += 1) {
      expect((await confirm(agent, wrongCode(code, attempt)).expect(400)).body.error.code).toBe('INVALID_EMAIL_CODE');
    }
    await confirm(agent, wrongCode(code, 5)).expect(409);
    expect((await confirm(agent, code).expect(409)).body.error.code).toBe('EMAIL_CHANGE_RESTART_REQUIRED');
    expect(account('analyst').emailNormalized).toBe('analyst@example.test');
  });

  it('refuse un code expiré, remplacé, annulé, réutilisé ou demandé avant un changement de mot de passe', async () => {
    const agent = await loggedIn();
    await ask(agent).expect(202);
    const replaced = mailer.lastCode;
    await ask(agent, { newEmail: 'autre@example.test' }).expect(202);
    if (replaced !== mailer.lastCode) await confirm(agent, replaced).expect(400);
    clock += 15 * minute;
    await confirm(agent, mailer.lastCode).expect(409);

    await ask(agent).expect(202);
    await agent.delete(emailPath).set(csrf).expect(204);
    await confirm(agent, mailer.lastCode).expect(409);

    await ask(agent).expect(202);
    const before = mailer.lastCode;
    await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: password, newPassword }).expect(204);
    await confirm(agent, before).expect(409);

    await ask(agent, { currentPassword: newPassword }).expect(202);
    const used = mailer.lastCode;
    await confirm(agent, used).expect(204);
    await confirm(agent, used).expect(409);
    expect(account('analyst').emailNormalized).toBe(newEmail);
  });

  it('deux validations simultanées : une seule réussit', async () => {
    const agent = await loggedIn();
    await ask(agent).expect(202);
    const results = await Promise.all([confirm(agent, mailer.lastCode), confirm(agent, mailer.lastCode)]);
    expect(results.filter((response) => response.status === 204)).toHaveLength(1);
    expect(events('auth.email.changed')).toHaveLength(1);
  });

  it('la demande d’un compte ne sert pas à un autre', async () => {
    await ask(await loggedIn()).expect(202);
    await confirm(await loggedIn('viewer@example.test'), mailer.lastCode).expect(409);
    expect(account('viewer').emailNormalized).toBe('viewer@example.test');
  });

  it('panne de la messagerie : signalée à la demande, sans annuler un changement déjà validé', async () => {
    const agent = await loggedIn();
    mailer.failure = Object.assign(new Error('secret analyst@example.test'), { code: 'ECONNREFUSED' });
    expect((await ask(agent).expect(202)).body.delivery).toBe('failed');
    mailer.failure = undefined;
    await ask(agent).expect(202);
    const code = mailer.lastCode;
    mailer.failure = Object.assign(new Error('secret'), { code: 'ECONNREFUSED' });
    await confirm(agent, code).expect(204);
    expect(events('auth.email.changed')[0]).toMatchObject({ level: 'warn', reason: 'mail_ECONNREFUSED' });
  });

  it('une connexion en attente sur l’ancienne adresse n’aboutit plus', async () => {
    const agent = await loggedIn();
    const pending = request.agent(app);
    await pending.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@example.test', password }).expect(202);
    const loginCode = codes.lastCode;
    await ask(agent).expect(202);
    await confirm(agent, mailer.lastCode).expect(204);
    await pending.post('/api/v1/auth/login/otp').set(csrf).send({ code: loginCode }).expect(401);
  });
});

describe('AUTH-03 — mot de passe oublié', () => {
  const forgot = (email: string) => request(app).post(resetPath).set(csrf).send({ email });
  const reset = (token: string, secret = newPassword) => request(app).post(`${resetPath}/confirm`).set(csrf).send({ token, newPassword: secret });

  async function token(email = 'analyst@example.test') {
    const count = mailer.messages.length;
    await forgot(email).expect(202);
    await vi.waitFor(() => expect(mailer.messages).toHaveLength(count + 1));
    return mailer.lastToken;
  }

  it('lien à usage unique : mot de passe remplacé, sessions fermées, aucune session ouverte', async () => {
    const agent = await loggedIn();
    const value = await token();
    expect(mailer.messages[0]!.to).toBe('analyst@example.test');
    expect(mailer.messages[0]!.text).toContain(`${origin}/reset-password#token=${value}`);
    expect(JSON.stringify([...accountStore.passwordResets.values()])).not.toContain(value);

    const response = await reset(value).expect(204);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await verifyPassword(account('analyst').passwordHash, newPassword)).toBe(true);
    expect(account('analyst').passwordHash).toMatch(/^\$argon2id\$/);
    await agent.get('/api/v1/auth/me').expect(401);
    await vi.waitFor(() => expect(mailer.messages.at(-1)!.subject).toBe('Votre mot de passe AI-SOC a été réinitialisé'));

    expect((await reset(value, 'encore-un-autre-mot-de-passe').expect(400)).body.error.code).toBe('INVALID_RESET_TOKEN');
    await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@example.test', password }).expect(401);
    await loggedIn('analyst@example.test', newPassword);
  });

  it('réponse identique pour un compte existant, inconnu, désactivé ou administrateur ; un seul message part', async () => {
    account('viewer').active = false;
    const responses = [];
    for (const email of ['analyst@example.test', 'inconnu@example.test', 'viewer@example.test', 'admin@example.test']) {
      const response = await forgot(email).expect(202);
      responses.push({ body: response.body, headers: Object.keys(response.headers).sort() });
    }
    expect(new Set(responses.map((response) => JSON.stringify(response))).size).toBe(1);
    expect(responses[0]!.body).toEqual({ accepted: true });
    await vi.waitFor(() => expect(events('auth.reset.ignored')).toHaveLength(3));
    expect(events('auth.reset.ignored').map((entry) => entry.reason).sort()).toEqual(['admin_account', 'inactive_account', 'unknown_account']);
    expect(mailer.messages.map((message) => message.to)).toEqual(['analyst@example.test']);
  });

  it('au-delà de 3 demandes par adresse : même réponse, mais aucun message', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await forgot('analyst@example.test').expect(202);
      expect(response.body).toEqual({ accepted: true });
    }
    await vi.waitFor(() => expect(events('auth.reset.rate_limited')).toHaveLength(2));
    expect(mailer.messages).toHaveLength(3);
    // Les demandes d'un tiers ne consomment pas les codes de connexion du compte.
    await loggedIn();
  });

  it('plafond par adresse IP', async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) await reset('x'.repeat(43)).expect(400);
    expect((await reset('x'.repeat(43)).expect(429)).body.error.code).toBe('RESET_RATE_LIMITED');
    await forgot('analyst@example.test').expect(429);
  });

  it('refuse un lien expiré, ou devenu caduc : mot de passe, adresse, rôle ou état du compte modifié', async () => {
    let value = await token();
    clock += 15 * minute;
    await reset(value).expect(400);

    const changes: ((user: UserDocument) => void)[] = [
      (user) => { user.passwordHash = `${user.passwordHash}x`; },
      (user) => { user.sessionEpoch = 'nouvelle-valeur'; },
      (user) => { user.role = 'admin'; },
      (user) => { user.active = false; },
    ];
    for (const change of changes) {
      beforeEachAccount();
      value = await token();
      const user = account('analyst');
      change(user);
      const hash = user.passwordHash;
      await reset(value).expect(400);
      expect(user.passwordHash).toBe(hash);
    }

    function beforeEachAccount() {
      Object.assign(account('analyst'), { passwordHash, role: 'analyst', active: true });
      delete account('analyst').sessionEpoch;
      app = buildApp();
    }
  });

  it('un mot de passe trop court ne consomme pas le lien ; deux envois simultanés : un seul réussit', async () => {
    const value = await token();
    await reset(value, 'court').expect(400);
    const statuses = (await Promise.all([reset(value), reset(value)])).map((response) => response.status).sort();
    expect(statuses).toEqual([204, 400]);
  });

  it('le lien utilise l’origine configurée, pas l’en-tête Host', async () => {
    await request(app).post(resetPath).set({ ...csrf, Host: 'pirate.example' }).send({ email: 'analyst@example.test' }).expect(202);
    await vi.waitFor(() => expect(mailer.messages).toHaveLength(1));
    expect(mailer.messages[0]!.text).toContain(`${origin}/reset-password#`);
    expect(mailer.messages[0]!.text).not.toContain('pirate');
  });

  it('ni mot de passe, ni code, ni jeton dans les journaux', async () => {
    const agent = await loggedIn();
    await ask(agent).expect(202);
    const code = mailer.lastCode;
    await confirm(agent, code).expect(204);
    const value = await token(newEmail);
    await reset(value).expect(204);
    const output = JSON.stringify(logs.map(({ timestamp: _timestamp, ip: _ip, userId: _userId, ...entry }) => entry));
    for (const secret of [password, newPassword, code, value, '$argon2']) expect(output).not.toContain(secret);
  });
});

describe('AUTH-03 — messagerie non configurée', () => {
  it('les fonctions sont annoncées indisponibles et les demandes n’existent pas', async () => {
    app = buildApp(baseConfig);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@example.test', password }).expect(200);
    expect((await agent.get(emailPath).expect(200)).body).toEqual({ available: false, pending: null });
    expect((await request(app).get(resetPath).expect(200)).body).toEqual({ available: false });
    await ask(agent).expect(404);
    await request(app).post(resetPath).set(csrf).send({ email: 'analyst@example.test' }).expect(404);
    expect(mailer.messages).toHaveLength(0);
  });

  it('sans changement d’adresse, l’empreinte de session reste celle des comptes existants', () => {
    expect(credentialTagFor({ passwordHash: 'abc' })).toBe('ba7816bf8f01cfea414140de5dae2223');
    expect(credentialTagFor({ passwordHash: 'abc', sessionEpoch: '1' })).not.toBe('ba7816bf8f01cfea414140de5dae2223');
  });
});

describe('AUTH-03 — commande locale pour un administrateur', () => {
  async function run(email: string, secrets: string[], confirmation = 'oui') {
    const recorded: RecoveryEvent[] = [];
    let cleared = 0;
    const lines: string[] = [];
    const answers = [email, confirmation];
    const outcome = await runAdminPasswordReset({
      users: userStore,
      otp: { recordRecoveryEvent: async (event) => { recorded.push(event); }, clearLimits: async () => { cleared += 1; } },
      osUser: 'testeur', host: 'poste-test',
    }, { ask: async () => answers.shift() ?? '', askSecret: async () => secrets.shift() ?? '', print: (line) => { lines.push(line); } });
    return { outcome, recorded, cleared, output: lines.join('\n') };
  }

  it('remplace le mot de passe, ferme les sessions et laisse une trace sans secret', async () => {
    const agent = await loggedIn('admin@example.test');
    const result = await run('admin@example.test', [newPassword, newPassword]);
    expect(result).toMatchObject({ outcome: 'reset', cleared: 1 });
    expect(result.recorded).toMatchObject([{ outcome: 'password_reset', osUser: 'testeur', host: 'poste-test' }]);
    expect(JSON.stringify(result) + JSON.stringify(logs)).not.toContain(newPassword);
    await agent.get('/api/v1/auth/me').expect(401);
    await loggedIn('admin@example.test', newPassword);
  });

  it.each([
    ['compte inconnu', 'inconnu@example.test', [newPassword, newPassword], 'oui', 'refused_account', 'unknown_account'],
    ['analyste', 'analyst@example.test', [newPassword, newPassword], 'oui', 'refused_account', 'not_admin'],
    ['mot de passe trop court', 'admin@example.test', ['court', 'court'], 'oui', 'refused_password', 'invalid_new_password'],
    ['confirmation différente', 'admin@example.test', [newPassword, `${newPassword}x`], 'oui', 'refused_password', 'password_mismatch'],
    ['sans « oui »', 'admin@example.test', [newPassword, newPassword], 'non', 'refused_not_confirmed', 'not_confirmed'],
  ])('refus : %s', async (_label, email, secrets, confirmation, outcome, reason) => {
    const result = await run(email, [...secrets], confirmation);
    expect(result).toMatchObject({ outcome, cleared: 0, recorded: [{ outcome: 'refused', reason }] });
    expect(list().every((user) => user.passwordHash === passwordHash)).toBe(true);
  });
});
