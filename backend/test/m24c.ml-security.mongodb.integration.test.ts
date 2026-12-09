// Mission 24C — Lot 1 (M24A-06) : de bout en bout (Express réel, MongoDB isolée, faux services ML
// locaux). Une réponse ML refusée ne doit créer ni prédiction ni alerte. Exécutée seulement avec
// AI_SOC_MONGODB_TEST_URI, sur une base ai_soc_m21b_m24c_ml_t_<uuid> créée et supprimée par le
// harnais audité (URI locale, marqueur de propriété).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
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
import {
  ML_NONCE_HEADER,
  ML_SIGNATURE_HEADER,
  ML_TIMESTAMP_HEADER,
  MlApiClient,
  signMlRequest,
  signMlResponse,
} from '../src/modules/analysis/ml-api.client.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const password = 'ai-soc-m24c-ml-password';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const secret = 'mission-24c-integration-secret-' + 'w'.repeat(12);
const anomalous = {
  contract: 'ai-soc-flow-v1',
  model: 'isolation-forest-v1',
  ...testModelIdentity,
  prediction: { anomaly: true, score: 0.8, threshold: 0.55 },
};

type Mode = 'honest' | 'impostor' | 'wrong-secret' | 'redirect' | 'oversized' | 'inconsistent';

testSuite('Mission 24C — réponses ML refusées : aucune prédiction, aucune alerte', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let admin: UserDocument;
  let app: ReturnType<typeof createApp>;
  let mode: Mode = 'honest';
  let redirectTargetHits = 0;
  const servers: http.Server[] = [];

  async function listen(server: http.Server): Promise<string> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async function insertEvent(): Promise<ObjectId> {
    const id = new ObjectId();
    const now = new Date('2026-12-07T12:00:00.000Z');
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne({
      _id: id, importId: new ObjectId(), recordNumber: 1, profile: 'network-flow-v1', kind: 'network_flow',
      observedAt: now, ingestedAt: now, source: { ip: '192.0.2.10', port: 52_341 },
      destination: { ip: '198.51.100.20', port: 443 }, protocol: 'tcp', flow: { bytes: 1_400, packets: 12, durationMs: 82.5 },
    });
    return id;
  }

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'm24c_ml');
    db = temporaryDatabase.db;
    const users = new UserRepository(db);
    await users.ensureIndexes();
    admin = await users.create({ email: 'admin-m24c@example.test', displayName: 'Admin M24C', passwordHash: await hashPassword(password), role: 'admin' });
    await new PredictionsRepository(db).ensureIndexes();
    await new AnalysisReservationsRepository(db).ensureIndexes();
    await new AlertsRepository(db).ensureIndexes();

    const targetUrl = await listen(http.createServer((req, res) => {
      redirectTargetHits += 1;
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(anomalous));
    }));
    const mlUrl = await listen(http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const nonce = String(req.headers[ML_NONCE_HEADER] ?? '');
        const authentic = req.headers[ML_SIGNATURE_HEADER] === signMlRequest(secret, String(req.headers[ML_TIMESTAMP_HEADER] ?? ''), nonce, body);
        const send = (payload: string, key: string | null) => {
          const headers: Record<string, string> = { 'content-type': 'application/json' };
          if (key) headers[ML_SIGNATURE_HEADER] = signMlResponse(key, nonce, 200, payload);
          res.writeHead(200, headers);
          res.end(payload);
        };
        if (mode === 'redirect') { res.writeHead(307, { location: `${targetUrl}/predict` }); res.end(); return; }
        if (mode === 'impostor') { send(JSON.stringify({ ...anomalous, prediction: { anomaly: true, score: 0.99, threshold: 0.5 } }), null); return; }
        if (mode === 'wrong-secret') { send(JSON.stringify(anomalous), 'autre-secret-' + 'z'.repeat(24)); return; }
        if (!authentic) { res.writeHead(401); res.end(); return; }
        if (mode === 'oversized') { send(JSON.stringify(anomalous) + ' '.repeat(64 * 1024), secret); return; }
        if (mode === 'inconsistent') { send(JSON.stringify({ ...anomalous, prediction: { anomaly: false, score: 0.9, threshold: 0.55 } }), secret); return; }
        send(JSON.stringify(anomalous), secret);
      });
    }));

    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: temporaryDatabase.databaseName, frontendOrigin,
      sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
      sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough', isProduction: false,
    };
    app = createApp({
      db, mongoClient: client, users, imports: new ImportsRepository(db), events: new EventsRepository(db),
      predictions: new PredictionsRepository(db), analysisReservations: new AnalysisReservationsRepository(db),
      alerts: new AlertsRepository(db), sessionStore: new expressSession.MemoryStore(), config,
      analysisClient: new MlApiClient(fetch, mlUrl, { sharedSecret: secret }),
    });
  }, 60_000);

  afterAll(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  async function analyze(eventId: ObjectId) {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email: admin.emailNormalized, password }).expect(200);
    return agent.post('/api/v1/analysis').set(csrf).send({ eventId: eventId.toHexString() });
  }

  it.each<[string, Mode]>([
    ['service usurpé sans signature (D1)', 'impostor'],
    ['réponse signée avec un autre secret', 'wrong-secret'],
    ['redirection vers une autre origine (D2)', 'redirect'],
    ['réponse trop volumineuse (D3)', 'oversized'],
    ['décision incohérente avec le score', 'inconsistent'],
  ])('%s : 503, ni prédiction ni alerte, réservation en échec', async (_label, scenario) => {
    mode = scenario;
    redirectTargetHits = 0;
    const eventId = await insertEvent();
    const response = await analyze(eventId);

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('ML_SERVICE_UNAVAILABLE');
    expect(await db.collection('predictions').countDocuments({ eventId })).toBe(0);
    expect(await db.collection('alerts').countDocuments({ eventId })).toBe(0);
    const reservation = await db.collection('analysis_reservations').findOne({ eventId });
    expect(reservation?.status).toBe('failed');
    expect(reservation?.publishedResult).toBeUndefined();
    expect(redirectTargetHits).toBe(0);
  });

  it('service authentique : la prédiction et l’alerte sont créées normalement', async () => {
    mode = 'honest';
    const eventId = await insertEvent();
    const response = await analyze(eventId);

    expect(response.status).toBe(201);
    expect(response.body.prediction.modelSha256).toBe(testModelIdentity.model_sha256);
    expect(await db.collection('predictions').countDocuments({ eventId })).toBe(1);
    expect(await db.collection('alerts').countDocuments({ eventId })).toBe(1);
  });
});
