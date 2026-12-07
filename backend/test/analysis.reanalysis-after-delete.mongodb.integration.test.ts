import { randomUUID } from 'node:crypto';
import express from 'express';
import session from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserRepository, type UserDocument, type UserRole } from '../src/db/users.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';
import { createAnalysisRouter } from '../src/modules/analysis/analysis.routes.js';
import type { AnalysisPredictionClient } from '../src/modules/analysis/ml-api.client.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import { createPredictionsRouter } from '../src/modules/predictions/predictions.routes.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';

/**
 * Scénario P1-2 : suppression logique d’une prédiction puis ré-analyse du même événement.
 *
 * Depuis la Mission 21B, la suite crée sa propre base isolée ai_soc_m21b_reanalysis_t_<uuid>
 * (URI locale obligatoire) et la supprime après vérification de sa propriété.
 */
const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';

testSuite('intégration MongoDB : ré-analyse après suppression d’une prédiction', () => {
  const runId = randomUUID();
  const eventId = new ObjectId();
  const importId = new ObjectId();
  let client: MongoClient;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let db: Db;
  let app: express.Express;
  let usersByRole: Map<UserRole, UserDocument>;
  let predictionCalls = 0;

  beforeAll(async () => {
    client = new MongoClient(mongoUri!, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'reanalysis');
    db = temporaryDatabase.db;

    usersByRole = new Map((['admin', 'analyst'] as const).map((role) => [role, {
      _id: new ObjectId(),
      emailNormalized: `${role}-${runId}@mission19.test`,
      displayName: `${role}-mission19`,
      passwordHash: 'not-used-in-this-integration-test',
      role,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies UserDocument]));
    await db.collection<UserDocument>('users').insertMany([...usersByRole.values()]);
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne({
      _id: eventId,
      importId,
      recordNumber: 1,
      profile: 'network-flow-v1',
      kind: 'network_flow',
      observedAt: new Date('2026-12-07T10:00:00.000Z'),
      ingestedAt: new Date('2026-12-07T10:00:01.000Z'),
      source: { ip: '192.0.2.10', port: 443 },
      destination: { ip: '198.51.100.20', port: 52_341 },
      protocol: 'tcp',
      flow: { bytes: 12_500, packets: 80, durationMs: 1_500 },
    });

    const predictions = new PredictionsRepository(db);
    await predictions.ensureIndexes();
    const analysisReservations = new AnalysisReservationsRepository(db);
    await analysisReservations.ensureIndexes();
    const alerts = new AlertsRepository(db);
    await alerts.ensureIndexes();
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
      secret: 'test-only-session-secret-for-mission19-reanalysis',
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
      new EventsRepository(db),
      predictions,
      analysisReservations,
      analysisClient,
      alerts,
    ));
    app.use('/api/v1/predictions', createPredictionsRouter(predictions, userRepository));
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  function post(path: string, role: UserRole) {
    return request(app).post(path).set('X-Test-Role', role).set('Origin', frontendOrigin).set('X-CSRF-Guard', '1');
  }

  it('retourne 409 sans ressusciter la prédiction ni créer une deuxième alerte', async () => {
    // 1-3. Analyse initiale : prédiction et alerte créées.
    const first = await post('/api/v1/analysis', 'analyst').send({ eventId: eventId.toHexString() }).expect(201);
    const predictionId = new ObjectId(first.body.prediction.id as string);
    expect(first.body.alert).toMatchObject({ predictionId: predictionId.toHexString(), status: 'open' });
    expect(predictionCalls).toBe(1);
    expect(await db.collection('predictions').countDocuments({ eventId })).toBe(1);
    expect(await db.collection('alerts').countDocuments({ eventId })).toBe(1);
    const reservationBefore = await db.collection('analysis_reservations').findOne({ eventId });
    expect(reservationBefore?.status).toBe('completed');

    // 4. Suppression logique de la prédiction.
    await request(app)
      .delete(`/api/v1/predictions/${predictionId.toHexString()}`)
      .set('X-Test-Role', 'admin')
      .set('Origin', frontendOrigin)
      .set('X-CSRF-Guard', '1')
      .expect(200);

    // 5-6. Nouvelle tentative d’analyse : HTTP 409 explicite.
    const retry = await post('/api/v1/analysis', 'analyst').send({ eventId: eventId.toHexString() }).expect(409);
    expect(retry.body.error.code).toBe('PREDICTION_DELETED');
    expect(retry.body.error.message).toEqual(expect.any(String));

    // 7. La prédiction supprimée n’est pas ressuscitée.
    const storedPredictions = await db.collection('predictions').find({ eventId }).toArray();
    expect(storedPredictions).toHaveLength(1);
    expect(storedPredictions[0]?._id).toEqual(predictionId);
    expect(storedPredictions[0]?.deletedAt).toBeInstanceOf(Date);
    // Mission 21B : la suppression conserve la réservation d’idempotence de l’événement.
    expect(storedPredictions[0]?.idempotencyEventId).toEqual(eventId);
    expect(await db.collection('predictions').countDocuments({ eventId, deletedAt: { $exists: false } })).toBe(0);

    // 8. Aucune deuxième alerte, aucun appel ML supplémentaire, réservation intacte.
    const storedAlerts = await db.collection('alerts').find({ eventId }).toArray();
    expect(storedAlerts).toHaveLength(1);
    expect(storedAlerts[0]?.predictionId).toEqual(predictionId);
    expect(predictionCalls).toBe(1);
    const reservationAfter = await db.collection('analysis_reservations').findOne({ eventId });
    expect(reservationAfter?.status).toBe('completed');
    expect(reservationAfter?.generation).toBe(reservationBefore?.generation);
  }, 30_000);
});
