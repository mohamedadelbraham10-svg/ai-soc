import { createHash } from 'node:crypto';
import express from 'express';
import session from 'express-session';
import { BSON, MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserRepository, type UserDocument, type UserRole } from '../src/db/users.js';
import {
  ALERTS_EVENT_UNIQUE_INDEX_NAME,
  runM21bMigration,
  type M21bBackupSnapshot,
} from '../src/db/migrations/m21b-idempotency.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';
import { createAnalysisRouter } from '../src/modules/analysis/analysis.routes.js';
import type { AnalysisPredictionClient } from '../src/modules/analysis/ml-api.client.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import type { PredictionDocument } from '../src/modules/predictions/predictions.types.js';
import {
  createIsolatedMongoDatabase,
  type TemporaryMongoDatabase,
} from './helpers/mongodb-test-database.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';

/**
 * Mission 21B : preuves d'atomicité sur un vrai serveur MongoDB.
 * Chaque bloc crée sa propre base ai_soc_m21b_<suite>_t_<uuid> (URI locale obligatoire),
 * puis la supprime après vérification de sa propriété. Aucune base partagée, aucun fallback.
 */
const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;

type Owned = { client: MongoClient; database: TemporaryMongoDatabase; db: Db };

async function openIsolated(suite: string): Promise<Owned> {
  const client = new MongoClient(mongoUri!, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  try {
    const database = await createIsolatedMongoDatabase(client, mongoUri!, suite);
    return { client, database, db: database.db };
  } catch (error) {
    await client.close();
    throw error;
  }
}

async function closeIsolated(owned: Owned | undefined): Promise<void> {
  if (!owned) return;
  try {
    await owned.database.cleanup();
  } finally {
    await owned.client.close();
  }
}

/** Empreinte des documents et index (hors marqueur de propriété) pour prouver l'absence d'écriture. */
async function fingerprint(db: Db): Promise<string> {
  const hash = createHash('sha256');
  const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((collection) => collection.name)
    .filter((name) => name !== '__ai_soc_test_ownership')
    .sort();
  for (const name of collections) {
    hash.update(name);
    for (const document of await db.collection(name).find({}).sort({ _id: 1 }).toArray()) {
      hash.update(BSON.serialize(document));
    }
    hash.update(JSON.stringify((await db.collection(name).indexes()).map((index) => index.name).sort()));
  }
  return hash.digest('hex');
}

function alertInput(eventId: ObjectId, predictionId = new ObjectId(), score = 0.8) {
  return {
    id: predictionId,
    eventId,
    triggeredBy: new ObjectId(),
    triggeredByName: 'm21b',
    anomaly: true,
    score,
    threshold: 0.5,
    createdAt: new Date('2026-12-07T10:00:00.000Z'),
  };
}

function predictionInput(eventId: ObjectId): Omit<PredictionDocument, '_id' | 'idempotencyEventId'> {
  return {
    eventId,
    importId: new ObjectId(),
    model: 'isolation-forest-v1',
    modelVersion: 'v1',
    preprocessingVersion: 'ai-soc-flow-v1',
    result: { anomaly: true, score: 0.7, threshold: 0.15 },
    createdAt: new Date('2026-12-07T10:00:00.000Z'),
    triggeredBy: new ObjectId(),
  };
}

async function installStartupIndexes(db: Db): Promise<void> {
  // Index créés au démarrage par le backend (inchangés par M21B).
  await new PredictionsRepository(db).ensureIndexes();
  await new AlertsRepository(db).ensureIndexes();
  await new AnalysisReservationsRepository(db).ensureIndexes();
}

async function migrate(db: Db): Promise<M21bBackupSnapshot[]> {
  const backups: M21bBackupSnapshot[] = [];
  const report = await runM21bMigration(db, { execute: true, backup: async (snapshot) => { backups.push(snapshot); } });
  expect(report.blockers).toEqual([]);
  expect(report.verification?.ok).toBe(true);
  return backups;
}

testSuite('M21B — unicité atomique des alertes (MongoDB réel)', () => {
  let owned: Owned | undefined;
  let alerts: AlertsRepository;

  beforeAll(async () => {
    owned = await openIsolated('alerts');
    await installStartupIndexes(owned.db);
    await migrate(owned.db);
    alerts = new AlertsRepository(owned.db);
    const indexes = await owned.db.collection('alerts').indexes();
    expect(indexes.find((index) => index.name === ALERTS_EVENT_UNIQUE_INDEX_NAME)).toMatchObject({
      key: { eventId: 1 },
      unique: true,
      partialFilterExpression: { eventId: { $type: 'objectId' } },
    });
  }, 60_000);

  afterAll(async () => closeIsolated(owned));

  it('10 créations simultanées avec 10 predictionId différents produisent exactement 1 alerte, sur 5 répétitions', async () => {
    for (let round = 0; round < 5; round += 1) {
      const eventId = new ObjectId();
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => alerts.createFromPrediction(alertInput(eventId))),
      );
      expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
      const ids = new Set(results.map((result) => (result as PromiseFulfilledResult<{ id: string } | null>).value?.id));
      expect(ids.size).toBe(1);
      expect(await owned!.db.collection('alerts').countDocuments({ eventId })).toBe(1);
    }
  });

  it('deux créations simultanées pour la même prédiction produisent une seule alerte', async () => {
    const eventId = new ObjectId();
    const input = alertInput(eventId);
    const [first, second] = await Promise.all([alerts.createFromPrediction(input), alerts.createFromPrediction(input)]);
    expect(first?.id).toBe(second?.id);
    expect(await owned!.db.collection('alerts').countDocuments({ eventId })).toBe(1);
  });

  it('l’index rejette réellement un doublon eventId (E11000 sur eventId)', async () => {
    const eventId = new ObjectId();
    await alerts.createFromPrediction(alertInput(eventId));
    await expect(owned!.db.collection('alerts').insertOne({ eventId, predictionId: new ObjectId() }))
      .rejects.toMatchObject({ code: 11000, keyPattern: { eventId: 1 } });
    expect(await owned!.db.collection('alerts').countDocuments({ eventId })).toBe(1);
  });

  it('une collision E11000 sur predictionId sans alerte pour l’événement n’est pas masquée', async () => {
    const predictionId = new ObjectId();
    await alerts.createFromPrediction(alertInput(new ObjectId(), predictionId));
    const otherEvent = new ObjectId();
    await expect(alerts.createFromPrediction(alertInput(otherEvent, predictionId)))
      .rejects.toMatchObject({ code: 11000, keyPattern: { predictionId: 1 } });
    expect(await owned!.db.collection('alerts').countDocuments({ eventId: otherEvent })).toBe(0);
  });

  it('relit et conserve l’alerte initiale, même après son évolution dans le workflow', async () => {
    const eventId = new ObjectId();
    const first = await alerts.createFromPrediction(alertInput(eventId, new ObjectId(), 0.6));
    await alerts.updateStatus({
      id: new ObjectId(first!.id),
      status: 'investigating',
      changedBy: new ObjectId(),
      changedByName: 'm21b',
      actorRole: 'analyst',
    });
    const before = await owned!.db.collection('alerts').findOne({ eventId });

    const again = await alerts.createFromPrediction(alertInput(eventId, new ObjectId(), 0.99));

    expect(again).toMatchObject({ id: first!.id, status: 'investigating', score: 0.6, predictionId: first!.predictionId });
    expect(await owned!.db.collection('alerts').findOne({ eventId })).toEqual(before);
  });
});

