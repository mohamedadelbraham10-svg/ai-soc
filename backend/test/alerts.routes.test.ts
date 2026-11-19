import expressSession from 'express-session';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { AppConfig } from '../src/config/env.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { EventsStore } from '../src/modules/events/events.types.js';
import type { PredictionsStore } from '../src/modules/predictions/predictions.types.js';
import type { AlertsStore, AlertDto, AlertHistoryDto, AlertStats } from '../src/modules/alerts/alerts.types.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'alerts-route-test-password';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const alertId = new ObjectId();
const predictionId = new ObjectId();
const eventId = new ObjectId();
const sampleAlert: AlertDto = {
  id: alertId.toHexString(),
  predictionId: predictionId.toHexString(),
  eventId: eventId.toHexString(),
  title: 'Signal d’anomalie réseau',
  description: 'Flux signalé comme atypique, sans confirmation d’attaque.',
  score: 0.8,
  threshold: 0.5,
  priority: 'high',
  status: 'open',
  assignedTo: null,
  createdAt: '2026-11-06T12:00:00.000Z',
  updatedAt: '2026-11-06T12:00:00.000Z',
  resolvedAt: null,
};
const history: AlertHistoryDto[] = [{
  previousStatus: 'open',
  newStatus: 'open',
  changedBy: new ObjectId().toHexString(),
  changedByName: 'Admin',
  changedAt: sampleAlert.createdAt,
  comment: 'Création automatique',
}];
let passwordHash: string;

function makeHarness() {
  const usersByRole = new Map<UserRole, UserDocument>(
    (['admin', 'analyst', 'viewer'] as const).map((role) => [role, {
      _id: new ObjectId(),
      emailNormalized: `${role}@example.test`,
      displayName: role,
      passwordHash,
      role,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }]),
  );
  const users: UserStore = {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => [...usersByRole.values()].find((user) => user.emailNormalized === email) ?? null,
    findById: async (id) => [...usersByRole.values()].find((user) => user._id.toHexString() === id) ?? null,
    create: async () => { throw new Error('not used'); },
    touchLastLogin: async () => undefined,
    count: async () => usersByRole.size,
    countAdmins: async () => 1,
  };
  const alerts: AlertsStore = {
    ensureIndexes: async () => undefined,
    createFromPrediction: async () => sampleAlert,
    list: vi.fn(async (options) => ({
      items: [sampleAlert],
      page: options.page,
      limit: options.limit,
      total: 1,
      totalPages: 1,
    })),
    findById: async () => ({ ...sampleAlert, history }),
    getStats: async (): Promise<AlertStats> => ({
      total: 1,
      byStatus: { open: 1, investigating: 0, resolved: 0 },
      byPriority: { low: 0, medium: 0, high: 1, critical: 0 },
    }),
    getHistory: async () => history,
    updateStatus: vi.fn(async (input) => ({ ...sampleAlert, status: input.status })),
    assign: vi.fn(async (input) => ({ ...sampleAlert, assignedTo: input.assignedTo?.toHexString() ?? null })),
    isAssignableAnalyst: vi.fn(async (id) => id.equals(usersByRole.get('analyst')!._id)),
    listAssignees: async () => [...usersByRole.values()]
      .filter((user) => user.role !== 'viewer')
      .map((user) => ({ id: user._id.toHexString(), displayName: user.displayName, role: user.role as 'admin' | 'analyst' })),
  };
  const events: EventsStore = {
    list: async () => ({ events: [], nextCursor: null }),
    findById: async () => null,
  };
  const predictions: PredictionsStore = {
    ensureIndexes: async () => undefined,
    create: async () => { throw new Error('not used'); },
    findLatestByEventId: async () => null,
    createIdempotently: async () => { throw new Error('not used'); },
    list: async () => ({ items: [], nextCursor: null }),
    findById: async () => null,
  };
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
  const app = createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db,
    imports: {} as ImportsRepository,
    users,
    events,
    predictions,
    alerts,
    sessionStore: new expressSession.MemoryStore(),
    config,
  });
  return { app, alerts, usersByRole };
}

async function loginAs(app: ReturnType<typeof makeHarness>['app'], role: UserRole) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrfHeaders).send({
    email: `${role}@example.test`,
    password,
  }).expect(200);
  return agent;
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

describe('/api/v1/alerts', () => {
  it('applique et transmet les filtres validés avec pagination aux viewers', async () => {
    const { app, alerts } = makeHarness();
    const viewer = await loginAs(app, 'viewer');
    const response = await viewer.get('/api/v1/alerts?status=open&priority=high&page=2&limit=5&search=flow')
      .expect(200);

    expect(response.body.items).toHaveLength(1);
    expect(response.body.page).toBe(2);
    expect(alerts.list).toHaveBeenCalledWith({
      page: 2,
      limit: 5,
      filters: { status: 'open', priority: 'high', search: 'flow' },
    });
  });

  it('rejette les paramètres invalides et exige une session pour la lecture', async () => {
    const { app } = makeHarness();
    await request(app).get('/api/v1/alerts').expect(401);
    const viewer = await loginAs(app, 'viewer');
    await viewer.get('/api/v1/alerts?page=0').expect(400);
    await viewer.get('/api/v1/alerts?from=2026-11-07T00:00:00Z&to=2026-11-06T00:00:00Z').expect(400);
  });

  it('permet la lecture de l’historique aux viewers, mais réserve les changements aux analysts et admins', async () => {
    const { app, alerts } = makeHarness();
    const viewer = await loginAs(app, 'viewer');
    const analyst = await loginAs(app, 'analyst');

    await viewer.get(`/api/v1/alerts/${alertId}/history`).expect(200);
    await viewer.patch(`/api/v1/alerts/${alertId}/status`).set(csrfHeaders).send({ status: 'resolved' }).expect(403);
    await analyst.patch(`/api/v1/alerts/${alertId}/status`).set(csrfHeaders)
      .send({ status: 'investigating', comment: 'Prise en charge' }).expect(200);
    expect(alerts.updateStatus).toHaveBeenCalledWith({
      id: alertId,
      status: 'investigating',
      changedBy: expect.any(ObjectId),
      changedByName: 'analyst',
      comment: 'Prise en charge',
    });
  });

  it('affecte uniquement un analyste actif et garde les permissions côté serveur', async () => {
    const { app, alerts, usersByRole } = makeHarness();
    const analyst = await loginAs(app, 'analyst');
    const analystId = usersByRole.get('analyst')!._id;

    await analyst.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrfHeaders)
      .send({ analystId: analystId.toHexString(), comment: 'Affectation' }).expect(200);
    expect(alerts.assign).toHaveBeenCalledWith({
      id: alertId,
      assignedTo: analystId,
      changedBy: expect.any(ObjectId),
      changedByName: 'analyst',
      comment: 'Affectation',
    });
    await analyst.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrfHeaders)
      .send({ analystId: new ObjectId().toHexString() }).expect(400);
    await analyst.patch(`/api/v1/alerts/${alertId}/status`).set(csrfHeaders)
      .send({ status: 'unknown' }).expect(400);
  });

  it('fournit les statistiques et les analystes sans exposer de viewer', async () => {
    const { app } = makeHarness();
    const viewer = await loginAs(app, 'viewer');
    const stats = await viewer.get('/api/v1/alerts/stats').expect(200);
    expect(stats.body.stats.byStatus.open).toBe(1);
    const assignees = await viewer.get('/api/v1/alerts/assignees').expect(200);
    expect(assignees.body.assignees.map((item: { role: string }) => item.role)).toEqual(['admin', 'analyst']);
  });
});
