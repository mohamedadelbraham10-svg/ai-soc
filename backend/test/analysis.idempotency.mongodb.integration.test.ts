import express from 'express';
import session from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserRepository, type UserRole } from '../src/db/users.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import type { AnalysisPredictionClient } from '../src/modules/analysis/ml-api.client.js';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';
import { createAnalysisRouter } from '../src/modules/analysis/analysis.routes.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';
import { MlApiUnavailableError } from '../src/modules/analysis/ml-api.client.js';
import type { PublishedAnalysisResult } from '../src/modules/analysis/analysis-reservations.types.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import {
  createTemporaryMongoDatabase,
  type TemporaryMongoDatabase,
} from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

function makeEvent(id: ObjectId, bytes = 1400): NormalizedNetworkEvent {
  const now = new Date('2026-11-16T12:00:00.000Z');
  return {
    _id: id,
    importId: new ObjectId('66f2a4b8c123456789012346'),
    recordNumber: 1,
    profile: 'network-flow-v1',
    kind: 'network_flow',
    observedAt: now,
    ingestedAt: now,
    source: { ip: '192.0.2.10', port: 52_341 },
    destination: { ip: '198.51.100.20', port: 443 },
    protocol: 'tcp',
    flow: { bytes, packets: 12, durationMs: 82.5 },
  };
}

