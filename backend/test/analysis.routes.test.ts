import expressSession from 'express-session';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { AppConfig } from '../src/config/env.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import type { EventDto, EventsStore } from '../src/modules/events/events.types.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import { ML_PREDICT_URL, MlApiClient } from '../src/modules/analysis/ml-api.client.js';
import type { PredictionDto, PredictionsStore } from '../src/modules/predictions/predictions.types.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'analysis-route-test-password';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const eventId = new ObjectId('66f2a4b8c123456789012345');
const importId = new ObjectId('66f2a4b8c123456789012300');
const validRequest = { eventId: eventId.toHexString() };
const mlResponse = {
  contract: 'ai-soc-flow-v1',
  model: 'isolation-forest-v1',
  prediction: { anomaly: false, score: 0.1234, threshold: 0.5678 },
};
const networkEvent: EventDto = {
  id: eventId.toHexString(),
  importId: importId.toHexString(),
  recordNumber: 3,
  profile: 'network-flow-v1',
  kind: 'network_flow',
  observedAt: '2026-09-25T10:00:00.000Z',
  ingestedAt: '2026-09-25T10:01:00.000Z',
  source: { ip: '192.0.2.10', port: 443 },
  destination: { ip: '198.51.100.20', port: 52341 },
  protocol: 'tcp',
  flow: { bytes: 12_500, packets: 80, durationMs: 1_500 },
};

let passwordHash: string;

