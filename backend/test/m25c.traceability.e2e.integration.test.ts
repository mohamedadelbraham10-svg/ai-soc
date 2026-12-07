// Mission 25C : traçabilité du modèle de bout en bout (Express, FastAPI réel, MongoDB isolée).
// Exécutée seulement avec AI_SOC_E2E=1 et AI_SOC_MONGODB_TEST_URI. Base ai_soc_m21b_m25c_e2e_t_<uuid>
// créée et supprimée par le harnais audité. FastAPI doit déjà écouter sur 127.0.0.1:8000.
import { createHash } from 'node:crypto';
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
import { MlApiClient, type AnalysisPredictionClient } from '../src/modules/analysis/ml-api.client.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const runE2E = process.env.AI_SOC_E2E === '1' && Boolean(mongoUri);
const testSuite = runE2E ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const password = 'ai-soc-m25c-e2e-password';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

type MlBody = Record<string, unknown>;

function makeEvent(id: ObjectId): NormalizedNetworkEvent {
  const now = new Date('2026-10-01T12:00:00.000Z');
  return {
    _id: id,
    importId: new ObjectId(),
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

testSuite('Mission 25C — E2E traçabilité du modèle', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let admin: UserDocument;
  let servedModelSha256 = '';
  let realApp: ReturnType<typeof createApp>;
  let corruptedApp: ReturnType<typeof createApp>;
  let noMlApp: ReturnType<typeof createApp>;
  let corruptResponse: (body: MlBody) => MlBody = (body) => body;
  let realFastApiCalls = 0;
  let forbiddenMlCalls = 0;

  function buildApp(analysisClient?: AnalysisPredictionClient) {
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: temporaryDatabase!.databaseName, frontendOrigin,
      sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
      sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough', isProduction: false,
    };
    return createApp({
      db,
      mongoClient: client,
      users: new UserRepository(db),
      imports: new ImportsRepository(db),
      events: new EventsRepository(db),
      predictions: new PredictionsRepository(db),
      analysisReservations: new AnalysisReservationsRepository(db),
      alerts: new AlertsRepository(db),
      sessionStore: new expressSession.MemoryStore(),
      config,
      ...(analysisClient ? { analysisClient } : {}),
    });
  }

  async function login(app: ReturnType<typeof createApp>) {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrfHeaders).send({ email: admin.emailNormalized, password }).expect(200);
    return agent;
  }

  async function insertEvent(): Promise<ObjectId> {
    const id = new ObjectId();
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne(makeEvent(id));
    return id;
  }

  async function documentHash(collection: string, filter: Record<string, unknown>): Promise<string> {
    const document = await db.collection(collection).findOne(filter);
    return createHash('sha256').update(JSON.stringify(document)).digest('hex');
  }

  beforeAll(async () => {
    const health = await fetch('http://127.0.0.1:8000/health');
    if (!health.ok) throw new Error('FastAPI ne répond pas sur http://127.0.0.1:8000/health.');
    const healthBody = await health.json() as { model_sha256?: string };
    expect(healthBody.model_sha256).toMatch(/^[a-f0-9]{64}$/);
    servedModelSha256 = healthBody.model_sha256!;

    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'm25c_e2e');
    db = temporaryDatabase.db;
    const users = new UserRepository(db);
    await users.ensureIndexes();
    admin = await users.create({
      email: 'admin-m25c@example.test', displayName: 'Admin M25C', passwordHash: await hashPassword(password), role: 'admin',
    });
    await new PredictionsRepository(db).ensureIndexes();
    await new AnalysisReservationsRepository(db).ensureIndexes();
    await new AlertsRepository(db).ensureIndexes();

    realApp = buildApp();
    // Le vrai FastAPI est appelé ; seule la réponse reçue est altérée avant d'atteindre Express.
    const corruptingFetch: typeof fetch = async (input, init) => {
      realFastApiCalls += 1;
      const upstream = await fetch(input, init);
      const body = await upstream.json() as MlBody;
      return new Response(JSON.stringify(corruptResponse(body)), {
        status: upstream.status,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    corruptedApp = buildApp(new MlApiClient(corruptingFetch));
    noMlApp = buildApp({
      predict: async () => {
        forbiddenMlCalls += 1;
        throw new Error('Le service ML ne doit pas être appelé pour une prédiction déjà enregistrée.');
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  it.each([
    ['sans empreinte', (body: MlBody) => { const copy = { ...body }; delete copy.model_sha256; return copy; }],
    ['empreinte tronquée', (body: MlBody) => ({ ...body, model_sha256: String(body.model_sha256).slice(0, 63) })],
    ['empreinte en majuscules', (body: MlBody) => ({ ...body, model_sha256: String(body.model_sha256).toUpperCase() })],
    ['empreinte non hexadécimale', (body: MlBody) => ({ ...body, model_sha256: 'z'.repeat(64) })],
    ['empreinte null', (body: MlBody) => ({ ...body, model_sha256: null })],
    ['version de modèle inattendue', (body: MlBody) => ({ ...body, model_version: 'v2' })],
  ])('Express rejette une réponse du FastAPI réel %s : 503, aucune prédiction ni alerte', async (_label, corruption) => {
    const eventId = await insertEvent();
    corruptResponse = corruption;
    const callsBefore = realFastApiCalls;
    const agent = await login(corruptedApp);

    const response = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: eventId.toHexString() }).expect(503);

    expect(response.body.error.code).toBe('ML_SERVICE_UNAVAILABLE');
    expect(realFastApiCalls).toBe(callsBefore + 1);
    expect(await db.collection('predictions').countDocuments({ eventId })).toBe(0);
    expect(await db.collection('alerts').countDocuments({ eventId })).toBe(0);
    const reservation = await db.collection('analysis_reservations').findOne({ eventId });
    expect(reservation?.status).toBe('failed');
    expect(reservation?.publishedResult).toBeUndefined();

    // La même analyse réussit ensuite avec une réponse intacte, et la prédiction est traçable.
    corruptResponse = (body) => body;
    const recovered = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: eventId.toHexString() }).expect(201);
    expect(recovered.body.prediction.modelSha256).toBe(servedModelSha256);
    expect((await db.collection('predictions').findOne({ eventId }))?.modelSha256).toBe(servedModelSha256);
  });

  it('enregistre l’empreinte réelle et reste idempotent lors d’une nouvelle analyse', async () => {
    const eventId = await insertEvent();
    const agent = await login(realApp);

    const created = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: eventId.toHexString() }).expect(201);
    const before = await documentHash('predictions', { eventId });
    const retried = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: eventId.toHexString() }).expect(200);

    expect(created.body.prediction).toMatchObject({ modelVersion: 'v1', modelSha256: servedModelSha256 });
    expect(retried.body.prediction.id).toBe(created.body.prediction.id);
    expect(retried.body.prediction.modelSha256).toBe(servedModelSha256);
    expect(await db.collection('predictions').countDocuments({ eventId })).toBe(1);
    expect(await documentHash('predictions', { eventId })).toBe(before);
    expect((await db.collection('analysis_reservations').findOne({ eventId }))?.publishedResult?.modelSha256).toBe(servedModelSha256);
  });

  it.each([
    ['absent', {}],
    ['null', { modelSha256: null }],
  ] as const)('expose par HTTP une ancienne prédiction (champ %s) avec modelSha256 null, sans la réécrire', async (_label, legacyField) => {
    const eventId = await insertEvent();
    const predictionId = new ObjectId();
    await db.collection('predictions').insertOne({
      _id: predictionId,
      eventId,
      idempotencyEventId: eventId,
      importId: new ObjectId(),
      model: 'isolation-forest-v1',
      modelVersion: 'v1',
      preprocessingVersion: 'ai-soc-flow-v1',
      result: { anomaly: false, score: 0.42, threshold: 0.55 },
      createdAt: new Date('2026-11-01T10:00:00.000Z'),
      triggeredBy: admin._id,
      ...legacyField,
    });
    const before = await documentHash('predictions', { _id: predictionId });
    const agent = await login(realApp);

    const detail = await agent.get(`/api/v1/predictions/${predictionId.toHexString()}`).expect(200);
    const list = await agent.get('/api/v1/predictions').query({ eventId: eventId.toHexString() }).expect(200);

    expect(detail.body.prediction.id).toBe(predictionId.toHexString());
    expect(detail.body.prediction.modelSha256).toBeNull();
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].modelSha256).toBeNull();
    expect(await documentHash('predictions', { _id: predictionId })).toBe(before);
  });

  it.each(['completed', 'failed'] as const)(
    'réutilise une ancienne prédiction et sa réservation %s sans empreinte, sans appeler le ML',
    async (status) => {
      const eventId = await insertEvent();
      const predictionId = new ObjectId();
      const published = {
        eventId,
        importId: new ObjectId(),
        model: 'isolation-forest-v1' as const,
        modelVersion: 'v1' as const,
        preprocessingVersion: 'ai-soc-flow-v1',
        result: { anomaly: true, score: 0.7, threshold: 0.55 },
        createdAt: new Date('2026-11-02T10:00:00.000Z'),
        triggeredBy: admin._id,
      };
      await db.collection('predictions').insertOne({ _id: predictionId, idempotencyEventId: eventId, ...published });
      const now = new Date();
      await db.collection('analysis_reservations').insertOne({
        eventId, status, generation: 4, publishedResult: published, createdAt: now, updatedAt: now,
      });
      const predictionBefore = await documentHash('predictions', { _id: predictionId });
      const callsBefore = forbiddenMlCalls;
      const agent = await login(noMlApp);

      const response = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: eventId.toHexString() }).expect(200);

      expect(forbiddenMlCalls).toBe(callsBefore);
      expect(response.body.prediction.id).toBe(predictionId.toHexString());
      expect(response.body.prediction.modelSha256).toBeNull();
      expect(await documentHash('predictions', { _id: predictionId })).toBe(predictionBefore);
      expect(await db.collection('predictions').countDocuments({ eventId })).toBe(1);
      const reservation = await db.collection('analysis_reservations').findOne({ eventId });
      expect(reservation?.status).toBe('completed');
      expect(reservation?.publishedResult?.modelSha256).toBeUndefined();
      // Alerte de l'ancienne prédiction anormale : créée une seule fois, rattachée à la prédiction d'origine.
      expect(response.body.alert?.predictionId).toBe(predictionId.toHexString());
      expect(await db.collection('alerts').countDocuments({ predictionId })).toBe(1);
    },
  );
});
