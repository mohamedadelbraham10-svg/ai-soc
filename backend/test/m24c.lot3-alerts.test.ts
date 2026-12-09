// Mission 24C — Lot 3 (M24A-07) : liste des alertes bornée (profondeur de pagination, durée
// maximale côté MongoDB, limite de débit par compte). Application réelle (createApp), dépôt
// d'alertes simulé, aucune base de données.
import session from 'express-session';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { AlertListOptions, AlertsStore } from '../src/modules/alerts/alerts.types.js';
import { ALERTS_LIST_REQUESTS_PER_MINUTE } from '../src/modules/alerts/alerts.routes.js';
import { ALERTS_LIST_MAX_TIME_MS, AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import { ALERTS_MAX_PAGINATION_DEPTH } from '../src/modules/alerts/alerts.schemas.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'mission-24c-lot3-password';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

let passwordHash: string;
let users: UserStore;
let listImpl: (options: AlertListOptions) => Promise<unknown>;
let listCalls: AlertListOptions[];
let logEntries: SecurityLogEntry[];
let restoreSink: () => void;

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

beforeEach(() => {
  const byRole = new Map<UserRole, UserDocument>((['analyst', 'viewer'] as const).map((role) => [role, {
    _id: new ObjectId(), emailNormalized: `${role}@m24c-lot3.test`, displayName: role, passwordHash, role,
    active: true, createdAt: new Date(), updatedAt: new Date(),
  }]));
  users = {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => [...byRole.values()].find((user) => user.emailNormalized === email.trim().toLowerCase()) ?? null,
    findById: async (id) => [...byRole.values()].find((user) => user._id.toHexString() === id) ?? null,
    create: async () => { throw new Error('not used'); },
    touchLastLogin: async () => undefined,
    count: async () => byRole.size,
    countAdmins: async () => 1,
  };
  listCalls = [];
  listImpl = async (options) => ({ items: [], page: options.page, limit: options.limit, total: 0, totalPages: 0 });
  logEntries = [];
  restoreSink = setSecurityLogSink((entry) => logEntries.push(entry));
});

afterEach(() => restoreSink());

function buildApp() {
  const config: AppConfig = {
    nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test', frontendOrigin,
    sessionSecret: 'mission-24c-lot3-session-secret-long-enough',
    sessionStoreHmacKey: 'mission-24c-lot3-session-hmac-key-long-enough', isProduction: false, trustProxy: false,
  };
  const alerts = {
    list: vi.fn(async (options: AlertListOptions) => {
      listCalls.push(options);
      return listImpl(options);
    }),
  } as unknown as AlertsStore;
  return createApp({
    db: { command: vi.fn(async () => ({ ok: 1 })) } as unknown as Db,
    imports: {} as ImportsRepository,
    alerts,
    users,
    sessionStore: new session.MemoryStore(),
    config,
  });
}

async function agentFor(app: ReturnType<typeof createApp>, role: UserRole) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrf).send({ email: `${role}@m24c-lot3.test`, password }).expect(200);
  return agent;
}

describe('M24A-07 — profondeur de pagination bornée', () => {
  it('accepte jusqu’à 10 000 alertes de profondeur, refuse au-delà sans interroger le dépôt', async () => {
    const app = buildApp();
    const viewer = await agentFor(app, 'viewer');
    expect(ALERTS_MAX_PAGINATION_DEPTH).toBe(10_000);

    await viewer.get('/api/v1/alerts?page=500&limit=20').expect(200);
    await viewer.get('/api/v1/alerts?page=100&limit=100').expect(200);
    expect(listCalls.map((call) => [call.page, call.limit])).toEqual([[500, 20], [100, 100]]);

    for (const query of ['page=501&limit=20', 'page=101&limit=100', 'page=100000&limit=100', 'page=10001&limit=1']) {
      const response = await viewer.get(`/api/v1/alerts?${query}`);
      expect(response.status, query).toBe(400);
      expect(response.body.error.code).toBe('INVALID_QUERY');
    }
    expect(listCalls).toHaveLength(2);
  });

  it('la pagination par défaut et les filtres existants restent inchangés', async () => {
    const app = buildApp();
    const viewer = await agentFor(app, 'viewer');
    await viewer.get('/api/v1/alerts').expect(200);
    await viewer.get('/api/v1/alerts?status=open&priority=high&page=2&limit=5&search=flow').expect(200);
    expect(listCalls[0]).toMatchObject({ page: 1, limit: 20 });
    expect(listCalls[1]).toMatchObject({ page: 2, limit: 5, filters: { status: 'open', priority: 'high', search: 'flow' } });
  });
});

