import expressSession from 'express-session';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import type { AppConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import type { PublicUser, UserDocument, UserStore, UserRole } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';

const frontendOrigin = 'http://localhost:5173';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

function makeUser(role: UserRole, active = true): UserDocument {
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}-${active}@example.test`,
    displayName: role,
    passwordHash: '$argon2id$test',
    role,
    active,
    createdAt: new Date('2026-12-01T12:00:00Z'),
    updatedAt: new Date('2026-12-01T12:00:00Z'),
  };
}

function publicUser(user: UserDocument): PublicUser {
  return {
    id: user._id.toHexString(),
    email: user.emailNormalized,
    displayName: user.displayName,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

function makeStore() {
  const users = new Map<string, UserDocument>();
  const admin = makeUser('admin');
  const analyst = makeUser('analyst');
  users.set(admin._id.toHexString(), admin);
  users.set(analyst._id.toHexString(), analyst);

  const store: UserStore = {
    ensureIndexes: vi.fn(async () => undefined),
    findByEmail: vi.fn(async (email: string) => [...users.values()].find((user) => user.emailNormalized === email.trim().toLowerCase()) ?? null),
    findById: vi.fn(async (id: string) => users.get(id) ?? null),
    create: vi.fn(async (input) => {
      const user: UserDocument = {
        _id: new ObjectId(),
        emailNormalized: input.email.trim().toLowerCase(),
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        role: input.role,
        active: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      users.set(user._id.toHexString(), user);
      return user;
    }),
    touchLastLogin: vi.fn(async () => undefined),
    count: vi.fn(async () => users.size),
    countAdmins: vi.fn(async () => [...users.values()].filter((user) => user.role === 'admin' && user.active).length),
    listUsers: vi.fn(async () => [...users.values()].map(publicUser)),
    createManaged: vi.fn(async (input) => publicUser(await store.create!(input))),
    updateRole: vi.fn(async (id: string, role: UserRole) => {
      const user = users.get(id);
      if (!user) return null;
      if (user.role === 'admin' && role !== 'admin' && await store.countAdmins!() <= 1) {
        throw new Error('LAST_ACTIVE_ADMIN');
      }
      user.role = role;
      user.updatedAt = new Date();
      return publicUser(user);
    }),
    setActive: vi.fn(async (id: string, active: boolean) => {
      const user = users.get(id);
      if (!user) return null;
      if (user.role === 'admin' && user.active && !active && await store.countAdmins!() <= 1) {
        throw new Error('LAST_ACTIVE_ADMIN');
      }
      user.active = active;
      user.updatedAt = new Date();
      return publicUser(user);
    }),
  };
  return { store, users, admin, analyst };
}

function makeApp(store: UserStore) {
  const password = 'sprint-admin-password';
  const config: AppConfig = {
    nodeEnv: 'test',
    port: 3000,
    mongoUri: 'mongodb://127.0.0.1:27017',
    mongoDb: 'ai_soc_admin_test',
    frontendOrigin,
    sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
    sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough',
    isProduction: false,
  };
  return { app: createApp({
    db: { collection: vi.fn(() => ({ createIndex: vi.fn(async () => undefined) })) } as unknown as Db,
    users: store,
    sessionStore: new expressSession.MemoryStore(),
    config,
  }), password };
}

describe('routes administrateur', () => {
  it('liste, crée et modifie uniquement avec un admin connecté', async () => {
    const { store, users, admin, analyst } = makeStore();
    const passwordHash = await hashPassword('strong-synthetic-password');
    admin.passwordHash = passwordHash;
    analyst.passwordHash = passwordHash;
    const { app } = makeApp(store);
    const adminAgent = request.agent(app);
    await adminAgent.post('/api/v1/auth/login').set(csrfHeaders)
      .send({ email: admin.emailNormalized, password: 'strong-synthetic-password' }).expect(200);

    const listed = await adminAgent.get('/api/v1/admin/users').expect(200);
    expect(listed.body.users).toHaveLength(2);
    expect(JSON.stringify(listed.body)).not.toContain(admin.passwordHash);

    const created = await adminAgent.post('/api/v1/admin/users').set(csrfHeaders).send({
      email: 'new-user@example.test',
      displayName: 'Synthetic Analyst',
      password: 'strong-synthetic-password',
      role: 'analyst',
    }).expect(201);
    expect(created.body.user).toMatchObject({
      email: 'new-user@example.test',
      displayName: 'Synthetic Analyst',
      role: 'analyst',
      active: true,
    });
    expect(JSON.stringify(created.body)).not.toContain('password');

    const createdId = created.body.user.id as string;
    await adminAgent.patch(`/api/v1/admin/users/${createdId}`).set(csrfHeaders)
      .send({ role: 'viewer' }).expect(200);

    const analystAgent = request.agent(app);
    await analystAgent.post('/api/v1/auth/login').set(csrfHeaders)
      .send({ email: analyst.emailNormalized, password: 'strong-synthetic-password' }).expect(200);
    await analystAgent.get('/api/v1/admin/users').expect(403);

    const viewer = makeUser('viewer');
    viewer.passwordHash = passwordHash;
    users.set(viewer._id.toHexString(), viewer);
    const viewerAgent = request.agent(app);
    await viewerAgent.post('/api/v1/auth/login').set(csrfHeaders)
      .send({ email: viewer.emailNormalized, password: 'strong-synthetic-password' }).expect(200);
    await viewerAgent.get('/api/v1/admin/users').expect(403);
  });

  it('refuse la rétrogradation ou la désactivation du dernier administrateur actif', async () => {
    const { store, admin } = makeStore();
    const { app } = makeApp(store);
    const password = 'strong-synthetic-password';
    admin.passwordHash = await hashPassword(password);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrfHeaders)
      .send({ email: admin.emailNormalized, password }).expect(200);

    await agent.patch(`/api/v1/admin/users/${admin._id.toHexString()}`).set(csrfHeaders)
      .send({ role: 'viewer' }).expect(409);
    await agent.patch(`/api/v1/admin/users/${admin._id.toHexString()}`).set(csrfHeaders)
      .send({ active: false }).expect(409);
  });
});
