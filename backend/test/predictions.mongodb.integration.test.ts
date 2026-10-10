import express from 'express';
import session from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserRepository, type UserDocument, type UserRole } from '../src/db/users.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import { createAnalysisRouter } from '../src/modules/analysis/analysis.routes.js';
import type { AnalysisPredictionClient } from '../src/modules/analysis/ml-api.client.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import { createPredictionsRouter } from '../src/modules/predictions/predictions.routes.js';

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
  let app: express.Express;
  let usersByRole: Map<UserRole, UserDocument>;
  let predictions: PredictionsRepository;
  const databaseName = `ai_soc_predictions_validation_${process.pid}_${Date.now()}`;

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    db = client.db(databaseName);
    const users = (['admin', 'analyst', 'viewer'] as const).map(makeUser);
    usersByRole = new Map(users.map((user) => [user.role, user]));
    await db.collection<UserDocument>('users').insertMany(users);
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne(makeFlowEvent());

    predictions = new PredictionsRepository(db);
    await predictions.ensureIndexes();
    const events = new EventsRepository(db);
    const userRepository = new UserRepository(db);
    let call = 0;
    const analysisClient: AnalysisPredictionClient = {
      predict: async () => {
        call += 1;
        return {
          contract: 'ai-soc-flow-v1',
          model: 'isolation-forest-v1',
          prediction: { anomaly: call === 2, score: call / 10, threshold: 0.15 },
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
    app.use('/api/v1/analysis', createAnalysisRouter(userRepository, events, predictions, analysisClient));
    app.use('/api/v1/predictions', createPredictionsRouter(predictions, userRepository));
  }, 60_000);

  afterAll(async () => {
    if (client) {
      await db?.dropDatabase();
      await client.close();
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
    const second = await analyze('analyst').expect(201);
    const third = await analyze('analyst').expect(201);
    expect(first.body.prediction.triggeredBy).toBe(usersByRole.get('admin')?._id.toHexString());
    expect(second.body.prediction.result.anomaly).toBe(true);

    const pageOne = await request(app)
      .get('/api/v1/predictions')
      .query({ limit: 2, eventId: sourceEventId.toHexString() })
      .set('X-Test-Role', 'viewer')
      .expect(200);
    expect(pageOne.body.items).toHaveLength(2);
    expect(pageOne.body.nextCursor).toEqual(expect.any(String));
    const pageTwo = await request(app)
      .get('/api/v1/predictions')
      .query({ limit: 2, before: pageOne.body.nextCursor })
      .set('X-Test-Role', 'viewer')
      .expect(200);
    expect(pageTwo.body.items).toHaveLength(1);
    expect(pageTwo.body.nextCursor).toBeNull();

    const anomalyPage = await request(app)
      .get('/api/v1/predictions')
      .query({ anomaly: 'true' })
      .set('X-Test-Role', 'viewer')
      .expect(200);
    expect(anomalyPage.body.items.map((item: { id: string }) => item.id)).toContain(second.body.prediction.id);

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
  }, 30_000);
});
