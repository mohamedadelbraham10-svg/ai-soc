import express from 'express';
import session from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserRepository, type UserDocument, type UserRole } from '../src/db/users.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import { createAnalysisRouter } from '../src/modules/analysis/analysis.routes.js';
import type { AnalysisPredictionClient } from '../src/modules/analysis/ml-api.client.js';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import { createPredictionsRouter } from '../src/modules/predictions/predictions.routes.js';
import {
  createTemporaryMongoDatabase,
  type TemporaryMongoDatabase,
} from './helpers/mongodb-test-database.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const sourceEventId = new ObjectId('66f2a4b8c123456789012345');

function makeUser(role: UserRole): UserDocument {
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}@example.test`,
    displayName: role,
    passwordHash: 'not-used-in-predictions-mongodb-integration-tests',
    role,
    active: true,
    createdAt: new Date('2026-09-25T10:00:00.000Z'),
    updatedAt: new Date('2026-09-25T10:00:00.000Z'),
  };
}

function makeFlowEvent(): NormalizedNetworkEvent {
  return {
    _id: sourceEventId,
    importId: new ObjectId('66f2a4b8c123456789012346'),
    recordNumber: 3,
    profile: 'network-flow-v1',
    kind: 'network_flow',
    observedAt: new Date('2026-09-25T10:00:00.000Z'),
    ingestedAt: new Date('2026-09-25T10:01:00.000Z'),
    source: { ip: '192.0.2.10', port: 443 },
    destination: { ip: '198.51.100.20', port: 52_341 },
    protocol: 'tcp',
    flow: { bytes: 12_500, packets: 80, durationMs: 1_500 },
  };
}

testSuite('intégration MongoDB réelle des prédictions', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let app: express.Express;
  let usersByRole: Map<UserRole, UserDocument>;
  let predictions: PredictionsRepository;
  let analysisReservations: AnalysisReservationsRepository;
  let alerts: AlertsRepository;
  let predictionCalls = 0;
  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createTemporaryMongoDatabase(client, 'predictions');
    db = temporaryDatabase.db;
    const users = (['admin', 'analyst', 'viewer'] as const).map(makeUser);
    usersByRole = new Map(users.map((user) => [user.role, user]));
    await db.collection<UserDocument>('users').insertMany(users);
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne(makeFlowEvent());

    predictions = new PredictionsRepository(db);
    await predictions.ensureIndexes();
    analysisReservations = new AnalysisReservationsRepository(db);
    await analysisReservations.ensureIndexes();
    alerts = new AlertsRepository(db);
    await alerts.ensureIndexes();
    const events = new EventsRepository(db);
    const userRepository = new UserRepository(db);
    const analysisClient: AnalysisPredictionClient = {
      predict: async () => {
        predictionCalls += 1;
        return {
          contract: 'ai-soc-flow-v1',
          model: 'isolation-forest-v1',
          ...testModelIdentity,
          prediction: { anomaly: true, score: 0.7, threshold: 0.15 },
        };
      },
    };

    app = express();
    app.use(express.json());
    app.use(session({
      name: 'ai-soc.sid',
      secret: 'test-only-session-secret-for-predictions-mongodb-integration',
      resave: false,
      saveUninitialized: false,
      store: new session.MemoryStore(),
    }));
    app.use((req, _res, next) => {
      const role = req.get('x-test-role') as UserRole | undefined;
      const user = role ? usersByRole.get(role) : undefined;
      if (user) req.session.userId = user._id.toHexString();
      next();
    });
    app.use(requireSameOrigin(frontendOrigin));
    app.use('/api/v1/analysis', createAnalysisRouter(
      userRepository,
      events,
      predictions,
      analysisReservations,
      analysisClient,
      alerts,
    ));
    app.use('/api/v1/predictions', createPredictionsRouter(predictions, userRepository));
  }, 60_000);

  afterAll(async () => {
    if (client) {
      try {
        await temporaryDatabase?.cleanup();
      } finally {
        await client.close();
      }
    }
  });

  it('persiste, filtre, lit et pagine sans modifier network_events', async () => {
    const originalEvent = await db.collection<NormalizedNetworkEvent>('network_events').findOne({ _id: sourceEventId });
    const analysisUrl = '/api/v1/analysis';
    const analyze = (role: UserRole) => request(app)
      .post(analysisUrl)
      .set('X-Test-Role', role)
      .set('Origin', frontendOrigin)
      .set('X-CSRF-Guard', '1')
      .send({ eventId: sourceEventId.toHexString() });

    const first = await analyze('admin').expect(201);
    const second = await analyze('analyst').expect(200);
    const third = await analyze('analyst').expect(200);
    expect(first.body.prediction.triggeredBy).toBe(usersByRole.get('admin')?._id.toHexString());
    expect(second.body.prediction.id).toBe(first.body.prediction.id);
    expect(third.body.prediction.id).toBe(first.body.prediction.id);
    expect(second.body.alert.id).toBe(first.body.alert.id);
    expect(await db.collection('predictions').countDocuments({ eventId: sourceEventId })).toBe(1);
    expect(await db.collection('alerts').countDocuments({ predictionId: new ObjectId(first.body.prediction.id) })).toBe(1);

    const pageOne = await request(app)
      .get('/api/v1/predictions')
      .query({ limit: 2, eventId: sourceEventId.toHexString() })
      .set('X-Test-Role', 'viewer')
      .expect(200);
    expect(pageOne.body.items).toHaveLength(1);
    expect(pageOne.body.nextCursor).toBeNull();
    const anomalyPage = await request(app)
      .get('/api/v1/predictions')
      .query({ anomaly: 'true' })
      .set('X-Test-Role', 'viewer')
      .expect(200);
    expect(anomalyPage.body.items.map((item: { id: string }) => item.id)).toContain(first.body.prediction.id);

    const detail = await request(app)
      .get(`/api/v1/predictions/${first.body.prediction.id}`)
      .set('X-Test-Role', 'viewer')
      .expect(200);
    expect(detail.body.prediction).toMatchObject({ eventId: sourceEventId.toHexString(), modelVersion: 'v1' });

    const updatedEvent = await db.collection<NormalizedNetworkEvent>('network_events').findOne({ _id: sourceEventId });
    expect(updatedEvent).toEqual(originalEvent);

    const indexes = await db.collection('predictions').listIndexes().toArray();
    const indexKeys = indexes.map((index) => index.key);
    expect(indexKeys).toEqual(expect.arrayContaining([
      { eventId: 1, createdAt: -1 },
      { createdAt: -1 },
      { importId: 1, createdAt: -1 },
    ]));
    expect(indexes.some((index) => (
      JSON.stringify(index.key) === JSON.stringify({ idempotencyEventId: 1 })
      && index.unique === true
    ))).toBe(true);
    expect(predictionCalls).toBe(1);
  }, 30_000);

  it('supprime logiquement une prédiction sans supprimer son événement ni son alerte', async () => {
    const eventId = new ObjectId();
    const importId = new ObjectId();
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne({
      _id: eventId,
      importId,
      recordNumber: 1,
      profile: 'network-flow-v1',
      kind: 'network_flow',
      observedAt: new Date('2026-12-01T12:00:00Z'),
      ingestedAt: new Date('2026-12-01T12:00:01Z'),
      source: { ip: '192.0.2.10', port: 51514 },
      destination: { ip: '198.51.100.20', port: 443 },
      protocol: 'tcp',
      flow: { bytes: 1400, packets: 12, durationMs: 82.5 },
    });
    const prediction = await predictions.create({
      eventId,
      importId,
      model: 'isolation-forest-v1',
      modelVersion: 'v1',
      preprocessingVersion: 'ai-soc-flow-v1',
      result: { anomaly: true, score: 0.7, threshold: 0.5 },
      createdAt: new Date('2026-12-01T12:00:02Z'),
      triggeredBy: usersByRole.get('admin')!._id,
    });
    await db.collection('alerts').insertOne({
      _id: new ObjectId(),
      predictionId: new ObjectId(prediction.id),
      eventId,
      title: 'Signal d’anomalie réseau',
      description: 'Synthetic audit fixture',
      score: 0.7,
      threshold: 0.5,
      priority: 'high',
      status: 'open',
      createdAt: new Date('2026-12-01T12:00:03Z'),
      updatedAt: new Date('2026-12-01T12:00:03Z'),
      history: [],
    });

    await request(app)
      .delete(`/api/v1/predictions/${prediction.id}`)
      .set('X-Test-Role', 'analyst')
      .set('Origin', frontendOrigin)
      .set('X-CSRF-Guard', '1')
      .expect(403);
    await request(app)
      .delete(`/api/v1/predictions/${prediction.id}`)
      .set('X-Test-Role', 'viewer')
      .set('Origin', frontendOrigin)
      .set('X-CSRF-Guard', '1')
      .expect(403);

    const deleted = await request(app)
      .delete(`/api/v1/predictions/${prediction.id}`)
      .set('X-Test-Role', 'admin')
      .set('Origin', frontendOrigin)
      .set('X-CSRF-Guard', '1')
      .expect(200);
    expect(deleted.body.deleted).toBe(true);

    const stored = await db.collection('predictions').findOne({ _id: new ObjectId(prediction.id) });
    expect(stored?.deletedAt).toBeInstanceOf(Date);
    expect(stored?.deletedBy).toEqual(usersByRole.get('admin')?._id);
    expect(stored?.idempotencyEventId).toBeUndefined();

    await request(app)
      .get(`/api/v1/predictions/${prediction.id}`)
      .set('X-Test-Role', 'admin')
      .expect(404);
    const list = await request(app)
      .get('/api/v1/predictions')
      .set('X-Test-Role', 'admin')
      .expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).not.toContain(prediction.id);

    expect(await db.collection('network_events').countDocuments({ _id: eventId })).toBe(1);
    expect(await db.collection('alerts').countDocuments({ predictionId: new ObjectId(prediction.id) })).toBe(1);
  }, 30_000);
});
