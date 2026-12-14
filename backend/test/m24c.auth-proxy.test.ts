// Mission 24C — Lot 1 (M24A-01, M24A-03) : limitation des tentatives et proxy HTTPS.
// Reproduit les scénarios observés en Mission 24B, avec l'application réelle (createApp) et un
// magasin de sessions en mémoire. Aucune base de données.
import session from 'express-session';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { createApp } from '../src/app.js';
import { readConfig, type AppConfig } from '../src/config/env.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import {
  DEFAULT_LOGIN_FAILURES_PER_ACCOUNT,
  DEFAULT_LOGIN_FAILURES_PER_IP,
} from '../src/modules/auth/auth.routes.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'mission-24c-password';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

const usersByEmail = new Map<string, UserDocument>();
const usersById = new Map<string, UserDocument>();
let users: UserStore;

function makeUser(name: string, role: UserRole, passwordHash: string): void {
  const user: UserDocument = {
    _id: new ObjectId(),
    emailNormalized: `${name}@m24c.test`,
    displayName: name,
    passwordHash,
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  usersByEmail.set(user.emailNormalized, user);
  usersById.set(user._id.toHexString(), user);
}

beforeAll(async () => {
  const passwordHash = await hashPassword(password);
  makeUser('admin', 'admin', passwordHash);
  makeUser('analyst', 'analyst', passwordHash);
  makeUser('analyst2', 'analyst', passwordHash);
  makeUser('viewer', 'viewer', passwordHash);
  users = {
    ensureIndexes: vi.fn(async () => undefined),
    findByEmail: vi.fn(async (email: string) => usersByEmail.get(email.trim().toLowerCase()) ?? null),
    findById: vi.fn(async (id: string) => usersById.get(id) ?? null),
    create: vi.fn(async () => { throw new Error('not used'); }),
    touchLastLogin: vi.fn(async () => undefined),
    count: vi.fn(async () => usersById.size),
    countAdmins: vi.fn(async () => 1),
  };
});

function buildApp(options: { production?: boolean; trustProxy?: 'loopback' | false } = {}) {
  const config: AppConfig = {
    nodeEnv: options.production ? 'production' : 'test',
    port: 3000,
    mongoUri: 'mongodb://127.0.0.1:27017',
    mongoDb: 'ai_soc_test',
    frontendOrigin,
    sessionSecret: 'mission-24c-session-secret-long-enough',
    sessionStoreHmacKey: 'mission-24c-session-hmac-key-long-enough',
    isProduction: options.production ?? false,
    trustProxy: options.trustProxy ?? false,
  };
  const sessionStore = new session.MemoryStore();
  const app = createApp({
    db: { command: vi.fn(async () => ({ ok: 1 })) } as unknown as Db,
    imports: {} as ImportsRepository,
    users,
    sessionStore,
    config,
  });
  return { app, sessionStore };
}

function login(app: ReturnType<typeof createApp>, email: string, pass: string, extra: Record<string, string> = {}) {
  return request(app).post('/api/v1/auth/login').set({ ...csrf, ...extra }).send({ email, password: pass });
}

function storedSessions(store: session.MemoryStore): Promise<number> {
  return new Promise((resolve, reject) => store.length((error, length) => (error ? reject(error) : resolve(length ?? 0))));
}

/** Cookie « nom=valeur » envoyé explicitement (le jar de supertest ignore les cookies Secure en HTTP). */
function sessionCookie(response: request.Response): string {
  const header = response.headers['set-cookie'] as unknown as string[] | undefined;
  return (header ?? []).map((cookie) => cookie.split(';')[0]).join('; ');
}

describe('M24A-01 — connexion : seuls les échecs comptent', () => {
  it('huit connexions réussies (et davantage) ne bloquent ni ce compte ni les utilisateurs suivants', async () => {
    const { app } = buildApp();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      expect((await login(app, 'admin@m24c.test', password)).status).toBe(200);
    }
    expect((await login(app, 'analyst@m24c.test', password)).status).toBe(200);
  });

  it('derrière un proxy de confiance, les échecs d’une IP ne bloquent que cette IP', async () => {
    const { app } = buildApp({ trustProxy: 'loopback' });
    const attacker = { 'X-Forwarded-For': '198.51.100.1' };
    for (let attempt = 0; attempt < DEFAULT_LOGIN_FAILURES_PER_IP; attempt += 1) {
      // Emails tous différents : seul le limiteur par IP est sollicité.
      expect((await login(app, `inconnu-${attempt}@m24c.test`, 'mauvais', attacker)).status).toBe(401);
    }
    const blocked = await login(app, 'admin@m24c.test', password, attacker);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('LOGIN_RATE_LIMITED');

    const otherUser = await login(app, 'viewer@m24c.test', password, { 'X-Forwarded-For': '198.51.100.2' });
    expect(otherUser.status).toBe(200);
  });

  it('sans proxy de confiance, X-Forwarded-For fourni par le client est ignoré (pas de contournement)', async () => {
    const { app } = buildApp({ trustProxy: false });
    for (let attempt = 0; attempt < DEFAULT_LOGIN_FAILURES_PER_IP; attempt += 1) {
      await login(app, `inconnu-${attempt}@m24c.test`, 'mauvais', { 'X-Forwarded-For': `203.0.113.${attempt + 1}` });
    }
    const spoofed = await login(app, 'viewer@m24c.test', password, { 'X-Forwarded-For': '203.0.113.250' });
    expect(spoofed.status).toBe(429);
  });

  it('un compte ciblé est protégé contre la force brute répartie sur plusieurs IP', async () => {
    const { app } = buildApp({ trustProxy: 'loopback' });
    for (let attempt = 0; attempt < DEFAULT_LOGIN_FAILURES_PER_ACCOUNT; attempt += 1) {
      const failure = await login(app, 'analyst@m24c.test', `mauvais-${attempt}`, { 'X-Forwarded-For': `192.0.2.${attempt + 1}` });
      expect(failure.status).toBe(401);
    }
    // Pendant le blocage, même le bon mot de passe est refusé, depuis une IP neuve.
    const correctPassword = await login(app, 'analyst@m24c.test', password, { 'X-Forwarded-For': '192.0.2.200' });
    expect(correctPassword.status).toBe(429);
    expect(correctPassword.body.error.code).toBe('LOGIN_RATE_LIMITED');
    // Les autres comptes, y compris depuis la même IP, ne sont pas touchés.
    expect((await login(app, 'viewer@m24c.test', password, { 'X-Forwarded-For': '192.0.2.200' })).status).toBe(200);
  });

  it('un compte inexistant reçoit exactement les mêmes réponses qu’un compte réel (aucune révélation)', async () => {
    const { app } = buildApp({ trustProxy: 'loopback' });
    const sequence = async (email: string, prefix: string) => {
      const statuses: number[] = [];
      const bodies: unknown[] = [];
      for (let attempt = 0; attempt <= DEFAULT_LOGIN_FAILURES_PER_ACCOUNT; attempt += 1) {
        const response = await login(app, email, 'mauvais', { 'X-Forwarded-For': `${prefix}.${attempt + 1}` });
        statuses.push(response.status);
        bodies.push(response.body);
      }
      return { statuses, bodies };
    };
    const real = await sequence('analyst2@m24c.test', '198.18.0');
    const ghost = await sequence('fantome@m24c.test', '198.18.1');
    expect(real.statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect(ghost).toEqual(real);
  });
});

describe('M24A-01 — imports : limite par compte, sans blocage collectif', () => {
  it('5 imports d’un analyste ne bloquent pas un autre compte', async () => {
    const { app } = buildApp();
    const analyst = request.agent(app);
    const admin = request.agent(app);
    await analyst.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@m24c.test', password }).expect(200);
    await admin.post('/api/v1/auth/login').set(csrf).send({ email: 'admin@m24c.test', password }).expect(200);

    // Requêtes invalides (400) : elles comptent pour le limiteur sans toucher à la base.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await analyst.post('/api/v1/imports?format=csv').set(csrf)).status).toBe(400);
    }
    const sixth = await analyst.post('/api/v1/imports?format=csv').set(csrf);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('IMPORT_RATE_LIMITED');

    const otherAccount = await admin.post('/api/v1/imports?format=csv').set(csrf);
    expect(otherAccount.status).toBe(400);
  });
});

