import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { ObjectId } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import { createEventsRouter } from '../src/modules/events/events.routes.js';
import type { EventDto, EventListOptions, EventsStore } from '../src/modules/events/events.types.js';

const frontendOrigin = 'http://localhost:5173';

function makeUser(role: UserRole): UserDocument {
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}@example.test`,
    displayName: role,
    passwordHash: 'not-used-in-event-route-tests',
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeEvent(id = new ObjectId()): EventDto {
  return {
    id: id.toHexString(),
    importId: new ObjectId().toHexString(),
    recordNumber: 1,
    profile: 'network-flow-v1',
    kind: 'network_flow',
    observedAt: '2026-09-25T10:00:00.000Z',
    ingestedAt: '2026-09-25T10:01:00.000Z',
    source: { ip: '192.0.2.10', port: 51514 },
    destination: { ip: '198.51.100.20', port: 443 },
    protocol: 'tcp',
    flow: { bytes: 1400, packets: 12, durationMs: 82.5 },
  };
}

function makeHarness() {
  const usersByRole = new Map<UserRole, UserDocument>(
    (['admin', 'analyst', 'viewer'] as const).map((role) => [role, makeUser(role)]),
  );
  const users: UserStore = {
    ensureIndexes: async () => undefined,
    findByEmail: async () => null,
    findById: async (id) => [...usersByRole.values()].find((user) => user._id.toHexString() === id) ?? null,
    create: async () => { throw new Error('not used'); },
    touchLastLogin: async () => undefined,
    count: async () => usersByRole.size,
    countAdmins: async () => 1,
  };
  const event = makeEvent();
  const events: EventsStore = {
    list: vi.fn(async (_options: EventListOptions) => ({ events: [event], nextCursor: null })),
    findById: vi.fn(async (id) => id.toHexString() === event.id ? event : null),
  };

  const app = express();
  app.use(session({
    name: 'ai-soc.sid',
    secret: 'test-only-session-secret-long-enough-for-signing',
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
  const api = express.Router();
  api.use(requireSameOrigin(frontendOrigin));
  api.use('/events', createEventsRouter(events, users));
  app.use('/api/v1', api);

  return { app, event, events };
}

describe('API des événements', () => {
  it.each(['admin', 'analyst', 'viewer'] as const)('permet la lecture à %s', async (role) => {
    const harness = makeHarness();

    const list = await request(harness.app)
      .get('/api/v1/events')
      .set('X-Test-Role', role)
      .expect(200);
    expect(list.body.events).toHaveLength(1);
    expect(list.body.events[0]).toMatchObject({
      id: harness.event.id,
      profile: 'network-flow-v1',
      kind: 'network_flow',
      source: { ip: '192.0.2.10' },
    });

    const detail = await request(harness.app)
      .get(`/api/v1/events/${harness.event.id}`)
      .set('X-Test-Role', role)
      .expect(200);
    expect(detail.body.event).toMatchObject({ id: harness.event.id, importId: harness.event.importId });
  });

  it('refuse la liste et le détail sans authentification', async () => {
    const harness = makeHarness();

    await request(harness.app).get('/api/v1/events').expect(401);
    await request(harness.app).get(`/api/v1/events/${harness.event.id}`).expect(401);
  });

  it('valide les filtres, passe les valeurs typées et renvoie le curseur de pagination', async () => {
    const harness = makeHarness();
    const before = new ObjectId().toHexString();
    const importId = new ObjectId().toHexString();
    const from = '2026-09-25T00:00:00Z';
    const to = '2026-09-25T23:59:59Z';

    const response = await request(harness.app)
      .get('/api/v1/events')
      .query({
        limit: '7', before, profile: 'network-flow-v1', kind: 'network_flow', importId,
        protocol: 'tcp', severity: 'high', eventType: 'authentication_failure',
        sourceIp: '192.0.2.10', destinationIp: '198.51.100.20', from, to,
      })
      .set('X-Test-Role', 'analyst')
      .expect(200);

    expect(response.body.nextCursor).toBeNull();
    const options = vi.mocked(harness.events.list).mock.calls[0]?.[0];
    expect(options).toMatchObject({
      limit: 7,
      before: new ObjectId(before),
      filters: {
        profile: 'network-flow-v1',
        kind: 'network_flow',
        importId: new ObjectId(importId),
        protocol: 'tcp',
        severity: 'high',
        eventType: 'authentication_failure',
        sourceIp: '192.0.2.10',
        destinationIp: '198.51.100.20',
        from: new Date(from),
        to: new Date(to),
      },
    });
  });

  it('refuse les paramètres hors limites, incohérents ou inconnus', async () => {
    const harness = makeHarness();
    const invalidQueries = [
      '?limit=51',
      '?before=not-an-object-id',
      '?profile=network-flow-v1&kind=security_event',
      '?from=2026-09-26T00%3A00%3A00Z&to=2026-09-25T00%3A00%3A00Z',
      '?sourceIp=not-an-ip',
      '?filter%5B%24ne%5D=x',
      '?profile%5B%24ne%5D=x',
    ];

    for (const query of invalidQueries) {
      await request(harness.app)
        .get(`/api/v1/events${query}`)
        .set('X-Test-Role', 'viewer')
        .expect(400);
    }
    expect(harness.events.list).not.toHaveBeenCalled();
  });

  it('distingue un identifiant mal formé d’un événement absent', async () => {
    const harness = makeHarness();

    const invalidId = await request(harness.app)
      .get('/api/v1/events/not-an-object-id')
      .set('X-Test-Role', 'viewer')
      .expect(400);
    expect(invalidId.body.error.code).toBe('INVALID_EVENT_ID');

    const missingId = new ObjectId().toHexString();
    const missing = await request(harness.app)
      .get(`/api/v1/events/${missingId}`)
      .set('X-Test-Role', 'viewer')
      .expect(404);
    expect(missing.body.error.code).toBe('EVENT_NOT_FOUND');
  });
});