testSuite('M21B — protection atomique des prédictions supprimées (MongoDB réel)', () => {
  let owned: Owned | undefined;
  let predictions: PredictionsRepository;

  beforeAll(async () => {
    owned = await openIsolated('predictions');
    await installStartupIndexes(owned.db);
    predictions = new PredictionsRepository(owned.db);
  }, 60_000);

  afterAll(async () => closeIsolated(owned));

  it('création, suppression logique conservant idempotencyEventId, puis deleted sans nouveau document', async () => {
    const eventId = new ObjectId();
    const created = await predictions.createIdempotently(predictionInput(eventId));
    expect(created.status).toBe('created');
    const existing = await predictions.createIdempotently(predictionInput(eventId));
    expect(existing).toMatchObject({ status: 'existing' });

    const predictionId = new ObjectId((created as { prediction: { id: string } }).prediction.id);
    expect(await predictions.softDelete(predictionId, new ObjectId())).not.toBeNull();
    const stored = await owned!.db.collection('predictions').findOne({ _id: predictionId });
    expect(stored?.deletedAt).toBeInstanceOf(Date);
    expect(stored?.idempotencyEventId).toEqual(eventId);

    expect(await predictions.createIdempotently(predictionInput(eventId))).toEqual({ status: 'deleted' });
    expect(await owned!.db.collection('predictions').countDocuments({ eventId })).toBe(1);
    expect(await owned!.db.collection('predictions').countDocuments({ eventId, deletedAt: { $exists: false } })).toBe(0);
  });

  it('10 matérialisations simultanées après suppression renvoient toutes deleted, sans résurrection', async () => {
    const eventId = new ObjectId();
    const created = await predictions.createIdempotently(predictionInput(eventId));
    await predictions.softDelete(new ObjectId((created as { prediction: { id: string } }).prediction.id), new ObjectId());

    const outcomes = await Promise.all(
      Array.from({ length: 10 }, () => predictions.createIdempotently(predictionInput(eventId))),
    );

    expect(outcomes.every((outcome) => outcome.status === 'deleted')).toBe(true);
    expect(await owned!.db.collection('predictions').countDocuments({ eventId })).toBe(1);
    expect(await owned!.db.collection('predictions').countDocuments({ idempotencyEventId: eventId })).toBe(1);
  });

  it('protège l’index même si le contrôle préalable non atomique est contourné', async () => {
    const eventId = new ObjectId();
    const created = await predictions.createIdempotently(predictionInput(eventId));
    await predictions.softDelete(new ObjectId((created as { prediction: { id: string } }).prediction.id), new ObjectId());
    // Simule une suppression devenue visible seulement après le contrôle préalable.
    const raced = new PredictionsRepository(owned!.db);
    raced.hasDeletedForEvent = async () => false;

    expect(await raced.createIdempotently(predictionInput(eventId))).toEqual({ status: 'deleted' });
    expect(await owned!.db.collection('predictions').countDocuments({ eventId })).toBe(1);
  });

  it('course suppression / matérialisation : jamais plus d’un document ni de prédiction active après suppression (20 répétitions)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const eventId = new ObjectId();
      let deletedAt: number | undefined;
      const deleter = (async () => {
        for (let attempt = 0; attempt < 200 && deletedAt === undefined; attempt += 1) {
          const holder = await owned!.db.collection('predictions').findOne({ idempotencyEventId: eventId });
          if (holder && await predictions.softDelete(holder._id, new ObjectId())) deletedAt = Date.now();
          else await new Promise((resolve) => setImmediate(resolve));
        }
      })();
      const writers = Array.from({ length: 5 }, () => predictions.createIdempotently(predictionInput(eventId)));
      const outcomes = await Promise.all(writers);
      await deleter;

      expect(deletedAt).toBeDefined();
      for (const outcome of outcomes) expect(['created', 'existing', 'deleted']).toContain(outcome.status);
      // Au plus un « created » (et non exactement un, correction Mission 22) : si la suppression
      // tombe entre l'insertion et la relecture, l'auteur de l'insertion observe déjà l'état final
      // et reçoit « deleted ». Observé sous charge ; l'invariant de données ci-dessous reste vrai.
      expect(outcomes.filter((outcome) => outcome.status === 'created').length).toBeLessThanOrEqual(1);
      expect(await owned!.db.collection('predictions').countDocuments({ eventId })).toBe(1);
      expect(await owned!.db.collection('predictions').countDocuments({ eventId, deletedAt: { $exists: false } })).toBe(0);
      // Toute matérialisation postérieure à la suppression est refusée.
      expect(await predictions.createIdempotently(predictionInput(eventId))).toEqual({ status: 'deleted' });
    }
  }, 60_000);

  it('prédiction supprimée avant M21B (sans idempotencyEventId) : deleted, puis protection atomique après migration', async () => {
    const eventId = new ObjectId();
    await owned!.db.collection('predictions').insertOne({
      ...predictionInput(eventId),
      _id: new ObjectId(),
      deletedAt: new Date(),
      deletedBy: new ObjectId(),
    });
    expect(await predictions.createIdempotently(predictionInput(eventId))).toEqual({ status: 'deleted' });

    await migrate(owned!.db);
    const raced = new PredictionsRepository(owned!.db);
    raced.hasDeletedForEvent = async () => false;
    expect(await raced.createIdempotently(predictionInput(eventId))).toEqual({ status: 'deleted' });
    expect(await owned!.db.collection('predictions').countDocuments({ eventId })).toBe(1);
  });
});

