import expressSession from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository, type UserDocument } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const runE2E = process.env.AI_SOC_E2E === '1' && Boolean(mongoUri);
const testSuite = runE2E ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const password = 'ai-soc-real-e2e-password';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

function makeEvent(): NormalizedNetworkEvent {
  const now = new Date('2026-10-01T12:00:00.000Z');
  return {
    _id: new ObjectId('66f2a4b8c123456789012345'),
    importId: new ObjectId('66f2a4b8c123456789012346'),
    recordNumber: 1,
    profile: 'network-flow-v1',
    kind: 'network_flow',
    observedAt: now,
    ingestedAt: now,
    source: { ip: '192.0.2.10', port: 52_341 },
    destination: { ip: '198.51.100.20', port: 443 },
    protocol: 'tcp',
    flow: { bytes: 1_400, packets: 12, durationMs: 82.5 },
  };
}

testSuite('E2E réel React/API/FastAPI/MongoDB', () => {
  let client: MongoClient;
  let db: Db;
  let app: ReturnType<typeof createApp>;
  let admin: UserDocument;
  let viewer: UserDocument;
  let originalEvent: NormalizedNetworkEvent;
  const databaseName = `ai_soc_analysis_e2e_${process.pid}_${Date.now()}`;

  beforeAll(async () => {
    const health = await fetch('http://127.0.0.1:8000/health');
    if (!health.ok) throw new Error('FastAPI ne répond pas sur http://127.0.0.1:8000/health.');
    const healthBody = await health.json() as { model?: string; preprocessing?: string };
    expect(healthBody).toMatchObject({ model: 'isolation-forest-v1', preprocessing: 'ai-soc-flow-v1' });

    client = new MongoClient(mongoUri!);
    await client.connect();
    db = client.db(databaseName);
    const hash = await hashPassword(password);
    const users = new UserRepository(db);
    await users.ensureIndexes();
    admin = await users.create({ email: 'admin@example.test', displayName: 'Admin E2E', passwordHash: hash, role: 'admin' });
    viewer = await users.create({ email: 'viewer@example.test', displayName: 'Viewer E2E', passwordHash: hash, role: 'viewer' });
    originalEvent = makeEvent();
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne(originalEvent);

    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: databaseName, frontendOrigin,
      sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
      sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough', isProduction: false,
    };
    const predictions = new PredictionsRepository(db);
    await predictions.ensureIndexes();
    const analysisReservations = new AnalysisReservationsRepository(db);
    await analysisReservations.ensureIndexes();
    const alerts = new AlertsRepository(db);
    await alerts.ensureIndexes();
    app = createApp({
      db,
      mongoClient: client,
      users,
      imports: new ImportsRepository(db),
      events: new EventsRepository(db),
      predictions,
      analysisReservations,
      alerts,
      sessionStore: new expressSession.MemoryStore(),
      config,
    });
  }, 60_000);

  afterAll(async () => {
    if (client) {
      await db?.dropDatabase();
      await client.close();
    }
  });

  it('exécute le modèle réel, persiste puis relit la prédiction sans modifier l’événement', async () => {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrfHeaders).send({ email: admin.emailNormalized, password }).expect(200);

    const created = await agent.post('/api/v1/analysis').set(csrfHeaders)
      .send({ eventId: originalEvent._id.toHexString() }).expect(201);
    const retried = await agent.post('/api/v1/analysis').set(csrfHeaders)
      .send({ eventId: originalEvent._id.toHexString() }).expect(200);
    expect(retried.body.prediction.id).toBe(created.body.prediction.id);
    const prediction = created.body.prediction as {
      id: string;
      eventId: string;
      model: string;
      modelVersion: string;
      preprocessingVersion: string;
      result: { anomaly: boolean; score: number; threshold: number };
      createdAt: string;
    };
    expect(prediction).toMatchObject({
      eventId: originalEvent._id.toHexString(),
      model: 'isolation-forest-v1',
      modelVersion: 'v1',
      preprocessingVersion: 'ai-soc-flow-v1',
    });
    expect(prediction.result).toEqual({
      anomaly: expect.any(Boolean), score: expect.any(Number), threshold: expect.any(Number),
    });
    expect(Number.isFinite(prediction.result.score)).toBe(true);
    expect(Number.isFinite(prediction.result.threshold)).toBe(true);
    expect(prediction.createdAt).toEqual(expect.any(String));

    const list = await agent.get('/api/v1/predictions')
      .query({ eventId: originalEvent._id.toHexString() }).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].id).toBe(prediction.id);

    const detail = await agent.get(`/api/v1/predictions/${prediction.id}`).expect(200);
    expect(detail.body.prediction).toMatchObject(prediction);

    const summary = await agent.get('/api/v1/dashboard/summary').expect(200);
    expect(summary.body.summary).toMatchObject({ totalEvents: 1, totalPredictions: 1 });
    expect(summary.body.summary.anomalySignals + summary.body.summary.normalPredictions).toBe(1);

    const persistedEvent = await db.collection<NormalizedNetworkEvent>('network_events')
      .findOne({ _id: originalEvent._id });
    expect(persistedEvent).toEqual(originalEvent);
  }, 30_000);

  it('respecte le RBAC, les 401 et le 404 d’événement inexistant', async () => {
    const anonymous = await request(app).post('/api/v1/analysis').set(csrfHeaders)
      .send({ eventId: originalEvent._id.toHexString() }).expect(401);
    expect(anonymous.body.error.code).toBe('UNAUTHENTICATED');

    const viewerAgent = request.agent(app);
    await viewerAgent.post('/api/v1/auth/login').set(csrfHeaders)
      .send({ email: viewer.emailNormalized, password }).expect(200);
    await viewerAgent.post('/api/v1/analysis').set(csrfHeaders)
      .send({ eventId: originalEvent._id.toHexString() }).expect(403);

    const adminAgent = request.agent(app);
    await adminAgent.post('/api/v1/auth/login').set(csrfHeaders)
      .send({ email: admin.emailNormalized, password }).expect(200);
    const missing = await adminAgent.post('/api/v1/analysis').set(csrfHeaders)
      .send({ eventId: new ObjectId().toHexString() }).expect(404);
    expect(missing.body.error.code).toBe('EVENT_NOT_FOUND');
    expect(await db.collection('predictions').countDocuments()).toBe(1);
  });
});
