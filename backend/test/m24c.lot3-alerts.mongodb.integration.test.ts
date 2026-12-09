// Mission 24C — Lot 3 (M24A-07) : la durée maximale est réellement appliquée par MongoDB.
// Exécutée seulement avec AI_SOC_MONGODB_TEST_URI, sur une base ai_soc_m21b_m24c3a_t_<uuid> créée
// puis supprimée par le harnais audité (URI locale, base vide, marqueur de propriété). Les alertes
// sont synthétiques et n'existent que dans cette base temporaire.
import expressSession from 'express-session';
import request from 'supertest';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink } from '../src/shared/security-log.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const password = 'm24c-lot3-mongodb-password';
const alertCount = 30_000;

testSuite('Mission 24C — Lot 3 : liste des alertes bornée sur MongoDB isolée', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let restoreSink: () => void = () => undefined;

  beforeAll(async () => {
    restoreSink = setSecurityLogSink(() => undefined);
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'm24c3a');
    db = temporaryDatabase.db;
    await new AlertsRepository(db).ensureIndexes();
    const users = new UserRepository(db);
    await users.ensureIndexes();
    await users.create({ email: 'viewer@m24c-lot3.test', displayName: 'Lecteur', passwordHash: await hashPassword(password), role: 'viewer' });

    const base = Date.parse('2026-01-01T00:00:00Z');
    for (let start = 0; start < alertCount; start += 5_000) {
      const documents = Array.from({ length: 5_000 }, (_, offset) => {
        const index = start + offset;
        const at = new Date(base + index * 60_000);
        return {
          _id: new ObjectId(), predictionId: new ObjectId(), eventId: new ObjectId(),
          title: `Anomalie synthétique ${index}`, description: `Flux de test vers 198.51.100.${index % 250}`,
          score: 0.6, threshold: 0.55, priority: 'medium' as const, status: 'open' as const,
          createdAt: at, updatedAt: at, history: [],
        };
      });
      await db.collection('alerts').insertMany(documents);
    }
  }, 120_000);

  afterAll(async () => {
    restoreSink();
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  it('avec la durée par défaut (2 s), une recherche sur toute la collection aboutit', async () => {
    const page = await new AlertsRepository(db).list({ page: 1, limit: 20, filters: { search: 'synthétique' } });
    expect(page.total).toBe(alertCount);
    expect(page.items).toHaveLength(20);
  });

  it('au-delà de la durée accordée, MongoDB abandonne la requête (MaxTimeMSExpired, code 50)', async () => {
    const strict = new AlertsRepository(db, 1);
    await expect(strict.list({ page: 1, limit: 20, filters: { search: 'introuvable-zzz' } }))
      .rejects.toMatchObject({ code: 50 });
  });

  it('par l’API : délai dépassé → 503 ALERTS_QUERY_TIMEOUT ; pagination trop profonde → 400 sans requête', async () => {
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: temporaryDatabase!.databaseName, frontendOrigin,
      sessionSecret: 'm24c-lot3-mongodb-session-secret-long-enough',
      sessionStoreHmacKey: 'm24c-lot3-mongodb-session-hmac-key-long-enough', isProduction: false,
    };
    const app = createApp({
      db, users: new UserRepository(db), imports: {} as ImportsRepository,
      alerts: new AlertsRepository(db, 1), sessionStore: new expressSession.MemoryStore(), config,
    });
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'viewer@m24c-lot3.test', password }).expect(200);

    const timeout = await agent.get('/api/v1/alerts?search=introuvable-zzz');
    expect(timeout.status).toBe(503);
    expect(timeout.body.error.code).toBe('ALERTS_QUERY_TIMEOUT');

    const tooDeep = await agent.get('/api/v1/alerts?page=100000&limit=100');
    expect(tooDeep.status).toBe(400);
    expect(tooDeep.body.error.code).toBe('INVALID_QUERY');
  });
});