testSuite('M21B — route d’analyse avec réservation conservée (MongoDB réel)', () => {
  const frontendOrigin = 'http://localhost:5173';
  let owned: Owned | undefined;
  let app: express.Express;
  let mlCalls = 0;
  const analyst: UserDocument = {
    _id: new ObjectId(),
    emailNormalized: 'analyst@m21b.test',
    displayName: 'analyst-m21b',
    passwordHash: 'not-used',
    role: 'analyst',
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeAll(async () => {
    owned = await openIsolated('route');
    await installStartupIndexes(owned.db);
    await migrate(owned.db);
    await owned.db.collection<UserDocument>('users').insertOne(analyst);
    const predictions = new PredictionsRepository(owned.db);
    // Simule une suppression concurrente invisible au contrôle préalable (optimisation non atomique).
    predictions.hasDeletedForEvent = async () => false;
    const client: AnalysisPredictionClient = {
      predict: async () => {
        mlCalls += 1;
        return { contract: 'ai-soc-flow-v1', model: 'isolation-forest-v1', ...testModelIdentity, prediction: { anomaly: true, score: 0.7, threshold: 0.15 } };
      },
    };
    app = express();
    app.use(express.json());
    app.use(session({ secret: 'test-only-m21b-secret', resave: false, saveUninitialized: false, store: new session.MemoryStore() }));
    app.use((req, _res, next) => {
      if (req.get('x-test-role') === ('analyst' satisfies UserRole)) req.session.userId = analyst._id.toHexString();
      next();
    });
    app.use(requireSameOrigin(frontendOrigin));
    app.use('/api/v1/analysis', createAnalysisRouter(
      new UserRepository(owned.db),
      new EventsRepository(owned.db),
      predictions,
      new AnalysisReservationsRepository(owned.db),
      client,
      new AlertsRepository(owned.db),
    ));
  }, 60_000);

  afterAll(async () => closeIsolated(owned));

  async function seedDeletedEventWithReservation(status: 'failed' | 'completed') {
    const eventId = new ObjectId();
    const importId = new ObjectId();
    await owned!.db.collection<NormalizedNetworkEvent>('network_events').insertOne({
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
    const published = { ...predictionInput(eventId), importId, triggeredBy: analyst._id };
    await owned!.db.collection('predictions').insertOne({
      ...published,
      _id: new ObjectId(),
      idempotencyEventId: eventId,
      deletedAt: new Date(),
      deletedBy: new ObjectId(),
    });
    const reservationId = new ObjectId();
    await owned!.db.collection('analysis_reservations').insertOne({
      _id: reservationId,
      eventId,
      status,
      generation: 1,
      publishedResult: published,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return { eventId, reservationId };
  }

  function analyze(eventId: ObjectId) {
    return request(app)
      .post('/api/v1/analysis')
      .set('X-Test-Role', 'analyst')
      .set('Origin', frontendOrigin)
      .set('X-CSRF-Guard', '1')
      .send({ eventId: eventId.toHexString() });
  }

  it('réservation failed avec résultat publié : 409, fail() appliqué, aucun ML, aucune prédiction ni alerte', async () => {
    const { eventId, reservationId } = await seedDeletedEventWithReservation('failed');
    const callsBefore = mlCalls;

    const response = await analyze(eventId).expect(409);

    expect(response.body.error.code).toBe('PREDICTION_DELETED');
    expect(mlCalls).toBe(callsBefore);
    const reservation = await owned!.db.collection('analysis_reservations').findOne({ eventId });
    expect(reservation?._id).toEqual(reservationId);
    expect(reservation?.status).toBe('failed');
    expect(reservation?.leaseToken).toBeUndefined();
    expect(reservation?.publishedResult).toBeDefined();
    expect(await owned!.db.collection('predictions').countDocuments({ eventId })).toBe(1);
    expect(await owned!.db.collection('predictions').countDocuments({ eventId, deletedAt: { $exists: false } })).toBe(0);
    expect(await owned!.db.collection('alerts').countDocuments({ eventId })).toBe(0);
  });

  it('réservation completed historique (cas P1-2) : 409, réservation intacte, aucune résurrection', async () => {
    const { eventId, reservationId } = await seedDeletedEventWithReservation('completed');
    const before = await owned!.db.collection('analysis_reservations').findOne({ eventId });

    const response = await analyze(eventId).expect(409);

    expect(response.body.error.code).toBe('PREDICTION_DELETED');
    expect(await owned!.db.collection('analysis_reservations').findOne({ eventId })).toEqual(before);
    expect(before?._id).toEqual(reservationId);
    expect(await owned!.db.collection('predictions').countDocuments({ eventId })).toBe(1);
    expect(await owned!.db.collection('alerts').countDocuments({ eventId })).toBe(0);
  });
});

testSuite('M21B — script de migration sur base isolée', () => {
  let owned: Owned | undefined;

  async function seedHistoricalState(db: Db) {
    // Reproduit la forme de l'état décrit en Mission 21A, avec des données synthétiques de test.
    for (let index = 0; index < 4; index += 1) {
      const eventId = new ObjectId();
      const predictionId = new ObjectId();
      await db.collection('predictions').insertOne({
        ...predictionInput(eventId),
        _id: predictionId,
        deletedAt: new Date(),
        deletedBy: new ObjectId(),
      });
      await db.collection('alerts').insertOne({
        _id: new ObjectId(),
        predictionId,
        eventId,
        status: 'open',
        createdAt: new Date(),
        updatedAt: new Date(),
        history: [],
      });
      await db.collection('analysis_reservations').insertOne({
        _id: new ObjectId(), eventId, status: 'completed', generation: 1, publishedResult: {}, createdAt: new Date(), updatedAt: new Date(),
      });
    }
    for (let index = 0; index < 3; index += 1) {
      await db.collection('analysis_reservations').insertOne({
        _id: new ObjectId(), eventId: new ObjectId(), status: 'failed', generation: 1, createdAt: new Date(), updatedAt: new Date(),
      });
    }
  }

  beforeAll(async () => {
    owned = await openIsolated('migration');
    await installStartupIndexes(owned.db);
    await seedHistoricalState(owned.db);
  }, 60_000);

  afterAll(async () => closeIsolated(owned));

  it('la simulation (mode par défaut) n’écrit rien et décrit le plan', async () => {
    const before = await fingerprint(owned!.db);
    const report = await runM21bMigration(owned!.db, { execute: false });

    expect(await fingerprint(owned!.db)).toBe(before);
    expect(report.mode).toBe('simulation');
    expect(report.blockers).toEqual([]);
    expect(report.alerts).toMatchObject({ total: 4, duplicateEventIdGroups: 0, missingOrInvalidEventId: 0 });
    expect(report.predictions).toMatchObject({ total: 4, active: 0, deleted: 4, backfillCandidates: 4 });
    expect(report.indexes).toEqual({ alertsEventUnique: 'absent', predictionsIdempotencyUnique: 'present' });
    expect(report.applied).toEqual({ backfilledPredictions: 0, backfillConflicts: 0, alertsIndexCreated: false });
  });

  it('refuse l’exécution sans sauvegarde préalable, sans aucune écriture', async () => {
    const before = await fingerprint(owned!.db);
    await expect(runM21bMigration(owned!.db, { execute: true })).rejects.toThrow('sauvegarde');
    expect(await fingerprint(owned!.db)).toBe(before);
  });

  it('exécute, sauvegarde avant d’écrire, vérifie, et reste idempotente', async () => {
    const order: string[] = [];
    const report = await runM21bMigration(owned!.db, {
      execute: true,
      backup: async (snapshot) => {
        order.push('backup');
        expect(snapshot.predictionIdsToBackfill).toHaveLength(4);
        expect(snapshot.alertsIndexToCreate).toBe(ALERTS_EVENT_UNIQUE_INDEX_NAME);
        expect(await owned!.db.collection('predictions').countDocuments({ idempotencyEventId: { $exists: true } })).toBe(0);
      },
    });
    order.push('done');

    expect(order).toEqual(['backup', 'done']);
    expect(report.applied).toEqual({ backfilledPredictions: 4, backfillConflicts: 0, alertsIndexCreated: true });
    expect(report.verification).toEqual({ ok: true, details: [] });
    expect(await owned!.db.collection('predictions').countDocuments({ $expr: { $eq: ['$idempotencyEventId', '$eventId'] } })).toBe(4);
    expect(await owned!.db.collection('predictions').countDocuments({})).toBe(4);
    expect(await owned!.db.collection('alerts').countDocuments({})).toBe(4);

    const second = await runM21bMigration(owned!.db, { execute: true, backup: async () => undefined });
    expect(second.applied).toEqual({ backfilledPredictions: 0, backfillConflicts: 0, alertsIndexCreated: false });
    expect(second.indexes.alertsEventUnique).toBe('present');
    expect(second.verification?.ok).toBe(true);
  });
});

testSuite('M21B — migration bloquée par des doublons', () => {
  let owned: Owned | undefined;

  beforeAll(async () => {
    owned = await openIsolated('blocked');
    await installStartupIndexes(owned.db);
    const eventId = new ObjectId();
    for (let index = 0; index < 2; index += 1) {
      await owned.db.collection('alerts').insertOne({
        _id: new ObjectId(), predictionId: new ObjectId(), eventId, status: 'open', createdAt: new Date(), updatedAt: new Date(), history: [],
      });
    }
    await owned.db.collection('predictions').insertOne({
      ...predictionInput(new ObjectId()), _id: new ObjectId(), deletedAt: new Date(), deletedBy: new ObjectId(),
    });
  }, 60_000);

  afterAll(async () => closeIsolated(owned));

  it('n’écrit rien (ni index, ni prédiction) si un doublon eventId existe', async () => {
    const before = await fingerprint(owned!.db);
    let backupCalled = false;

    const report = await runM21bMigration(owned!.db, { execute: true, backup: async () => { backupCalled = true; } });

    expect(report.blockers.join(' ')).toContain('doublon');
    expect(report.alerts.duplicateEventIdGroups).toBe(1);
    expect(backupCalled).toBe(false);
    expect(report.applied).toEqual({ backfilledPredictions: 0, backfillConflicts: 0, alertsIndexCreated: false });
    expect(await fingerprint(owned!.db)).toBe(before);
  });
});
