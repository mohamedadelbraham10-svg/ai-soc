import expressSession from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository, type UserDocument } from '../src/db/users.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';
import type { AnalysisPredictionClient } from '../src/modules/analysis/ml-api.client.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';

/**
 * Mission 22 : reproductions sur un vrai MongoDB (base isolée ai_soc_m21b_m22_t_<uuid>).
 * S2 : création concurrente d'utilisateurs avec le même email.
 * S3 : rétrogradations / désactivations concurrentes des administrateurs.
 * S4 : analyse d'un événement appartenant à un import encore en cours.
 */
const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const password = 'strong-synthetic-password';

testSuite('M22 — backend sur MongoDB réel', () => {
  let client: MongoClient;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let db: Db;
  let app: ReturnType<typeof createApp>;
  let users: UserRepository;
  let imports: ImportsRepository;
  let passwordHash: string;
  let mlCalls = 0;

  beforeAll(async () => {
    client = new MongoClient(mongoUri!, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'm22');
    db = temporaryDatabase.db;
    passwordHash = await hashPassword(password);

    users = new UserRepository(db);
    await users.ensureIndexes();
    imports = new ImportsRepository(db);
    await imports.ensureIndexes();
    const predictions = new PredictionsRepository(db);
    await predictions.ensureIndexes();
    const analysisReservations = new AnalysisReservationsRepository(db);
    await analysisReservations.ensureIndexes();
    const alerts = new AlertsRepository(db);
    await alerts.ensureIndexes();
    const analysisClient: AnalysisPredictionClient = {
      predict: async () => {
        mlCalls += 1;
        return { contract: 'ai-soc-flow-v1', model: 'isolation-forest-v1', ...testModelIdentity, prediction: { anomaly: true, score: 0.7, threshold: 0.15 } };
      },
    };
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: temporaryDatabase.databaseName, frontendOrigin,
      sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
      sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough', isProduction: false,
    };
    app = createApp({
      db, mongoClient: client, users, imports, events: new EventsRepository(db), predictions, analysisReservations, alerts,
      analysisClient, sessionStore: new expressSession.MemoryStore(), config, loginLimit: 10_000,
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

  async function createUser(role: UserDocument['role'], label: string): Promise<UserDocument> {
    return users.create({ email: `${label}-${new ObjectId().toHexString()}@example.test`, displayName: label, passwordHash, role });
  }

  async function login(user: UserDocument) {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrfHeaders).send({ email: user.emailNormalized, password }).expect(200);
    return agent;
  }

  async function activeAdminCount(ids: ObjectId[]): Promise<number> {
    return db.collection('users').countDocuments({ _id: { $in: ids }, role: 'admin', active: true });
  }

  it('S2 : 8 créations concurrentes du même email donnent exactement un 201 et des 409, jamais 500', async () => {
    const admin = await createUser('admin', 's2-admin');
    const agent = await login(admin);
    const email = `doublon-${new ObjectId().toHexString()}@example.test`;
    const responses = await Promise.all(Array.from({ length: 8 }, () => agent.post('/api/v1/admin/users').set(csrfHeaders)
      .send({ email, displayName: 'Doublon', password, role: 'viewer' })));
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(7);
    for (const response of responses.filter((r) => r.status === 409)) {
      expect(response.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
    }
    expect(await db.collection('users').countDocuments({ emailNormalized: email })).toBe(1);
  }, 60_000);

  it('S3 : des rétrogradations croisées concurrentes ne laissent jamais zéro administrateur actif (20 manches)', async () => {
    let roundsWithoutAdmin = 0;
    let serverErrors = 0;
    for (let round = 0; round < 20; round += 1) {
      const first = await createUser('admin', `s3-a-${round}`);
      const second = await createUser('admin', `s3-b-${round}`);
      // Isoler la manche : les autres administrateurs actifs de la base sont neutralisés le temps du test.
      const others = await db.collection('users').find({ role: 'admin', active: true, _id: { $nin: [first._id, second._id] } }).toArray();
      await db.collection('users').updateMany({ _id: { $in: others.map((o) => o._id) } }, { $set: { active: false } });
      const [firstAgent, secondAgent] = await Promise.all([login(first), login(second)]);
      const changes = round % 2
        ? [{ active: false }, { role: 'viewer' }] as const
        : [{ role: 'analyst' }, { active: false }] as const;
      const responses = await Promise.all([
        firstAgent.patch(`/api/v1/admin/users/${second._id.toHexString()}`).set(csrfHeaders).send(changes[0]),
        secondAgent.patch(`/api/v1/admin/users/${first._id.toHexString()}`).set(csrfHeaders).send(changes[1]),
      ]);
      serverErrors += responses.filter((response) => response.status >= 500).length;
      // Mission 24 (audit M22) : le compte est relu à chaque requête. Si la modification de l'autre
      // administrateur est enregistrée avant que cette requête soit autorisée, elle est refusée :
      // 403 s'il vient d'être rétrogradé, 401 s'il vient d'être désactivé. Ces refus sont le
      // comportement de sécurité attendu ; ils ne sont admis que s'ils s'expliquent exactement
      // par le succès (200) de la requête concurrente, avec l'opération correspondante.
      const statuses = responses.map((response) => response.status);
      for (const [index, status] of statuses.entries()) {
        expect([200, 401, 403, 409]).toContain(status);
        if (status === 401 || status === 403) {
          const other = 1 - index;
          expect(statuses[other]).toBe(200);
          expect(status).toBe('active' in changes[other] ? 401 : 403);
        }
      }
      expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(1);
      if (await activeAdminCount([first._id, second._id]) === 0) roundsWithoutAdmin += 1;
      // Fin de manche : ces comptes ne doivent pas servir d'administrateurs aux manches suivantes.
      await db.collection('users').updateMany({ _id: { $in: [first._id, second._id] } }, { $set: { active: false } });
    }
    expect(serverErrors).toBe(0);
    expect(roundsWithoutAdmin).toBe(0);
  }, 120_000);

  it('S3 non-régression : un administrateur peut toujours rétrograder un autre administrateur quand il en reste un', async () => {
    await db.collection('users').updateMany({ role: 'admin' }, { $set: { active: false } });
    const first = await createUser('admin', 's3-ok-a');
    const second = await createUser('admin', 's3-ok-b');
    const agent = await login(first);
    const demoted = await agent.patch(`/api/v1/admin/users/${second._id.toHexString()}`).set(csrfHeaders).send({ role: 'analyst' });
    expect(demoted.status).toBe(200);
    expect(demoted.body.user.role).toBe('analyst');
    const refused = await agent.patch(`/api/v1/admin/users/${first._id.toHexString()}`).set(csrfHeaders).send({ active: false });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('LAST_ACTIVE_ADMIN');
    expect(await activeAdminCount([first._id])).toBe(1);
  }, 60_000);

  it('S4 : un événement d’un import en cours n’est pas analysable ; il le devient une fois l’import terminé', async () => {
    const analyst = await createUser('analyst', 's4-analyst');
    const agent = await login(analyst);
    const importDocument = await imports.create({ createdBy: analyst._id, logicalName: 'import-en-cours', format: 'csv', profile: 'network-flow-v1' });
    const eventId = new ObjectId();
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne({
      _id: eventId, importId: importDocument._id, recordNumber: 1, profile: 'network-flow-v1', kind: 'network_flow',
      observedAt: new Date('2026-12-07T10:00:00.000Z'), ingestedAt: new Date('2026-12-07T10:00:01.000Z'),
      source: { ip: '192.0.2.10', port: 443 }, destination: { ip: '198.51.100.20', port: 52_341 }, protocol: 'tcp',
      flow: { bytes: 12_500, packets: 80, durationMs: 1_500 },
    });
    const callsBefore = mlCalls;

    const refused = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: eventId.toHexString() });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('IMPORT_NOT_COMPLETED');
    expect(mlCalls).toBe(callsBefore);
    expect(await db.collection('predictions').countDocuments({ eventId })).toBe(0);
    expect(await db.collection('analysis_reservations').countDocuments({ eventId })).toBe(0);

    // Échec de l'import : ses événements sont supprimés ; aucune prédiction orpheline n'a été créée.
    await imports.failAndCleanup(importDocument._id, {
      recordCount: 1, acceptedCount: 1, rejectedCount: 0, errorCount: 0, errors: [], errorsTruncated: false, fileSizeBytes: 10,
    }, { code: 'MALFORMED_CSV', message: 'échec simulé' });
    expect(await db.collection('network_events').countDocuments({ _id: eventId })).toBe(0);
    expect(await db.collection('predictions').countDocuments({ eventId })).toBe(0);
    expect(await db.collection('alerts').countDocuments({ eventId })).toBe(0);

    // Import terminé : l'analyse fonctionne normalement.
    const completedImport = await imports.create({ createdBy: analyst._id, logicalName: 'import-termine', format: 'csv', profile: 'network-flow-v1' });
    const completedEventId = new ObjectId();
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne({
      _id: completedEventId, importId: completedImport._id, recordNumber: 1, profile: 'network-flow-v1', kind: 'network_flow',
      observedAt: new Date('2026-12-07T10:00:00.000Z'), ingestedAt: new Date('2026-12-07T10:00:01.000Z'),
      source: { ip: '192.0.2.11', port: 443 }, destination: { ip: '198.51.100.21', port: 52_342 }, protocol: 'tcp',
      flow: { bytes: 12_600, packets: 81, durationMs: 1_600 },
    });
    await imports.finish(completedImport._id, {
      recordCount: 1, acceptedCount: 1, rejectedCount: 0, errorCount: 0, errors: [], errorsTruncated: false, fileSizeBytes: 10,
    });
    const accepted = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: completedEventId.toHexString() });
    expect(accepted.status).toBe(201);
    expect(mlCalls).toBe(callsBefore + 1);
  }, 60_000);

  it('S4 non-régression : un événement sans document d’import (données historiques) reste analysable', async () => {
    const analyst = await createUser('analyst', 's4-legacy');
    const agent = await login(analyst);
    const eventId = new ObjectId();
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne({
      _id: eventId, importId: new ObjectId(), recordNumber: 1, profile: 'network-flow-v1', kind: 'network_flow',
      observedAt: new Date('2026-12-07T10:00:00.000Z'), ingestedAt: new Date('2026-12-07T10:00:01.000Z'),
      source: { ip: '192.0.2.12', port: 443 }, destination: { ip: '198.51.100.22', port: 52_343 }, protocol: 'tcp',
      flow: { bytes: 12_700, packets: 82, durationMs: 1_700 },
    });
    const response = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: eventId.toHexString() });
    expect(response.status).toBe(201);
  }, 60_000);
});
