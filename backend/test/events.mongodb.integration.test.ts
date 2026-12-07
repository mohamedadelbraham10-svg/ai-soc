import express from 'express';
import session from 'express-session';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UserRepository, type UserDocument, type UserRole } from '../src/db/users.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import { createEventsRouter } from '../src/modules/events/events.routes.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const targetImportId = new ObjectId('ffffffffffffffffffffff01');
const targetObservedAt = new Date('2026-09-25T10:30:00.000Z');

function objectId(sequence: number): ObjectId {
  return new ObjectId(sequence.toString(16).padStart(24, '0'));
}

function makeUser(role: UserRole): UserDocument {
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}@example.test`,
    displayName: role,
    passwordHash: 'not-used-in-events-mongodb-integration-tests',
    role,
    active: true,
    createdAt: new Date('2026-09-25T10:00:00.000Z'),
    updatedAt: new Date('2026-09-25T10:00:00.000Z'),
  };
}

type SecurityEventOverrides = Partial<{
  profile: NormalizedNetworkEvent['profile'];
  kind: NormalizedNetworkEvent['kind'];
  importId: ObjectId;
  protocol: NormalizedNetworkEvent['protocol'];
  severity: NonNullable<NonNullable<NormalizedNetworkEvent['event']>['severity']>;
  eventType: string;
  sourceIp: string;
  destinationIp: string;
  observedAt: Date;
}>;

function makeSecurityEvent(sequence: number, overrides: SecurityEventOverrides = {}): NormalizedNetworkEvent {
  return {
    _id: objectId(sequence),
    importId: overrides.importId ?? targetImportId,
    recordNumber: sequence,
    profile: overrides.profile ?? 'security-event-v1',
    kind: overrides.kind ?? 'security_event',
    observedAt: overrides.observedAt ?? targetObservedAt,
    ingestedAt: new Date('2026-09-25T10:31:00.000Z'),
    source: { ip: overrides.sourceIp ?? '192.0.2.50', port: 51514 },
    destination: { ip: overrides.destinationIp ?? '198.51.100.50', port: 443 },
    protocol: overrides.protocol ?? 'tcp',
    event: {
      type: overrides.eventType ?? 'authentication_failure',
      severity: overrides.severity ?? 'high',
      action: 'blocked',
      message: 'Integration fixture',
    },
  };
}

function makeFlowEvent(sequence: number): NormalizedNetworkEvent {
  return {
    _id: objectId(sequence),
    importId: new ObjectId('ffffffffffffffffffffff02'),
    recordNumber: sequence,
    profile: 'network-flow-v1',
    kind: 'network_flow',
    observedAt: new Date(`2026-09-25T10:0${sequence}:00.000Z`),
    ingestedAt: new Date('2026-09-25T10:31:00.000Z'),
    source: { ip: '192.0.2.10', port: 51514 },
    destination: { ip: '198.51.100.20', port: 443 },
    protocol: 'tcp',
    flow: { bytes: 1400 + sequence, packets: 12, durationMs: 82.5 },
  };
}

testSuite('intégration MongoDB réelle des routes Events', () => {
  let client: MongoClient;
  let db: Db;
  let app: express.Express;
  let usersByRole: Map<UserRole, UserDocument>;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    // Base isolée ai_soc_m21b_events_t_<uuid> : URI locale obligatoire, suppression après preuve de propriété.
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'events');
    db = temporaryDatabase.db;

    const users = (['admin', 'analyst', 'viewer'] as const).map(makeUser);
    usersByRole = new Map(users.map((user) => [user.role, user]));
    await db.collection<UserDocument>('users').insertMany(users);
    await db.collection<NormalizedNetworkEvent>('network_events').insertMany([
      ...[1, 2, 3, 4].map(makeFlowEvent),
      makeSecurityEvent(10),
      makeSecurityEvent(11, { importId: new ObjectId('ffffffffffffffffffffff03') }),
      makeSecurityEvent(12, { protocol: 'udp' }),
      makeSecurityEvent(13, { severity: 'low' }),
      makeSecurityEvent(14, { eventType: 'other_event' }),
      makeSecurityEvent(15, { sourceIp: '192.0.2.51' }),
      makeSecurityEvent(16, { destinationIp: '198.51.100.51' }),
      makeSecurityEvent(17, { observedAt: new Date('2026-09-25T09:59:59.999Z') }),
      makeSecurityEvent(18, { observedAt: new Date('2026-09-25T11:00:00.001Z') }),
      makeSecurityEvent(19, { profile: 'network-flow-v1' }),
      makeSecurityEvent(20, { kind: 'network_flow' }),
    ]);

    app = express();
    app.use(session({
      name: 'ai-soc.sid',
      secret: 'test-only-session-secret-for-events-mongodb-integration',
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
    app.use('/api/v1/events', createEventsRouter(new EventsRepository(db), new UserRepository(db)));
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  it.each(['admin', 'analyst', 'viewer'] as const)('autorise la liste et le détail pour le rôle %s', async (role) => {
    const eventId = objectId(10).toHexString();

    const list = await request(app)
      .get('/api/v1/events')
      .set('X-Test-Role', role)
      .expect(200);
    expect(list.body.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: eventId, kind: 'security_event' }),
    ]));

    const detail = await request(app)
      .get(`/api/v1/events/${eventId}`)
      .set('X-Test-Role', role)
      .expect(200);
    expect(detail.body.event).toMatchObject({ id: eventId, importId: targetImportId.toHexString() });
  });

  it('refuse la liste et le détail sans authentification', async () => {
    await request(app).get('/api/v1/events').expect(401);
    await request(app).get(`/api/v1/events/${objectId(10).toHexString()}`).expect(401);
  });

  it('parcourt les résultats avec la pagination par curseur MongoDB', async () => {
    const firstPage = await request(app)
      .get('/api/v1/events')
      .query({ profile: 'network-flow-v1', kind: 'network_flow', limit: 2 })
      .set('X-Test-Role', 'analyst')
      .expect(200);

    expect(firstPage.body.events.map((event: { id: string }) => event.id)).toEqual([
      objectId(4).toHexString(), objectId(3).toHexString(),
    ]);
    expect(firstPage.body.nextCursor).toBe(objectId(3).toHexString());

    const secondPage = await request(app)
      .get('/api/v1/events')
      .query({ profile: 'network-flow-v1', kind: 'network_flow', limit: 2, before: firstPage.body.nextCursor })
      .set('X-Test-Role', 'analyst')
      .expect(200);

    expect(secondPage.body.events.map((event: { id: string }) => event.id)).toEqual([
      objectId(2).toHexString(), objectId(1).toHexString(),
    ]);
    expect(secondPage.body.nextCursor).toBeNull();
  });

  it('applique les filtres Events autorisés aux documents MongoDB', async () => {
    const response = await request(app)
      .get('/api/v1/events')
      .query({
        profile: 'security-event-v1',
        kind: 'security_event',
        importId: targetImportId.toHexString(),
        protocol: 'tcp',
        severity: 'high',
        eventType: 'authentication_failure',
        sourceIp: '192.0.2.50',
        destinationIp: '198.51.100.50',
        from: '2026-09-25T10:00:00.000Z',
        to: '2026-09-25T11:00:00.000Z',
      })
      .set('X-Test-Role', 'viewer')
      .expect(200);

    expect(response.body.events.map((event: { id: string }) => event.id)).toEqual([objectId(10).toHexString()]);
    expect(response.body.nextCursor).toBeNull();
  });

  it('rejette les filtres arbitraires de type opérateur MongoDB', async () => {
    await request(app)
      .get('/api/v1/events?filter%5B%24where%5D=return%20true')
      .set('X-Test-Role', 'admin')
      .expect(400);

    await request(app)
      .get('/api/v1/events?kind%5B%24ne%5D=network_flow')
      .set('X-Test-Role', 'admin')
      .expect(400);
  });

  it('retourne 404 pour un événement absent', async () => {
    const missing = await request(app)
      .get(`/api/v1/events/${objectId(999).toHexString()}`)
      .set('X-Test-Role', 'viewer')
      .expect(404);

    expect(missing.body.error.code).toBe('EVENT_NOT_FOUND');
  });
});