testSuite('idempotence de l’analyse avec MongoDB réel', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let app: express.Express;
  let predictions: PredictionsRepository;
  let analysisReservations: AnalysisReservationsRepository;
  let alerts: FailOnceAlertsRepository;
  let predictionCalls = 0;
  let inferenceFailures = 0;
  let predictionGate: Promise<void> | null = null;
  let staleWorkerGate: Promise<void> | null = null;
  let staleWorkerCalls = 0;
  const failureEventId = new ObjectId();
  const concurrentEventId = new ObjectId();
  const secondConcurrentEventId = new ObjectId();
  const distinctConcurrentEventId = new ObjectId();
  const duplicateFeatureEventId = new ObjectId();
  const normalEventId = new ObjectId();
  const inferenceFailureEventId = new ObjectId();
  const expiredReservationEventId = new ObjectId();
  const staleWorkerEventId = new ObjectId();
  const publishedBeforeCrashEventId = new ObjectId();
  const expiredOwnerOperationsEventId = new ObjectId();

  class FailOnceAlertsRepository extends AlertsRepository {
    private failed = false;

    override async createFromPrediction(
      input: Parameters<AlertsRepository['createFromPrediction']>[0],
    ) {
      if (input.eventId.equals(failureEventId) && !this.failed) {
        this.failed = true;
        throw new Error('Simulated transient alert-write failure');
      }
      return super.createFromPrediction(input);
    }
  }

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createTemporaryMongoDatabase(client, 'analysis_idempotency');
    db = temporaryDatabase.db;

    const users = new UserRepository(db);
    await users.ensureIndexes();
    for (const role of ['admin', 'analyst', 'viewer'] as const) {
      await users.create({
        email: `${role}@example.test`,
        displayName: `${role} integration`,
        passwordHash: 'not-used-in-analysis-idempotency-integration',
        role,
      });
    }

    await db.collection<NormalizedNetworkEvent>('network_events').insertMany([
      makeEvent(failureEventId),
      makeEvent(concurrentEventId),
      makeEvent(secondConcurrentEventId),
      makeEvent(distinctConcurrentEventId),
      makeEvent(duplicateFeatureEventId),
      makeEvent(normalEventId, 2000),
      makeEvent(inferenceFailureEventId, 3000),
      makeEvent(expiredReservationEventId, 4000),
      makeEvent(staleWorkerEventId, 5000),
      makeEvent(publishedBeforeCrashEventId, 6000),
      makeEvent(expiredOwnerOperationsEventId, 7000),
    ]);

    predictions = new PredictionsRepository(db);
    await predictions.ensureIndexes();
    analysisReservations = new AnalysisReservationsRepository(db);
    await analysisReservations.ensureIndexes();
    alerts = new FailOnceAlertsRepository(db);
    await alerts.ensureIndexes();

    const analysisClient: AnalysisPredictionClient = {
      predict: async (input) => {
        predictionCalls += 1;
        if (predictionGate) await predictionGate;
        if (input.features.bytes === 5000) {
          staleWorkerCalls += 1;
          const call = staleWorkerCalls;
          if (call === 1 && staleWorkerGate) await staleWorkerGate;
          return {
            contract: 'ai-soc-flow-v1',
            model: 'isolation-forest-v1',
            ...testModelIdentity,
            prediction: {
              anomaly: call === 2,
              score: call === 2 ? 0.9 : 0.2,
              threshold: 0.5,
            },
          };
        }
        if (input.features.bytes === 3000 && inferenceFailures === 0) {
          inferenceFailures += 1;
          throw new MlApiUnavailableError();
        }
        const anomaly = input.features.bytes !== 2000;
        return {
          contract: 'ai-soc-flow-v1',
          model: 'isolation-forest-v1',
          ...testModelIdentity,
          prediction: { anomaly, score: anomaly ? 0.8 : 0.1, threshold: 0.5 },
        };
      },
    };
    const events = new EventsRepository(db);
    app = express();
    app.use(express.json());
    app.use(session({
      name: 'ai-soc.sid',
      secret: 'test-only-session-secret-for-analysis-idempotency-integration',
      resave: false,
      saveUninitialized: false,
      store: new session.MemoryStore(),
    }));
    app.use((req, _res, next) => {
      const role = req.get('x-test-role') as UserRole | undefined;
      if (role === 'admin' || role === 'analyst' || role === 'viewer') {
        users.findByEmail(`${role}@example.test`).then((user) => {
          if (user) req.session.userId = user._id.toHexString();
          next();
        }, next);
        return;
      }
      next();
    });
    app.use(requireSameOrigin(frontendOrigin));
    app.use('/api/v1/analysis', createAnalysisRouter(
      users,
      events,
      predictions,
      analysisReservations,
      analysisClient,
      alerts,
    ));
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

  function analyze(role: UserRole, eventId: ObjectId) {
    return request(app)
      .post('/api/v1/analysis')
      .set(csrfHeaders)
      .set('X-Test-Role', role)
      .send({ eventId: eventId.toHexString() });
  }

  it('crée réellement les index uniques d’idempotence', async () => {
    const predictionIndexes = await db.collection('predictions').listIndexes().toArray();
    const alertIndexes = await db.collection('alerts').listIndexes().toArray();
    const reservationIndexes = await db.collection('analysis_reservations').listIndexes().toArray();
    expect(predictionIndexes.some((index) => (
      JSON.stringify(index.key) === JSON.stringify({ idempotencyEventId: 1 })
      && index.unique === true
    ))).toBe(true);
    expect(alertIndexes.some((index) => (
      JSON.stringify(index.key) === JSON.stringify({ predictionId: 1 })
      && index.unique === true
    ))).toBe(true);
    expect(reservationIndexes.some((index) => (
      JSON.stringify(index.key) === JSON.stringify({ eventId: 1 })
      && index.unique === true
    ))).toBe(true);
  });

  it('reprend une inférence après un échec et conserve une seule prédiction', async () => {
    const callsBefore = predictionCalls;
    await analyze('analyst', inferenceFailureEventId).expect(503);
    expect(await db.collection('predictions').countDocuments({ eventId: inferenceFailureEventId })).toBe(0);

    await analyze('analyst', inferenceFailureEventId).expect(201);

    expect(predictionCalls).toBe(callsBefore + 2);
    expect(await db.collection('predictions').countDocuments({ eventId: inferenceFailureEventId })).toBe(1);
  });

  it('récupère la prédiction persistée et crée son alerte à la relance après un échec', async () => {
    const first = await analyze('analyst', failureEventId).expect(500);
    expect(first.body.error.code).toBe('ALERT_CREATION_FAILED');
    const storedBeforeRetry = await db.collection('predictions').findOne({ eventId: failureEventId });
    expect(storedBeforeRetry).not.toBeNull();
    expect(await db.collection('alerts').countDocuments({ eventId: failureEventId })).toBe(0);
    const callsBeforeRetry = predictionCalls;

    const retry = await analyze('analyst', failureEventId).expect(200);

    expect(retry.body.prediction.id).toBe(storedBeforeRetry!._id.toHexString());
    expect(retry.body.alert.predictionId).toBe(retry.body.prediction.id);
    expect(predictionCalls).toBe(callsBeforeRetry);
    expect(await db.collection('predictions').countDocuments({ eventId: failureEventId })).toBe(1);
    expect(await db.collection('alerts').countDocuments({ eventId: failureEventId })).toBe(1);
  });

  it('ne lance qu’une inférence pour des appels réellement concurrents au même eventId', async () => {
    let release!: () => void;
    predictionGate = new Promise<void>((resolve) => { release = resolve; });
    const callsBefore = predictionCalls;
    const firstPromise = analyze('analyst', concurrentEventId).then((response) => response);
    const secondPromise = analyze('admin', concurrentEventId).then((response) => response);
    for (let attempt = 0; attempt < 200 && predictionCalls < callsBefore + 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const callsWhileBlocked = predictionCalls;
    release();
    predictionGate = null;

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(callsWhileBlocked).toBe(callsBefore + 1);
    expect(predictionCalls).toBe(callsBefore + 1);
    expect([201, 200, 409]).toContain(first.status);
    expect([201, 200, 409]).toContain(second.status);
    if (first.status !== 409 && second.status !== 409) {
      expect(first.body.prediction.id).toBe(second.body.prediction.id);
      expect(first.body.alert.id).toBe(second.body.alert.id);
    }
    expect(await db.collection('predictions').countDocuments({ eventId: concurrentEventId })).toBe(1);
    expect(await db.collection('alerts').countDocuments({ eventId: concurrentEventId })).toBe(1);
  });

  it('autorise deux inférences concurrentes pour deux eventId différents', async () => {
    let release!: () => void;
    predictionGate = new Promise<void>((resolve) => { release = resolve; });
    const callsBefore = predictionCalls;
    const firstPromise = analyze('analyst', secondConcurrentEventId).then((response) => response);
    const secondPromise = analyze('admin', distinctConcurrentEventId).then((response) => response);
    for (let attempt = 0; attempt < 200 && predictionCalls < callsBefore + 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const callsWhileBlocked = predictionCalls;
    release();
    predictionGate = null;
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(callsWhileBlocked).toBe(callsBefore + 2);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.prediction.id).not.toBe(second.body.prediction.id);
    expect(await db.collection('predictions').countDocuments({
      eventId: { $in: [secondConcurrentEventId, distinctConcurrentEventId] },
    })).toBe(2);
  });

  it('récupère une réservation dont le bail a expiré', async () => {
    const claim = await analysisReservations.acquire(expiredReservationEventId);
    expect(claim.acquired).toBe(true);
    if (!claim.acquired) throw new Error('La réservation initiale aurait dû être acquise.');
    await db.collection('analysis_reservations').updateOne(
      { eventId: expiredReservationEventId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 1_000) } },
    );
    const callsBefore = predictionCalls;

    await analyze('analyst', expiredReservationEventId).expect(201);

    expect(predictionCalls).toBe(callsBefore + 1);
    expect(await db.collection('predictions').countDocuments({ eventId: expiredReservationEventId })).toBe(1);
    expect(await db.collection('analysis_reservations').findOne({ eventId: expiredReservationEventId }))
      .toMatchObject({ status: 'completed' });
  });

  it('refuse renew, fail et complete pour un propriétaire dont le bail a expiré', async () => {
    const ownerA = await analysisReservations.acquire(expiredOwnerOperationsEventId);
    expect(ownerA.acquired).toBe(true);
    if (!ownerA.acquired) throw new Error('Le propriétaire initial aurait dû obtenir le bail.');
    await db.collection('analysis_reservations').updateOne(
      { eventId: expiredOwnerOperationsEventId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 1_000) } },
    );

    expect(await analysisReservations.renew(
      expiredOwnerOperationsEventId,
      ownerA.leaseToken,
      ownerA.generation,
    )).toBe(false);
    expect(await analysisReservations.fail(
      expiredOwnerOperationsEventId,
      ownerA.leaseToken,
      ownerA.generation,
    )).toBe(false);
    expect(await analysisReservations.complete(
      expiredOwnerOperationsEventId,
      ownerA.leaseToken,
      ownerA.generation,
    )).toBe(false);

    const ownerB = await analysisReservations.acquire(expiredOwnerOperationsEventId);
    expect(ownerB.acquired).toBe(true);
    if (!ownerB.acquired) throw new Error('Le nouveau propriétaire aurait dû récupérer le bail.');
    expect(ownerB.generation).toBeGreaterThan(ownerA.generation);
    const publishedByB = await analysisReservations.publish(
      expiredOwnerOperationsEventId,
      ownerB.leaseToken,
      ownerB.generation,
      {
        eventId: expiredOwnerOperationsEventId,
        importId: new ObjectId('66f2a4b8c123456789012346'),
        model: 'isolation-forest-v1',
        modelVersion: 'v1',
        preprocessingVersion: 'ai-soc-flow-v1',
        result: { anomaly: false, score: 0.2, threshold: 0.5 },
        createdAt: new Date(),
        triggeredBy: new ObjectId(),
      },
    );
    expect(publishedByB).not.toBeNull();
    const publishedByA = await analysisReservations.publish(
      expiredOwnerOperationsEventId,
      ownerA.leaseToken,
      ownerA.generation,
      {
        eventId: expiredOwnerOperationsEventId,
        importId: new ObjectId('66f2a4b8c123456789012346'),
        model: 'isolation-forest-v1',
        modelVersion: 'v1',
        preprocessingVersion: 'ai-soc-flow-v1',
        result: { anomaly: true, score: 0.9, threshold: 0.5 },
        createdAt: new Date(),
        triggeredBy: new ObjectId(),
      },
    );
    expect(publishedByA).toBeNull();
    const state = await analysisReservations.find(expiredOwnerOperationsEventId);
    expect(state?.publishedResult?.result).toEqual({ anomaly: false, score: 0.2, threshold: 0.5 });
  });

  it('matérialise le résultat publié après un crash sans relancer le ML', async () => {
    const owner = await analysisReservations.acquire(publishedBeforeCrashEventId);
    expect(owner.acquired).toBe(true);
    if (!owner.acquired) throw new Error('La réservation initiale aurait dû être acquise.');
    const analyst = await db.collection<{ _id: ObjectId }>('users').findOne({ role: 'analyst' });
    if (!analyst) throw new Error('Le compte analyste de test est introuvable.');
    const published: PublishedAnalysisResult = {
      eventId: publishedBeforeCrashEventId,
      importId: new ObjectId('66f2a4b8c123456789012346'),
      model: 'isolation-forest-v1',
      modelVersion: 'v1',
      preprocessingVersion: 'ai-soc-flow-v1',
      result: { anomaly: true, score: 0.73, threshold: 0.5 },
      createdAt: new Date(),
      triggeredBy: analyst._id,
    };
    expect(await analysisReservations.publish(
      publishedBeforeCrashEventId,
      owner.leaseToken,
      owner.generation,
      published,
    )).toEqual(published);
    await db.collection('analysis_reservations').updateOne(
      { eventId: publishedBeforeCrashEventId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 1_000) } },
    );
    const callsBeforeRetry = predictionCalls;

    const response = await analyze('analyst', publishedBeforeCrashEventId).expect(201);

    expect(predictionCalls).toBe(callsBeforeRetry);
    expect(response.body.prediction.result).toEqual(published.result);
    expect(response.body.prediction.eventId).toBe(publishedBeforeCrashEventId.toHexString());
    expect(await db.collection('predictions').countDocuments({ eventId: publishedBeforeCrashEventId })).toBe(1);
    expect(await db.collection('analysis_reservations').findOne({ eventId: publishedBeforeCrashEventId }))
      .toMatchObject({ status: 'completed', generation: owner.generation + 1, publishedResult: published });
  });

  it('refuse le résultat d’un ancien worker après récupération du bail par un nouveau', async () => {
    let releaseOldWorker!: () => void;
    staleWorkerGate = new Promise<void>((resolve) => { releaseOldWorker = resolve; });
    const callsBefore = staleWorkerCalls;
    const oldWorkerPromise = analyze('analyst', staleWorkerEventId).then((response) => response);
    for (let attempt = 0; attempt < 200 && staleWorkerCalls < callsBefore + 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(staleWorkerCalls).toBe(callsBefore + 1);
    const ownerA = await analysisReservations.find(staleWorkerEventId);
    expect(ownerA?.status).toBe('running');
    await db.collection('analysis_reservations').updateOne(
      { eventId: staleWorkerEventId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 1_000) } },
    );

    const newWorker = await analyze('admin', staleWorkerEventId).expect(201);
    releaseOldWorker();
    staleWorkerGate = null;
    const oldWorker = await oldWorkerPromise;

    expect(oldWorker.status).toBe(409);
    expect(staleWorkerCalls).toBe(callsBefore + 2);
    expect(newWorker.body.prediction.result).toEqual({ anomaly: true, score: 0.9, threshold: 0.5 });
    const stored = await db.collection('predictions').findOne({ eventId: staleWorkerEventId });
    expect(stored?.result).toEqual({ anomaly: true, score: 0.9, threshold: 0.5 });
    const reservation = await analysisReservations.find(staleWorkerEventId);
    expect(reservation?.generation).toBe((ownerA?.generation ?? 0) + 1);
    expect(reservation?.publishedResult?.result).toEqual({ anomaly: true, score: 0.9, threshold: 0.5 });
    expect(await db.collection('alerts').countDocuments({ eventId: staleWorkerEventId })).toBe(1);
  });

  it('ne génère pas d’alerte pour une prédiction normale et réutilise la prédiction', async () => {
    const first = await analyze('analyst', normalEventId).expect(201);
    const second = await analyze('analyst', normalEventId).expect(200);
    expect(first.body.prediction.id).toBe(second.body.prediction.id);
    expect(first.body.prediction.result.anomaly).toBe(false);
    expect(first.body.alert).toBeNull();
    expect(second.body.alert).toBeNull();
    expect(await db.collection('predictions').countDocuments({ eventId: normalEventId })).toBe(1);
    expect(await db.collection('alerts').countDocuments({ eventId: normalEventId })).toBe(0);
  });

  it('ne fusionne pas deux événements différents dont les caractéristiques sont identiques', async () => {
    const first = await analyze('analyst', failureEventId).expect(200);
    const second = await analyze('analyst', duplicateFeatureEventId).expect(201);
    expect(first.body.prediction.id).not.toBe(second.body.prediction.id);
    expect(first.body.alert.id).not.toBe(second.body.alert.id);
    expect(await db.collection('predictions').countDocuments({
      eventId: { $in: [failureEventId, duplicateFeatureEventId] },
    })).toBe(2);
  });
});
