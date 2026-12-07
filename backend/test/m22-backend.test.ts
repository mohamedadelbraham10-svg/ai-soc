import expressSession from 'express-session';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { AppConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import type { PublicUser, UserDocument, UserStore } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';

/**
 * Mission 22 : reproductions sans MongoDB.
 * S1 : un corps JSON trop volumineux ou dans un jeu de caractères non pris en charge
 *      provoquait une erreur 500 au lieu de 413 / 415.
 * S2 : une collision d'unicité sur l'email (création concurrente) provoquait une erreur 500
 *      au lieu de 409 EMAIL_ALREADY_EXISTS.
 */
const frontendOrigin = 'http://localhost:5173';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const password = 'strong-synthetic-password';

const config: AppConfig = {
  nodeEnv: 'test',
  port: 3000,
  mongoUri: 'mongodb://127.0.0.1:27017',
  mongoDb: 'ai_soc_m22_unit_not_used',
  frontendOrigin,
  sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
  sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough',
  isProduction: false,
};

async function makeAdminApp(options: { createManaged?: UserStore['createManaged'] } = {}) {
  const admin: UserDocument = {
    _id: new ObjectId(),
    emailNormalized: 'admin@example.test',
    displayName: 'Admin',
    passwordHash: await hashPassword(password),
    role: 'admin',
    active: true,
    createdAt: new Date('2026-12-01T12:00:00Z'),
    updatedAt: new Date('2026-12-01T12:00:00Z'),
  };
  const store: UserStore = {
    ensureIndexes: vi.fn(async () => undefined),
    findByEmail: vi.fn(async (email: string) => (email.trim().toLowerCase() === admin.emailNormalized ? admin : null)),
    findById: vi.fn(async (id: string) => (id === admin._id.toHexString() ? admin : null)),
    create: vi.fn(async () => { throw new Error('non utilisé'); }),
    touchLastLogin: vi.fn(async () => undefined),
    count: vi.fn(async () => 1),
    countAdmins: vi.fn(async () => 1),
    listUsers: vi.fn(async () => [] as PublicUser[]),
    ...(options.createManaged ? { createManaged: options.createManaged } : {}),
  };
  const app = createApp({
    db: { collection: vi.fn(() => ({ createIndex: vi.fn(async () => undefined) })) } as unknown as Db,
    users: store,
    sessionStore: new expressSession.MemoryStore(),
    config,
  });
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrfHeaders).send({ email: admin.emailNormalized, password }).expect(200);
  return { app, agent, store };
}

describe('M22 S1 — erreurs de lecture du corps JSON', () => {
  it('répond 413 PAYLOAD_TOO_LARGE (et non 500) pour un corps JSON de plus de 16 Kio', async () => {
    const { agent } = await makeAdminApp();
    const response = await agent.post('/api/v1/auth/login').set(csrfHeaders)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'x@example.test', password: 'p'.repeat(20_000) }));
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(response.body.requestId).toEqual(expect.any(String));
  });

  it('répond 415 UNSUPPORTED_CHARSET (et non 500) pour un jeu de caractères non pris en charge', async () => {
    const { agent } = await makeAdminApp();
    const response = await agent.post('/api/v1/auth/login').set(csrfHeaders)
      .set('Content-Type', 'application/json; charset=iso-8859-15')
      .send(JSON.stringify({ email: 'x@example.test', password: 'p' }));
    expect(response.status).toBe(415);
    expect(response.body.error.code).toBe('UNSUPPORTED_CHARSET');
  });

  it('non-régression : JSON invalide toujours 400 INVALID_JSON, petit corps toujours accepté', async () => {
    const { agent } = await makeAdminApp();
    const invalid = await agent.post('/api/v1/auth/login').set(csrfHeaders)
      .set('Content-Type', 'application/json').send('{"email":');
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('INVALID_JSON');
    await agent.post('/api/v1/auth/login').set(csrfHeaders)
      .send({ email: 'admin@example.test', password }).expect(200);
  });

  it('non-régression : une vraie erreur serveur reste un 500 générique sans détail', async () => {
    const { agent } = await makeAdminApp({
      createManaged: vi.fn(async () => { throw new Error('panne simulée'); }),
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await agent.post('/api/v1/admin/users').set(csrfHeaders).send({
        email: 'new@example.test', displayName: 'Nouveau', password: 'strong-synthetic-password', role: 'viewer',
      });
      expect(response.status).toBe(500);
      expect(response.body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(response.body)).not.toContain('panne simulée');
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('M22 S2 — collision d’unicité sur l’email', () => {
  it('répond 409 EMAIL_ALREADY_EXISTS quand MongoDB rejette l’insertion (E11000 sur emailNormalized)', async () => {
    const duplicate = Object.assign(new Error('E11000 duplicate key error'), { code: 11000, keyPattern: { emailNormalized: 1 } });
    const { agent } = await makeAdminApp({ createManaged: vi.fn(async () => { throw duplicate; }) });
    const response = await agent.post('/api/v1/admin/users').set(csrfHeaders).send({
      email: 'race@example.test', displayName: 'Course', password: 'strong-synthetic-password', role: 'analyst',
    });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
  });

  it('ne masque pas une collision sur un autre index (reste 500)', async () => {
    const other = Object.assign(new Error('E11000 duplicate key error'), { code: 11000, keyPattern: { autreChamp: 1 } });
    const { agent } = await makeAdminApp({ createManaged: vi.fn(async () => { throw other; }) });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await agent.post('/api/v1/admin/users').set(csrfHeaders).send({
        email: 'other@example.test', displayName: 'Autre', password: 'strong-synthetic-password', role: 'analyst',
      });
      expect(response.status).toBe(500);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
