import expressSession from 'express-session';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { AppConfig } from '../src/config/env.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { DashboardSummary, DashboardSummaryStore } from '../src/modules/dashboard/dashboard.types.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'dashboard-route-test-password';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const summary: DashboardSummary = {
  totalEvents: 42,
  totalAnalyzedFlows: 8,
  totalPredictions: 9,
  anomalySignals: 2,
  normalPredictions: 7,
  anomalyTrend: [{ date: '2026-11-06', anomalies: 2, normalPredictions: 7 }],
  protocolDistribution: [{ protocol: 'tcp', count: 18 }],
  recentAnalyses: [],
  alerts: { available: true, counts: { open: 0, investigating: 0, resolved: 0 }, recent: [] },
};

let passwordHash: string;

function makeHarness(value: DashboardSummary = summary) {
  const usersByRole = new Map<UserRole, UserDocument>(
    (['admin', 'analyst', 'viewer'] as const).map((role) => [role, {
      _id: new ObjectId(), emailNormalized: `${role}@example.test`, displayName: role,
      passwordHash, role, active: true, createdAt: new Date(), updatedAt: new Date(),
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
  const dashboard: DashboardSummaryStore = { getSummary: async () => value };
  const config: AppConfig = {
    nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test',
    frontendOrigin, sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
    sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough', isProduction: false,
  };
  const app = createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db,
    imports: {} as ImportsRepository,
    users,
    dashboard,
    sessionStore: new expressSession.MemoryStore(),
    config,
  });
  return app;
}

async function loginAs(app: ReturnType<typeof makeHarness>, role: UserRole) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrfHeaders).send({
    email: `${role}@example.test`, password,
  }).expect(200);
  return agent;
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

describe('GET /api/v1/dashboard/summary', () => {
  it.each(['admin', 'analyst', 'viewer'] as const)('permet à %s de consulter les compteurs', async (role) => {
    const agent = await loginAs(makeHarness(), role);
    const response = await agent.get('/api/v1/dashboard/summary').expect(200);
    expect(response.body.summary).toEqual(summary);
  });

  it('exige une session et retourne des zéros si aucune donnée n’existe', async () => {
    const app = makeHarness({
      totalEvents: 0,
      totalAnalyzedFlows: 0,
      totalPredictions: 0,
      anomalySignals: 0,
      normalPredictions: 0,
      anomalyTrend: [],
      protocolDistribution: [],
      recentAnalyses: [],
      alerts: { available: true, counts: { open: 0, investigating: 0, resolved: 0 }, recent: [] },
    });
    await request(app).get('/api/v1/dashboard/summary').expect(401);
    const agent = await loginAs(app, 'viewer');
    const response = await agent.get('/api/v1/dashboard/summary').expect(200);
    expect(response.body.summary.totalPredictions).toBe(0);
    expect(response.body.summary.alerts).toEqual({ available: true, counts: { open: 0, investigating: 0, resolved: 0 }, recent: [] });
  });
});