describe('M24A-03 — proxy HTTPS et cookie de session', () => {
  it('production derrière un proxy HTTPS de confiance : cookie Secure posé et session reconnue par /auth/me', async () => {
    const { app } = buildApp({ production: true, trustProxy: 'loopback' });
    const https = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '198.51.100.7' };
    const response = await login(app, 'viewer@m24c.test', password, https);
    expect(response.status).toBe(200);
    const setCookie = (response.headers['set-cookie'] as unknown as string[])[0]!;
    expect(setCookie).toMatch(/^ai-soc\.sid=/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');

    const me = await request(app).get('/api/v1/auth/me').set({ ...https, Cookie: sessionCookie(response) });
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('viewer@m24c.test');
  });

  it('production sans HTTPS : 403 HTTPS_REQUIRED, aucun cookie et aucune session orpheline', async () => {
    const { app, sessionStore } = buildApp({ production: true, trustProxy: 'loopback' });
    const response = await login(app, 'viewer@m24c.test', password);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('HTTPS_REQUIRED');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await storedSessions(sessionStore)).toBe(0);
  });

  it('production sans proxy de confiance : X-Forwarded-Proto du client n’est pas cru', async () => {
    const { app, sessionStore } = buildApp({ production: true, trustProxy: false });
    const response = await login(app, 'viewer@m24c.test', password, { 'X-Forwarded-Proto': 'https' });
    expect(response.status).toBe(403);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await storedSessions(sessionStore)).toBe(0);
  });

  it('développement sans proxy : cookie HttpOnly et SameSite=Lax sans Secure, session fonctionnelle', async () => {
    const { app, sessionStore } = buildApp();
    const agent = request.agent(app);
    const response = await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'viewer@m24c.test', password });
    expect(response.status).toBe(200);
    const setCookie = (response.headers['set-cookie'] as unknown as string[])[0]!;
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).not.toContain('Secure');
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    expect(await storedSessions(sessionStore)).toBe(1);
  });
});