function makeUser(role: UserRole, hash: string): UserDocument {
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}@example.test`,
    displayName: role,
    passwordHash: hash,
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeHarness(options: {
  upstreamResponse?: () => Response;
  event?: EventDto | null;
  failInsert?: boolean;
} = {}) {
  const usersByRole = new Map<UserRole, UserDocument>(
    (['admin', 'analyst', 'viewer'] as const).map((role) => [role, makeUser(role, passwordHash)]),
  );
  const users: UserStore = {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => [...usersByRole.values()].find((user) => user.emailNormalized === email) ?? null,
    findById: async (id) => [...usersByRole.values()].find((user) => user._id.toHexString() === id) ?? null,
    create: async () => { throw new Error('not used'); },
    touchLastLogin: async () => undefined,
    count: async () => usersByRole.size,
    countAdmins: async () => 1,
  };
  const events: EventsStore = {
    list: async () => ({ events: [], nextCursor: null }),
    findById: async (id) => id.equals(eventId) ? (options.event === undefined ? networkEvent : options.event) : null,
  };
  const created: Array<Parameters<PredictionsStore['create']>[0]> = [];
  const predictions: PredictionsStore = {
    ensureIndexes: async () => undefined,
    create: async (input) => {
      if (options.failInsert) throw new Error('MongoDB unavailable');
      created.push(input);
      return {
        id: new ObjectId().toHexString(),
        eventId: input.eventId.toHexString(),
        importId: input.importId.toHexString(),
        model: input.model,
        modelVersion: input.modelVersion,
        preprocessingVersion: input.preprocessingVersion,
        result: input.result,
        createdAt: input.createdAt.toISOString(),
        triggeredBy: input.triggeredBy.toHexString(),
      } satisfies PredictionDto;
    },
    list: async () => ({ items: [], nextCursor: null }),
    findById: async () => null,
  };
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return options.upstreamResponse?.() ?? new Response(JSON.stringify(mlResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const config: AppConfig = {
    nodeEnv: 'test',
    port: 3000,
    mongoUri: 'mongodb://127.0.0.1:27017',
    mongoDb: 'ai_soc_test',
    frontendOrigin,
    sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
    sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough',
    isProduction: false,
  };
  const app = createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db,
    imports: {} as ImportsRepository,
    events,
    predictions,
    users,
    sessionStore: new expressSession.MemoryStore(),
    config,
    analysisClient: new MlApiClient(fetchImpl),
  });

  return { app, requests, created, usersByRole };
}

async function loginAs(app: ReturnType<typeof makeHarness>['app'], role: UserRole) {
  const agent = request.agent(app);
  await agent
    .post('/api/v1/auth/login')
    .set(csrfHeaders)
    .send({ email: `${role}@example.test`, password })
    .expect(200);
  return agent;
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

describe('POST /api/v1/analysis', () => {
  it.each(['admin', 'analyst'] as const)('persiste une analyse du flux par %s', async (role) => {
    const { app, requests, created, usersByRole } = makeHarness();
    const agent = await loginAs(app, role);

    const response = await agent.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);

    expect(response.body.prediction).toMatchObject({
      eventId: eventId.toHexString(),
      importId: importId.toHexString(),
      model: 'isolation-forest-v1',
      modelVersion: 'v1',
      preprocessingVersion: 'ai-soc-flow-v1',
      result: mlResponse.prediction,
    });
    expect(response.body.prediction.id).toMatch(/^[a-f\d]{24}$/i);
    expect(response.body.prediction.createdAt).toEqual(expect.any(String));
    expect(response.body.prediction.triggeredBy).toBe(usersByRole.get(role)?._id.toHexString());
    expect(created).toHaveLength(1);
    expect(created[0]?.eventId).toEqual(eventId);
    expect(created[0]?.triggeredBy).toEqual(usersByRole.get(role)?._id);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(ML_PREDICT_URL);
    expect(requests[0]?.init?.method).toBe('POST');
    const sent = JSON.parse(String(requests[0]?.init?.body)) as {
      contract: string;
      features: Record<string, unknown>;
    };
    expect(sent).toEqual({
      contract: 'ai-soc-flow-v1',
      features: {
        source_port: 443,
        destination_port: 52_341,
        bytes: 12_500,
        packets: 80,
        duration_ms: 1_500,
        protocol: 'tcp',
      },
    });
    expect(JSON.stringify(sent)).not.toContain('192.0.2.10');
  });

  it('exige une session et interdit au viewer de lancer une analyse', async () => {
    const { app, requests, created } = makeHarness();
    await request(app).post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(401);
    const viewer = await loginAs(app, 'viewer');
    await viewer.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(403);
    expect(requests).toHaveLength(0);
    expect(created).toHaveLength(0);
  });

  it('valide le corps, vérifie l’événement et refuse les événements non analysables', async () => {
    const { app, requests, created } = makeHarness();
    const agent = await loginAs(app, 'analyst');

    await agent.post('/api/v1/analysis').set(csrfHeaders).send({ ...validRequest, extra: true }).expect(400);
    await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: 'invalid' }).expect(400);
    const missing = await agent.post('/api/v1/analysis').set(csrfHeaders).send({ eventId: new ObjectId().toHexString() }).expect(404);
    expect(missing.body.error.code).toBe('EVENT_NOT_FOUND');
    expect(requests).toHaveLength(0);
    expect(created).toHaveLength(0);

    const securityEvent = { ...networkEvent, profile: 'security-event-v1' as const, kind: 'security_event' as const };
    const securityHarness = makeHarness({ event: securityEvent });
    const securityAgent = await loginAs(securityHarness.app, 'admin');
    const rejected = await securityAgent.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(422);
    expect(rejected.body.error.code).toBe('EVENT_NOT_ANALYZABLE');
    expect(securityHarness.requests).toHaveLength(0);
    expect(securityHarness.created).toHaveLength(0);
  });

  it('ne crée aucune prédiction si FastAPI échoue ou renvoie un résultat invalide', async () => {
    const failedHarness = makeHarness({ upstreamResponse: () => new Response(null, { status: 503 }) });
    const failedAgent = await loginAs(failedHarness.app, 'admin');
    const unavailable = await failedAgent.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(503);
    expect(unavailable.body.error.code).toBe('ML_SERVICE_UNAVAILABLE');
    expect(failedHarness.created).toHaveLength(0);

    const invalidHarness = makeHarness({ upstreamResponse: () => new Response('{"invalid":true}', { status: 200 }) });
    const invalidAgent = await loginAs(invalidHarness.app, 'analyst');
    await invalidAgent.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(503);
    expect(invalidHarness.created).toHaveLength(0);
  });

  it('retourne une erreur explicite si MongoDB échoue après la prédiction ML', async () => {
    const { app, created } = makeHarness({ failInsert: true });
    const agent = await loginAs(app, 'admin');
    const response = await agent.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(500);
    expect(response.body.error.code).toBe('PREDICTION_PERSISTENCE_FAILED');
    expect(response.body.error.message).toContain('n’a pas pu être enregistrée');
    expect(created).toHaveLength(0);
  });
});
