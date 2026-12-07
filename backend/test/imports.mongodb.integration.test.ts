import express from 'express';
import session from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireSameOrigin } from '../src/middleware/security.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { createImportsRouter } from '../src/modules/imports/imports.routes.js';
import { normalizeRecord } from '../src/modules/imports/normalize.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { readFile } from 'node:fs/promises';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const origin = 'http://localhost:5173';
const requestHeaders = { Origin: origin, 'X-CSRF-Guard': '1' };
const testSuite = mongoUri ? describe : describe.skip;

function createUserStore(): { store: UserStore; users: Map<UserRole, UserDocument> } {
  const users = new Map<UserRole, UserDocument>();
  for (const role of ['admin', 'analyst', 'viewer'] as const) {
    users.set(role, {
      _id: new ObjectId(),
      emailNormalized: `${role}@example.test`,
      displayName: role,
      passwordHash: 'not-used',
      role,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
  return {
    users,
    store: {
      ensureIndexes: async () => undefined,
      findByEmail: async () => null,
      findById: async (id) => [...users.values()].find((user) => user._id.toHexString() === id) ?? null,
      create: async () => { throw new Error('not used'); },
      touchLastLogin: async () => undefined,
      count: async () => users.size,
      countAdmins: async () => 1,
    },
  };
}

async function fixture(name: string): Promise<Buffer> {
  return readFile(new URL(`./fixtures/imports/${name}`, import.meta.url));
}

testSuite('vérification d’intégration MongoDB des imports', () => {
  let client: MongoClient;
  let db: Db;
  let repository: ImportsRepository;
  let app: express.Express;
  let usersByRole: Map<UserRole, UserDocument>;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    // Base isolée ai_soc_m21b_imports_t_<uuid> : URI locale obligatoire, suppression après preuve de propriété.
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'imports');
    db = temporaryDatabase.db;
    repository = new ImportsRepository(db);
    await repository.ensureIndexes();

    const users = createUserStore();
    usersByRole = users.users;
    app = express();
    app.use(session({
      name: 'ai-soc.sid',
      secret: 'test-only-session-secret-for-mongodb-import-checks',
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
    app.use(requireSameOrigin(origin));
    app.use('/api/v1/imports', createImportsRouter(repository, users.store));
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  it('persiste les métadonnées et les événements normalisés, crée les index et annule un import fatal', async () => {
    const upload = await request(app)
      .post('/api/v1/imports?logicalName=mongo-flow&format=csv&profile=network-flow-v1')
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', await fixture('network-flow-valid.csv'), { filename: 'flow.csv' })
      .expect(201);

    const savedImport = await repository.findById(new ObjectId(upload.body.import.id as string));
    expect(savedImport).toMatchObject({
      logicalName: 'mongo-flow', format: 'csv', profile: 'network-flow-v1',
      status: 'completed', recordCount: 2, acceptedCount: 2, rejectedCount: 0,
    });
    expect(savedImport?.createdBy.equals(usersByRole.get('admin')!._id)).toBe(true);

    const savedEvents = await db.collection<NormalizedNetworkEvent>('network_events')
      .find({ importId: savedImport!._id }).toArray();
    expect(savedEvents).toHaveLength(2);
    expect(savedEvents[0]).toMatchObject({
      kind: 'network_flow', source: { ip: '192.0.2.10' },
      destination: { ip: '198.51.100.20' }, flow: { bytes: 1400 },
    });
    expect(savedEvents[0]).not.toHaveProperty('raw');
    expect(savedEvents[0]).not.toHaveProperty('source_ip');

    const eventIndexes = await db.collection('network_events').listIndexes().toArray();
    const importIndexes = await db.collection('imports').listIndexes().toArray();
    expect(eventIndexes.map((index) => index.key)).toContainEqual({ importId: 1, recordNumber: 1 });
    expect(eventIndexes.map((index) => index.key)).toContainEqual({ observedAt: -1 });
    expect(importIndexes.map((index) => index.key)).toContainEqual({ createdBy: 1, createdAt: -1 });
    const eventQueryPlan = await db.collection('network_events')
      .find({ importId: savedImport!._id }).sort({ recordNumber: 1 }).explain();
    expect(JSON.stringify(eventQueryPlan.queryPlanner.winningPlan)).toContain('importId_1_recordNumber_1');

    const partialUpload = await request(app)
      .post('/api/v1/imports?logicalName=mongo-partial&format=jsonl&profile=security-event-v1')
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', await fixture('security-event-row-errors.jsonl'), { filename: 'security-errors.jsonl' })
      .expect(201);
    const partialImport = await repository.findById(new ObjectId(partialUpload.body.import.id as string));
    expect(partialImport).toMatchObject({
      logicalName: 'mongo-partial', format: 'jsonl', profile: 'security-event-v1',
      status: 'completed_with_errors', recordCount: 5, acceptedCount: 1,
      rejectedCount: 4, errorCount: 4,
    });
    expect(JSON.stringify(partialImport?.errors)).not.toContain('999.1.1.1');
    expect(await db.collection('network_events').countDocuments({ importId: partialImport!._id })).toBe(1);

    const malformedCsv = [
      'timestamp,source_ip,destination_ip,protocol',
      ...Array.from({ length: 501 }, () => '2026-09-25T10:00:00Z,192.0.2.1,198.51.100.1,tcp'),
      '2026-09-25T10:00:00Z,"unterminated,198.51.100.1,tcp',
    ].join('\n');
    const failedUpload = await request(app)
      .post('/api/v1/imports?logicalName=mongo-rollback&format=csv&profile=network-flow-v1')
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', Buffer.from(malformedCsv), { filename: 'broken.csv' })
      .expect(422);

    const failedImport = await repository.findById(new ObjectId(failedUpload.body.import.id as string));
    expect(failedImport).toMatchObject({ status: 'failed', acceptedCount: 0 });
    expect(await db.collection('network_events').countDocuments({ importId: failedImport!._id })).toBe(0);
  }, 60_000);

  it('sert l’historique à tous les rôles authentifiés et refuse l’import viewer', async () => {
    const upload = await request(app)
      .post('/api/v1/imports?logicalName=role-history-check&format=csv&profile=network-flow-v1')
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', await fixture('network-flow-valid.csv'), { filename: 'flow.csv' })
      .expect(201);
    const importId = upload.body.import.id as string;

    for (const role of ['admin', 'analyst', 'viewer'] as const) {
      const history = await request(app)
        .get('/api/v1/imports')
        .set('X-Test-Role', role)
        .expect(200);
      expect(history.body.imports).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: importId, logicalName: 'role-history-check' }),
      ]));
    }

    const importCountBeforeViewerAttempt = await db.collection('imports').countDocuments();
    await request(app)
      .post('/api/v1/imports?logicalName=viewer-forbidden&format=csv&profile=network-flow-v1')
      .set({ ...requestHeaders, 'X-Test-Role': 'viewer' })
      .attach('file', await fixture('network-flow-valid.csv'), { filename: 'flow.csv' })
      .expect(403);
    expect(await db.collection('imports').countDocuments()).toBe(importCountBeforeViewerAttempt);
    await request(app).get('/api/v1/imports').expect(401);
  });

  it('reprend au démarrage le nettoyage pending et les imports restés processing', async () => {
    const pending = await repository.create({
      createdBy: usersByRole.get('admin')!._id,
      logicalName: 'retry-cleanup',
      format: 'jsonl',
      profile: 'security-event-v1',
    });
    const normalized = normalizeRecord('security-event-v1', {
      timestamp: '2026-09-25T10:00:00Z', event_type: 'alert', severity: 'high',
    }, { importId: pending._id, recordNumber: 1 });
    if (!normalized.success) throw new Error('Fixture de récupération invalide.');
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne(normalized.event);
    await db.collection('imports').updateOne(
      { _id: pending._id }, { $set: { status: 'failed', cleanupPending: true } },
    );

    const interrupted = await repository.create({
      createdBy: usersByRole.get('admin')!._id,
      logicalName: 'interrupted-process',
      format: 'jsonl',
      profile: 'security-event-v1',
    });
    const interruptedEvent = normalizeRecord('security-event-v1', {
      timestamp: '2026-09-25T10:00:00Z', event_type: 'alert', severity: 'high',
    }, { importId: interrupted._id, recordNumber: 1 });
    if (!interruptedEvent.success) throw new Error('Fixture interrompue invalide.');
    await db.collection<NormalizedNetworkEvent>('network_events').insertOne(interruptedEvent.event);

    await repository.recoverInterruptedImports();

    expect(await repository.findById(pending._id)).toMatchObject({ status: 'failed', cleanupPending: false });
    expect(await db.collection('network_events').countDocuments({ importId: pending._id })).toBe(0);
    expect(await repository.findById(interrupted._id)).toMatchObject({ status: 'failed', acceptedCount: 0 });
    expect(await db.collection('network_events').countDocuments({ importId: interrupted._id })).toBe(0);
  }, 60_000);
});
