// Mission 25C : traçabilité du modèle (modelSha256) vérifiée directement dans MongoDB.
// Exécutée seulement avec AI_SOC_MONGODB_TEST_URI, sur une base isolée ai_soc_m21b_m25c_trace_t_<uuid>
// créée et supprimée par le harnais audité (URI locale, marqueur de propriété).
import { createHash } from 'node:crypto';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';
import type { PublishedAnalysisResult } from '../src/modules/analysis/analysis-reservations.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const sha = 'e'.repeat(64);
const otherSha = 'f'.repeat(64);

function baseResult(eventId = new ObjectId()): PublishedAnalysisResult {
  return {
    eventId,
    importId: new ObjectId(),
    model: 'isolation-forest-v1',
    modelVersion: 'v1',
    preprocessingVersion: 'ai-soc-flow-v1',
    result: { anomaly: true, score: 0.7, threshold: 0.55 },
    createdAt: new Date('2026-12-07T10:00:00.000Z'),
    triggeredBy: new ObjectId(),
  };
}

testSuite('Mission 25C — traçabilité modelSha256 dans MongoDB', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let predictions: PredictionsRepository;
  let reservations: AnalysisReservationsRepository;

  async function rawPredictionHash(id: ObjectId): Promise<string> {
    const document = await db.collection('predictions').findOne({ _id: id });
    return createHash('sha256').update(JSON.stringify(document)).digest('hex');
  }

  async function insertReservation(eventId: ObjectId, status: string, generation: number, publishedResult: PublishedAnalysisResult) {
    const now = new Date();
    await db.collection('analysis_reservations').insertOne({
      eventId, status, generation, publishedResult, createdAt: now, updatedAt: now,
    });
  }

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'm25c_trace');
    db = temporaryDatabase.db;
    predictions = new PredictionsRepository(db);
    await predictions.ensureIndexes();
    reservations = new AnalysisReservationsRepository(db);
    await reservations.ensureIndexes();
  });

  afterAll(async () => {
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  it('enregistre modelSha256 et modelVersion dans le document et les renvoie dans le DTO', async () => {
    const input = { ...baseResult(), modelSha256: sha };
    const outcome = await predictions.createIdempotently(input);

    expect(outcome.status).toBe('created');
    const raw = await db.collection('predictions').findOne({ eventId: input.eventId });
    expect(raw?.modelSha256).toBe(sha);
    expect(raw?.modelVersion).toBe('v1');
    expect(outcome.status === 'created' && outcome.prediction.modelSha256).toBe(sha);
  });

  it('reste idempotente : un second appel avec une autre empreinte conserve l’empreinte d’origine', async () => {
    const input = { ...baseResult(), modelSha256: sha };
    await predictions.createIdempotently(input);

    const again = await predictions.createIdempotently({ ...input, modelSha256: otherSha });

    expect(again.status).toBe('existing');
    expect(again.status === 'existing' && again.prediction.modelSha256).toBe(sha);
    expect(await db.collection('predictions').countDocuments({ eventId: input.eventId })).toBe(1);
    expect((await db.collection('predictions').findOne({ eventId: input.eventId }))?.modelSha256).toBe(sha);
  });

  it.each([
    ['absent', {}],
    ['null', { modelSha256: null }],
  ] as const)('lit une ancienne prédiction (champ %s) avec modelSha256 null, sans la réécrire', async (_label, legacyField) => {
    const legacy = { _id: new ObjectId(), ...baseResult(), ...legacyField };
    await db.collection('predictions').insertOne({ ...legacy, idempotencyEventId: legacy.eventId });
    const before = await rawPredictionHash(legacy._id);

    const byId = await predictions.findById(legacy._id);
    const listed = await predictions.list({ filters: { eventId: legacy.eventId }, limit: 10 });
    const latest = await predictions.findLatestByEventId(legacy.eventId);
    const reanalysis = await predictions.createIdempotently({ ...baseResult(legacy.eventId), modelSha256: sha });

    expect(byId?.modelSha256).toBeNull();
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.modelSha256).toBeNull();
    expect(latest?.modelSha256).toBeNull();
    expect(reanalysis.status).toBe('existing');
    expect(reanalysis.status === 'existing' && reanalysis.prediction.modelSha256).toBeNull();
    expect(await rawPredictionHash(legacy._id)).toBe(before);
    expect(await db.collection('predictions').countDocuments({ eventId: legacy.eventId })).toBe(1);
  });

  it('réconcilie une ancienne réservation dont le résultat publié n’a pas d’empreinte', async () => {
    const published = baseResult();
    await insertReservation(published.eventId, 'running', 3, published);

    await expect(reservations.reconcileMaterialized(published.eventId, 3, published)).resolves.toBe(true);
    expect(await db.collection('analysis_reservations').findOne({ eventId: published.eventId }))
      .toMatchObject({ status: 'completed', generation: 3 });
  });

  it('accepte une ancienne réservation déjà completed sans la modifier', async () => {
    const published = baseResult();
    await insertReservation(published.eventId, 'completed', 2, published);
    const before = await db.collection('analysis_reservations').findOne({ eventId: published.eventId });

    await expect(reservations.reconcileMaterialized(published.eventId, 2, published)).resolves.toBe(true);
    expect(await db.collection('analysis_reservations').findOne({ eventId: published.eventId })).toEqual(before);
  });

  it('refuse de réconcilier une ancienne réservation avec un résultat qui porte une empreinte', async () => {
    const published = baseResult();
    await insertReservation(published.eventId, 'running', 1, published);

    await expect(reservations.reconcileMaterialized(published.eventId, 1, { ...published, modelSha256: sha })).resolves.toBe(false);
    expect((await db.collection('analysis_reservations').findOne({ eventId: published.eventId }))?.status).toBe('running');
  });

  it('ne réconcilie une réservation tracée qu’avec la même empreinte', async () => {
    const published = { ...baseResult(), modelSha256: sha };
    await insertReservation(published.eventId, 'running', 1, published);

    await expect(reservations.reconcileMaterialized(published.eventId, 1, { ...published, modelSha256: otherSha })).resolves.toBe(false);
    await expect(reservations.reconcileMaterialized(published.eventId, 1, published)).resolves.toBe(true);
  });

  it('publie l’empreinte dans la réservation puis la matérialise à l’identique', async () => {
    const eventId = new ObjectId();
    const claim = await reservations.acquire(eventId);
    expect(claim.acquired).toBe(true);
    if (!claim.acquired) return;

    const stored = await reservations.publish(eventId, claim.leaseToken, claim.generation, { ...baseResult(eventId), modelSha256: sha });
    expect(stored?.modelSha256).toBe(sha);
    expect((await db.collection('analysis_reservations').findOne({ eventId }))?.publishedResult?.modelSha256).toBe(sha);

    const materialized = await predictions.createIdempotently(stored!);
    expect(materialized.status === 'created' && materialized.prediction.modelSha256).toBe(sha);
  });
});