describe('Mission 24C — configuration (AI_SOC_TRUST_PROXY, AI_SOC_ML_SHARED_SECRET)', () => {
  const base = { SESSION_SECRET: 's'.repeat(32), SESSION_STORE_HMAC_KEY: 'k'.repeat(32) };
  const sharedSecret = 'm'.repeat(40);

  it('développement : X-Forwarded-* ignoré par défaut, secret ML facultatif', () => {
    const config = readConfig(base);
    expect(config.trustProxy).toBe(false);
    expect(config.mlSharedSecret).toBeUndefined();
  });

  it('production : proxy local et secret ML obligatoires', () => {
    expect(() => readConfig({ ...base, NODE_ENV: 'production', AI_SOC_ML_SHARED_SECRET: sharedSecret }))
      .toThrow('AI_SOC_TRUST_PROXY=loopback');
    expect(() => readConfig({ ...base, NODE_ENV: 'production', AI_SOC_TRUST_PROXY: 'loopback' }))
      .toThrow('AI_SOC_ML_SHARED_SECRET');
    // Depuis la clôture de la Mission 24, MONGODB_DB est aussi obligatoire en production.
    // Depuis la Mission AUTH-01, la double authentification l'est également.
    const config = readConfig({
      ...base, NODE_ENV: 'production', MONGODB_DB: 'ai_soc_prod', AI_SOC_TRUST_PROXY: 'loopback', AI_SOC_ML_SHARED_SECRET: sharedSecret,
      AI_SOC_AUTH_OTP: 'required', AI_SOC_OTP_HMAC_KEY: 'o'.repeat(40), AI_SOC_SMTP_HOST: 'smtp.example.test',
      AI_SOC_SMTP_PORT: '587', AI_SOC_SMTP_SECURITY: 'starttls', AI_SOC_SMTP_FROM: 'noreply@example.test',
    });
    expect(config.trustProxy).toBe('loopback');
    expect(config.mlSharedSecret).toBe(sharedSecret);
  });

  it.each(['true', '1', '10.0.0.1', 'uniquelocal', ''])('refuse AI_SOC_TRUST_PROXY=%j (aucune confiance aveugle)', (value) => {
    expect(() => readConfig({ ...base, AI_SOC_TRUST_PROXY: value })).toThrow('AI_SOC_TRUST_PROXY');
  });

  it('refuse un secret ML trop court sans jamais recopier sa valeur', () => {
    const tooShort = 'secret-trop-court-123';
    let message = '';
    try {
      readConfig({ ...base, AI_SOC_ML_SHARED_SECRET: tooShort });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('AI_SOC_ML_SHARED_SECRET');
    expect(message).not.toContain(tooShort);
  });

  it('valide l’empreinte attendue du modèle', () => {
    expect(readConfig({ ...base, AI_SOC_ML_MODEL_SHA256: 'a'.repeat(64) }).mlExpectedModelSha256).toBe('a'.repeat(64));
    expect(() => readConfig({ ...base, AI_SOC_ML_MODEL_SHA256: 'A'.repeat(64) })).toThrow('AI_SOC_ML_MODEL_SHA256');
  });
});
