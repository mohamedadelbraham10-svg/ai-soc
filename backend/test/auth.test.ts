import session from 'express-session';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import type { MongoClient } from 'mongodb';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { createMongoSessionStore, hashSessionStoreId } from '../src/middleware/session.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'sprint-one-password';
const headers = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

const usersByEmail = new Map<string, UserDocument>();
const usersById = new Map<string, UserDocument>();
let store: UserStore;
let app: ReturnType<typeof createApp>;

const config: AppConfig = {
  nodeEnv: 'test',
  port: 3000,
  mongoUri: 'mongodb://127.0.0.1:27017',
  mongoDb: 'ai_soc_test',
  frontendOrigin,
  sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
  sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough',
  isProduction: false,
};

function makeUser(role: UserRole, passwordHash: string): UserDocument {
  const user: UserDocument = {
    _id: new ObjectId(),
    emailNormalized: `${role}@example.test`,
    displayName: role,
    passwordHash,
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  usersByEmail.set(user.emailNormalized, user);
  usersById.set(user._id.toHexString(), user);
  return user;
}

beforeAll(async () => {
  const passwordHash = await hashPassword(password);
  makeUser('admin', passwordHash);
  makeUser('analyst', passwordHash);
  makeUser('viewer', passwordHash);
  store = {
    ensureIndexes: vi.fn(async () => undefined),
    findByEmail: vi.fn(async (email: string) => usersByEmail.get(email.trim().toLowerCase()) ?? null),
    findById: vi.fn(async (id: string) => usersById.get(id) ?? null),
    create: vi.fn(async () => { throw new Error('not used'); }),
    touchLastLogin: vi.fn(async () => undefined),
    count: vi.fn(async () => usersById.size),
    countAdmins: vi.fn(async () => 1),
  };

  const db = { command: vi.fn(async () => ({ ok: 1 })) } as unknown as Db;
  const imports = {} as ImportsRepository;
  app = createApp({
    db,
    imports,
    users: store,
    sessionStore: new session.MemoryStore(),
    config,
  });
});

function login(agent: ReturnType<typeof request.agent>, role: UserRole) {
  return agent
    .post('/api/v1/auth/login')
    .set(headers)
    .send({ email: `${role}@example.test`, password });
}

describe('régressions Sprint 1 — API d’authentification', () => {
  it('accepte un login valide, expose /me et invalide la session au logout', async () => {
    const agent = request.agent(app);
    const loginResponse = await login(agent, 'viewer').expect(200);
    expect(loginResponse.body.user).toMatchObject({ email: 'viewer@example.test', role: 'viewer' });
    const cookie = loginResponse.headers['set-cookie']?.[0]?.split(';', 1)[0];
    expect(cookie).toContain('ai-soc.sid=');
    expect(loginResponse.headers['set-cookie']?.[0]).toContain('HttpOnly');

    const current = await agent.get('/api/v1/auth/me').expect(200);
    expect(current.body.user).toMatchObject({ email: 'viewer@example.test', role: 'viewer' });
    await agent.post('/api/v1/auth/logout').set(headers).expect(204);
    await agent.get('/api/v1/auth/me').expect(401);
    await request(app).get('/api/v1/auth/me').set('Cookie', cookie ?? '').expect(401);
  });

  it('renvoie la même erreur pour un compte inconnu et un mot de passe incorrect', async () => {
    const unknown = await request(app)
      .post('/api/v1/auth/login')
      .set(headers)
      .send({ email: 'unknown@example.test', password })
      .expect(401);
    const wrongPassword = await request(app)
      .post('/api/v1/auth/login')
      .set(headers)
      .send({ email: 'viewer@example.test', password: 'wrong-password' })
      .expect(401);
    expect(unknown.body).toEqual(wrongPassword.body);
  });

  it('autorise admin et refuse analyst/viewer sur la route admin', async () => {
    for (const role of ['analyst', 'viewer'] as const) {
      const agent = request.agent(app);
      await login(agent, role).expect(200);
      await agent.get('/api/v1/admin/status').expect(403);
    }
    const adminAgent = request.agent(app);
    await login(adminAgent, 'admin').expect(200);
    await adminAgent.get('/api/v1/admin/status').expect(200, { status: 'ok', userCount: 3 });
  });

  it('exige origine et garde CSRF pour les changements d’état et valide le corps', async () => {
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'viewer@example.test', password })
      .expect(403);
    await request(app)
      .post('/api/v1/auth/login')
      .set({ Origin: 'https://outside.example', 'X-CSRF-Guard': '1' })
      .send({ email: 'viewer@example.test', password })
      .expect(403);
    await request(app)
      .post('/api/v1/auth/login')
      .set(headers)
      .send({ email: 'viewer@example.test', password, role: 'admin' })
      .expect(400);
  });

  it('répond au healthcheck et garde les mots de passe sous forme de hash Argon2id', async () => {
    await request(app).get('/api/v1/health').expect(200, { status: 'ok' });
    expect(usersByEmail.get('admin@example.test')?.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('refuse une session mémoire après son expiration', async () => {
    const shortLivedApp = createApp({
      db: { command: vi.fn(async () => ({ ok: 1 })) } as unknown as Db,
      imports: {} as ImportsRepository,
      users: store,
      sessionStore: new session.MemoryStore(),
      config,
      sessionMaxAgeMs: 80,
    });
    const agent = request.agent(shortLivedApp);
    await login(agent, 'viewer').expect(200);
    await new Promise((resolve) => setTimeout(resolve, 160));
    await agent.get('/api/v1/auth/me').expect(401);
  });

  it('stocke les sessions Mongo sous une clé HMAC dérivée', async () => {
    const documents = new Map<string, { session: string | session.SessionData; expires?: Date }>();
    const collection = {
      createIndex: vi.fn(async () => 'expires_1'),
      updateOne: vi.fn(async (filter: { _id: string }, update: { $set: { session: string | session.SessionData; expires?: Date } }) => {
        const isNew = !documents.has(filter._id);
        documents.set(filter._id, update.$set);
        return { upsertedCount: Number(isNew) };
      }),
      findOne: vi.fn(async (filter: { _id: string }) => documents.get(filter._id) ?? null),
      deleteOne: vi.fn(async (filter: { _id: string }) => ({ deletedCount: Number(documents.delete(filter._id)) })),
    };
    const fakeClient = { db: () => ({ collection: () => collection }) } as unknown as MongoClient;
    const mongoStore = createMongoSessionStore(fakeClient, config, 30_000);
    const sessionId = 'opaque-session-id-for-import-tests';
    const sessionData: session.SessionData = {
      cookie: { originalMaxAge: 30_000, expires: new Date(Date.now() + 30_000), httpOnly: true, path: '/' },
      userId: 'test-user-id',
    };

    await new Promise<void>((resolve, reject) => {
      mongoStore.set(sessionId, sessionData, (error) => error ? reject(error) : resolve());
    });

    const expectedKey = hashSessionStoreId(sessionId, config.sessionStoreHmacKey);
    expect(documents.has(expectedKey)).toBe(true);
    expect(documents.has(sessionId)).toBe(false);
    expect(documents.get(expectedKey)?.expires).toBeInstanceOf(Date);

    const restored = await new Promise<session.SessionData | null>((resolve, reject) => {
      mongoStore.get(sessionId, (error, value) => error ? reject(error) : resolve(value ?? null));
    });
    expect(restored?.userId).toBe('test-user-id');

    await new Promise<void>((resolve, reject) => {
      mongoStore.destroy(sessionId, (error) => error ? reject(error) : resolve());
    });
    expect(documents.has(expectedKey)).toBe(false);
  });
});
