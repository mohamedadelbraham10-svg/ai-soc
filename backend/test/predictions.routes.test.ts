import expressSession from 'express-session';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { AppConfig } from '../src/config/env.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { EventDto, EventsStore } from '../src/modules/events/events.types.js';
import type { PredictionDto, PredictionsStore } from '../src/modules/predictions/predictions.types.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'prediction-route-test-password';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const predictionId = new ObjectId('66f2a4b8c123456789012345');
const eventId = new ObjectId('66f2a4b8c123456789012346');
const importId = new ObjectId('66f2a4b8c123456789012347');
const triggeredBy = new ObjectId('66f2a4b8c123456789012348');
const prediction: PredictionDto = {
  id: predictionId.toHexString(),
  eventId: eventId.toHexString(),
  importId: importId.toHexString(),
  model: 'isolation-forest-v1',
  modelVersion: 'v1',
  preprocessingVersion: 'ai-soc-flow-v1',
  modelSha256: null,
  result: { anomaly: true, score: 0.7, threshold: 0.5 },
  createdAt: '2026-10-01T12:00:00.000Z',
  triggeredBy: triggeredBy.toHexString(),
};

let passwordHash: string;

function makeUser(role: UserRole): UserDocument {
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}@example.test`,
    displayName: role,
    passwordHash,
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeHarness() {
  const usersByRole = new Map<UserRole, UserDocument>(
    (['admin', 'analyst', 'viewer'] as const).map((role) => [role, makeUser(role)]),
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
  const listCalls: Parameters<PredictionsStore['list']>[0][] = [];
  let deleted = false;
  const predictions: PredictionsStore = {
    ensureIndexes: async () => undefined,
    create: async () => prediction,
    findLatestByEventId: async () => prediction,
    hasDeletedForEvent: async () => false,
    createIdempotently: async () => ({ status: 'existing' as const, prediction }),
    list: async (options) => {
      listCalls.push(options);
      return deleted
        ? { items: [], nextCursor: null }
        : { items: [prediction], nextCursor: '2026-10-01T12:00:00.000Z~66f2a4b8c123456789012345' };
    },
    findById: async (id) => !deleted && id.equals(predictionId) ? prediction : null,
    softDelete: async (id) => {
      if (!id.equals(predictionId)) return null;
      deleted = true;
      return prediction;
    },
  };
  const event: EventDto = {
    id: eventId.toHexString(), importId: importId.toHexString(), recordNumber: 1,
    profile: 'network-flow-v1', kind: 'network_flow', observedAt: prediction.createdAt,
    ingestedAt: prediction.createdAt,
  };
  const events: EventsStore = {
    list: async () => ({ events: [], nextCursor: null }),
    findById: async () => event,
  };
  const config: AppConfig = {
    nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test',
    frontendOrigin, sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
    sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough', isProduction: false,
  };
  const app = createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db,
    imports: {} as ImportsRepository,
    users, events, predictions, sessionStore: new expressSession.MemoryStore(), config,
  });
  return { app, listCalls };
}

async function loginAs(app: ReturnType<typeof makeHarness>['app'], role: UserRole) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrfHeaders).send({
    email: `${role}@example.test`, password,
  }).expect(200);
  return agent;
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

describe('GET /api/v1/predictions', () => {
  it.each(['admin', 'analyst', 'viewer'] as const)('permet la consultation à %s', async (role) => {
    const { app } = makeHarness();
    const agent = await loginAs(app, role);
    const response = await agent.get('/api/v1/predictions').expect(200);
    expect(response.body.items).toEqual([prediction]);
    expect(response.body.nextCursor).toContain('~');
  });

  it('exige une authentification', async () => {
    const { app } = makeHarness();
    await request(app).get('/api/v1/predictions').expect(401);
  });

  it('transmet uniquement les filtres autorisés et décode le curseur', async () => {
    const { app, listCalls } = makeHarness();
    const agent = await loginAs(app, 'analyst');
    const before = '2026-10-01T12:00:00.000Z~66f2a4b8c123456789012345';
    await agent.get('/api/v1/predictions').query({
      limit: 5, before, eventId: eventId.toHexString(), importId: importId.toHexString(),
      anomaly: 'true', from: '2026-10-01T00:00:00.000Z', to: '2026-10-02T00:00:00.000Z',
    }).expect(200);
    expect(listCalls[0]).toMatchObject({
      limit: 5,
      filters: { eventId, importId, anomaly: true },
      before: { createdAt: new Date('2026-10-01T12:00:00.000Z'), id: predictionId },
    });
    expect(listCalls[0]?.filters.from).toEqual(new Date('2026-10-01T00:00:00.000Z'));
  });

  it('rejette les filtres Mongo arbitraires et les dates inversées', async () => {
    const { app, listCalls } = makeHarness();
    const agent = await loginAs(app, 'viewer');
    await agent.get('/api/v1/predictions?filter%5B%24where%5D=return%20true').expect(400);
    await agent.get('/api/v1/predictions?anomaly%5B%24ne%5D=true').expect(400);
    await agent.get('/api/v1/predictions').query({ from: '2026-10-02T00:00:00.000Z', to: '2026-10-01T00:00:00.000Z' }).expect(400);
    expect(listCalls).toHaveLength(0);
  });
});

describe('GET /api/v1/predictions/:predictionId', () => {
  it('retourne une prédiction existante ou 404', async () => {
    const { app } = makeHarness();
    const agent = await loginAs(app, 'viewer');
    const found = await agent.get(`/api/v1/predictions/${prediction.id}`).expect(200);
    expect(found.body.prediction).toEqual(prediction);
    const missing = await agent.get(`/api/v1/predictions/${new ObjectId().toHexString()}`).expect(404);
    expect(missing.body.error.code).toBe('PREDICTION_NOT_FOUND');
  });

  it('renvoie 400 pour un ObjectId invalide et 401 sans session', async () => {
    const { app } = makeHarness();
    const agent = await loginAs(app, 'analyst');
    const invalid = await agent.get('/api/v1/predictions/not-an-object-id').expect(400);
    expect(invalid.body.error.code).toBe('INVALID_PREDICTION_ID');
    await request(app).get(`/api/v1/predictions/${prediction.id}`).expect(401);
  });
});

describe('DELETE /api/v1/predictions/:predictionId', () => {
  it('supprime logiquement une prédiction pour un admin', async () => {
    const { app } = makeHarness();
    const admin = await loginAs(app, 'admin');
    const response = await admin.delete(`/api/v1/predictions/${prediction.id}`)
      .set(csrfHeaders)
      .expect(200);
    expect(response.body).toMatchObject({ deleted: true, prediction });
    await admin.get('/api/v1/predictions').expect(200).expect((result) => {
      expect(result.body.items).toEqual([]);
    });
    await admin.get(`/api/v1/predictions/${prediction.id}`).expect(404);
  });

  it('refuse analyst et viewer', async () => {
    for (const role of ['analyst', 'viewer'] as const) {
      const { app } = makeHarness();
      const agent = await loginAs(app, role);
      await agent.delete(`/api/v1/predictions/${prediction.id}`)
        .set(csrfHeaders)
        .expect(403);
    }
  });

  it('exige une session et valide l’identifiant', async () => {
    const { app } = makeHarness();
    await request(app).delete(`/api/v1/predictions/${prediction.id}`)
      .set(csrfHeaders)
      .expect(401);
    const admin = await loginAs(app, 'admin');
    await admin.delete('/api/v1/predictions/not-an-object-id')
      .set(csrfHeaders)
      .expect(400);
  });

  it('retourne 404 pour une prédiction inexistante', async () => {
    const { app } = makeHarness();
    const admin = await loginAs(app, 'admin');
    await admin.delete(`/api/v1/predictions/${new ObjectId().toHexString()}`)
      .set(csrfHeaders)
      .expect(404);
  });
});