describe('M24A-07 — requête trop longue côté MongoDB', () => {
  it('MaxTimeMSExpired (code 50) : 503 ALERTS_QUERY_TIMEOUT explicite, pas une erreur 500', async () => {
    listImpl = async () => { throw Object.assign(new Error('operation exceeded time limit'), { code: 50, codeName: 'MaxTimeMSExpired' }); };
    const app = buildApp();
    const viewer = await agentFor(app, 'viewer');
    const response = await viewer.get('/api/v1/alerts?search=r%C3%A9seau');
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('ALERTS_QUERY_TIMEOUT');
    expect(JSON.stringify(response.body)).not.toContain('exceeded');
  });

  it('une autre erreur du dépôt reste une erreur interne générique', async () => {
    listImpl = async () => { throw new Error('panne'); };
    const app = buildApp();
    const viewer = await agentFor(app, 'viewer');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await viewer.get('/api/v1/alerts');
    errorSpy.mockRestore();
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('le dépôt transmet la durée maximale à la lecture et au comptage', async () => {
    const cursor = {
      sort: vi.fn(() => cursor), skip: vi.fn(() => cursor), limit: vi.fn(() => cursor),
      maxTimeMS: vi.fn(() => cursor), toArray: vi.fn(async () => []),
    };
    const collection = { find: vi.fn(() => cursor), countDocuments: vi.fn(async () => 0) };
    const db = { collection: vi.fn(() => collection) } as unknown as Db;

    await new AlertsRepository(db).list({ page: 1, limit: 20, filters: { search: 'x' } });
    expect(ALERTS_LIST_MAX_TIME_MS).toBe(2_000);
    expect(cursor.maxTimeMS).toHaveBeenCalledWith(2_000);
    expect(collection.countDocuments).toHaveBeenCalledWith(expect.any(Object), { maxTimeMS: 2_000 });

    await new AlertsRepository(db, 15).list({ page: 1, limit: 20, filters: {} });
    expect(cursor.maxTimeMS).toHaveBeenLastCalledWith(15);
  });
});

describe('M24A-07 — limite de débit par compte', () => {
  it(`au-delà de ${ALERTS_LIST_REQUESTS_PER_MINUTE} consultations par minute : 429 pour ce compte seulement, journalisé`, async () => {
    const app = buildApp();
    const viewer = await agentFor(app, 'viewer');
    const analyst = await agentFor(app, 'analyst');
    for (let call = 0; call < ALERTS_LIST_REQUESTS_PER_MINUTE; call += 1) {
      expect((await viewer.get('/api/v1/alerts')).status).toBe(200);
    }
    const blocked = await viewer.get('/api/v1/alerts?search=terme-confidentiel');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('ALERTS_RATE_LIMITED');
    expect(listCalls).toHaveLength(ALERTS_LIST_REQUESTS_PER_MINUTE);

    expect((await analyst.get('/api/v1/alerts')).status).toBe(200);
    const logged = logEntries.filter((entry) => entry.event === 'alerts.rate_limited');
    expect(logged).toHaveLength(1);
    // Chemin demandé, sans la chaîne de requête : le terme recherché n'est pas journalisé.
    expect(logged[0]).toMatchObject({ level: 'warn', method: 'GET', path: '/api/v1/alerts' });
    expect(JSON.stringify(logEntries)).not.toContain('terme-confidentiel');
  });

  it('une requête non authentifiée est refusée avant le limiteur (401, rien consommé)', async () => {
    const app = buildApp();
    await request(app).get('/api/v1/alerts').expect(401);
    expect(listCalls).toHaveLength(0);
  });
});
