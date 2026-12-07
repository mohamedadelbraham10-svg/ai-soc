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
import type { AlertsStore } from '../src/modules/alerts/alerts.types.js';
import type {
  AnalysisReservationStatus,
  AnalysisReservationsStore,
  PublishedAnalysisResult,
} from '../src/modules/analysis/analysis-reservations.types.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'analysis-route-test-password';
const csrfHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const eventId = new ObjectId('66f2a4b8c123456789012345');
const importId = new ObjectId('66f2a4b8c123456789012300');
const validRequest = { eventId: eventId.toHexString() };
const mlResponse = {
  contract: 'ai-soc-flow-v1',
  model: 'isolation-forest-v1',
  ...testModelIdentity,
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
  upstreamResponse?: (callNumber: number) => Response;
  event?: EventDto | null;
  additionalEvents?: EventDto[];
  failInsert?: boolean;
  failAlertCreation?: number;
  predictionGate?: Promise<void>;
  predictionGateByCall?: (callNumber: number) => Promise<void>;
  failFirstMaterialization?: boolean;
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
    findById: async (id) => {
      const candidates = [
        ...(options.event === undefined ? [networkEvent] : options.event ? [options.event] : []),
        ...(options.additionalEvents ?? []),
      ];
      return candidates.find((candidate) => candidate.id === id.toHexString()) ?? null;
    },
  };
  const created: Array<Parameters<PredictionsStore['create']>[0]> = [];
  const predictionsByEvent = new Map<string, PredictionDto>();
  const deletedEvents = new Set<string>();
  const reservationsByEvent = new Map<string, {
    status: AnalysisReservationStatus;
    leaseToken: string;
    generation: number;
    publishedResult: PublishedAnalysisResult | null;
    expired: boolean;
  }>();
  let nextLeaseToken = 0;
  const analysisReservations: AnalysisReservationsStore = {
    ensureIndexes: async () => undefined,
    acquire: async (id) => {
      const key = id.toHexString();
      const current = reservationsByEvent.get(key);
      if ((current?.status === 'running' && !current.expired) || current?.status === 'completed') {
        return {
          acquired: false,
          status: current.status,
          generation: current.generation,
          publishedResult: current.publishedResult,
        };
      }
      const leaseToken = `lease-${++nextLeaseToken}`;
      const generation = (current?.generation ?? 0) + 1;
      const publishedResult = current?.publishedResult ?? null;
      reservationsByEvent.set(key, {
        status: 'running',
        leaseToken,
        generation,
        publishedResult,
        expired: false,
      });
      return { acquired: true, leaseToken, generation, publishedResult };
    },
    find: async (id) => {
      const current = reservationsByEvent.get(id.toHexString());
      return current ? {
        status: current.status,
        generation: current.generation,
        publishedResult: current.publishedResult,
      } : null;
    },
    publish: async (id, leaseToken, generation, result) => {
      const current = reservationsByEvent.get(id.toHexString());
      if (current?.leaseToken !== leaseToken
        || current.generation !== generation
        || current.status !== 'running'
        || current.expired
        || current.publishedResult) return null;
      current.publishedResult = result;
      return result;
    },
    renew: async (id, leaseToken, generation) => {
      const current = reservationsByEvent.get(id.toHexString());
      return current?.leaseToken === leaseToken
        && current.generation === generation
        && current.status === 'running'
        && !current.expired;
    },
    complete: async (id, leaseToken, generation) => {
      const current = reservationsByEvent.get(id.toHexString());
      if (current?.leaseToken !== leaseToken
        || current.generation !== generation
        || current.status !== 'running'
        || current.expired) return false;
      current.status = 'completed';
      return true;
    },
    reconcileMaterialized: async (id, generation, result) => {
      const current = reservationsByEvent.get(id.toHexString());
      if (!current
        || current.generation !== generation
        || !current.publishedResult
        || current.publishedResult !== result) return false;
      current.status = 'completed';
      return true;
    },
    fail: async (id, leaseToken, generation) => {
      const current = reservationsByEvent.get(id.toHexString());
      if (current?.leaseToken !== leaseToken
        || current.generation !== generation
        || current.status !== 'running'
        || current.expired) {
        return false;
      }
      current.status = 'failed';
      return true;
    },
  };
  let firstMaterializationFailed = false;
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
        modelSha256: input.modelSha256 ?? null,
        result: input.result,
        createdAt: input.createdAt.toISOString(),
        triggeredBy: input.triggeredBy.toHexString(),
      } satisfies PredictionDto;
    },
    findLatestByEventId: async (id) => predictionsByEvent.get(id.toHexString()) ?? null,
    hasDeletedForEvent: async (id) => deletedEvents.has(id.toHexString()),
    createIdempotently: async (input) => {
      if (options.failInsert) throw new Error('MongoDB unavailable');
      if (options.failFirstMaterialization && !firstMaterializationFailed) {
        firstMaterializationFailed = true;
        throw new Error('Simulated process interruption after result publication');
      }
      const key = input.eventId.toHexString();
      // Même sémantique que l'index unique : une prédiction supprimée occupe toujours l'événement.
      if (deletedEvents.has(key)) return { status: 'deleted' as const };
      const previous = predictionsByEvent.get(key);
      if (previous) return { status: 'existing' as const, prediction: previous };
      created.push(input);
      const prediction: PredictionDto = {
        id: new ObjectId().toHexString(),
        eventId: key,
        importId: input.importId.toHexString(),
        model: input.model,
        modelVersion: input.modelVersion,
        preprocessingVersion: input.preprocessingVersion,
        modelSha256: input.modelSha256 ?? null,
        result: input.result,
        createdAt: input.createdAt.toISOString(),
        triggeredBy: input.triggeredBy.toHexString(),
      };
      predictionsByEvent.set(key, prediction);
      return { status: 'created' as const, prediction };
    },
    list: async () => ({ items: [], nextCursor: null }),
    findById: async () => null,
    softDelete: async (id) => {
      for (const [key, prediction] of predictionsByEvent) {
        if (prediction.id !== id.toHexString()) continue;
        predictionsByEvent.delete(key);
        deletedEvents.add(key);
        return prediction;
      }
      return null;
    },
  };
  const alertCreations: unknown[] = [];
  const alertsByPrediction = new Map<string, NonNullable<Awaited<ReturnType<AlertsStore['createFromPrediction']>>>>();
  const alerts: AlertsStore = {
    ensureIndexes: async () => undefined,
    createFromPrediction: async (input) => {
      alertCreations.push(input);
      if (options.failAlertCreation && alertCreations.length <= options.failAlertCreation) {
        throw new Error('MongoDB unavailable');
      }
      if (!input.anomaly) return null;
      const existing = alertsByPrediction.get(input.id.toHexString());
      if (existing) return existing;
      const alert = {
        id: new ObjectId().toHexString(),
        predictionId: input.id.toHexString(),
        eventId: input.eventId.toHexString(),
        title: 'Signal d’anomalie réseau',
        description: 'Signal atypique.',
        score: input.score,
        threshold: input.threshold,
        priority: 'high',
        status: 'open',
        assignedTo: null,
        assignedBy: null,
        assignedAt: null,
        createdAt: input.createdAt.toISOString(),
        updatedAt: input.createdAt.toISOString(),
        resolvedAt: null,
      } as const;
      alertsByPrediction.set(input.id.toHexString(), alert);
      return alert;
    },
    list: async () => ({ items: [], page: 1, limit: 20, total: 0, totalPages: 0 }),
    findById: async () => null,
    getStats: async () => ({ total: 0, byStatus: { open: 0, investigating: 0, resolved: 0 }, byPriority: { low: 0, medium: 0, high: 0, critical: 0 } }),
    getHistory: async () => null,
    updateStatus: async () => null,
    assign: async () => null,
    addComment: async () => null,
    reopen: async () => null,
    isAssignableAnalyst: async () => false,
    listAssignees: async () => [],
  };
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    const callNumber = requests.length;
    await options.predictionGateByCall?.(callNumber);
    await options.predictionGate;
    return options.upstreamResponse?.(callNumber) ?? new Response(JSON.stringify(mlResponse), {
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
    // Mission 22 : l'analyse lit l'état de l'import ; null = événement sans document d'import (analysable).
    imports: { findById: async () => null } as unknown as ImportsRepository,
    events,
    predictions,
    analysisReservations,
    alerts,
    users,
    sessionStore: new expressSession.MemoryStore(),
    config,
    analysisClient: new MlApiClient(fetchImpl),
  });

  return {
    app,
    requests,
    created,
    usersByRole,
    alertCreations,
    predictionsByEvent,
    predictions,
    alertsByPrediction,
    analysisReservations,
    /** Simule une suppression logique concurrente, invisible du contrôle préalable. */
    markDeletedSilently: (id: ObjectId) => {
      predictionsByEvent.delete(id.toHexString());
      deletedEvents.add(id.toHexString());
    },
    reservationStatus: (id: ObjectId) => reservationsByEvent.get(id.toHexString())?.status,
    expireReservation: (id: ObjectId) => {
      const current = reservationsByEvent.get(id.toHexString());
      if (current) current.expired = true;
    },
  };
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
    const { app, requests, created, usersByRole, alertCreations } = makeHarness();
    const agent = await loginAs(app, role);

    const response = await agent.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);

    expect(response.body.prediction).toMatchObject({
      eventId: eventId.toHexString(),
      importId: importId.toHexString(),
      model: 'isolation-forest-v1',
      modelVersion: 'v1',
      preprocessingVersion: 'ai-soc-flow-v1',
      // Mission 25B : l'empreinte de l'artefact renvoyée par FastAPI est conservée telle quelle.
      modelSha256: testModelIdentity.model_sha256,
      result: mlResponse.prediction,
    });
    expect(created[0]?.modelSha256).toBe(testModelIdentity.model_sha256);
    expect(created[0]?.modelVersion).toBe(testModelIdentity.model_version);
    expect(response.body.prediction.id).toMatch(/^[a-f\d]{24}$/i);
    expect(response.body.prediction.createdAt).toEqual(expect.any(String));
    expect(response.body.prediction.triggeredBy).toBe(usersByRole.get(role)?._id.toHexString());
    expect(created).toHaveLength(1);
    expect(created[0]?.eventId).toEqual(eventId);
    expect(created[0]?.triggeredBy).toEqual(usersByRole.get(role)?._id);
    expect(response.body.alert).toBeNull();
    expect(alertCreations).toHaveLength(0);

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

  it('crée une alerte uniquement après avoir persisté une prédiction anormale', async () => {
    const anomalousResponse = {
      ...mlResponse,
      prediction: { anomaly: true, score: 0.8, threshold: 0.5 },
    };
    const { app, created, alertCreations } = makeHarness({
      upstreamResponse: () => new Response(JSON.stringify(anomalousResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const analyst = await loginAs(app, 'analyst');

    const response = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);

    expect(created).toHaveLength(1);
    expect(alertCreations).toHaveLength(1);
    expect(alertCreations[0]).toMatchObject({
      id: new ObjectId(response.body.prediction.id),
      eventId,
      anomaly: true,
      triggeredByName: 'analyst',
      score: 0.8,
      threshold: 0.5,
    });
    expect(response.body.alert).toMatchObject({
      predictionId: response.body.prediction.id,
      priority: 'high',
      status: 'open',
    });
  });

  it('réutilise la même prédiction et la même alerte pour deux appels successifs au même événement', async () => {
    const anomalousResponse = {
      ...mlResponse,
      prediction: { anomaly: true, score: 0.8, threshold: 0.5 },
    };
    const { app, requests, created, alertCreations } = makeHarness({
      upstreamResponse: () => new Response(JSON.stringify(anomalousResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const analyst = await loginAs(app, 'analyst');

    const first = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);
    const second = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(200);

    expect(second.body.prediction.id).toBe(first.body.prediction.id);
    expect(second.body.alert.id).toBe(first.body.alert.id);
    expect(requests).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(alertCreations).toHaveLength(2);
  });

  it('refuse en 409 la ré-analyse d’un événement dont la prédiction a été supprimée, sans ML ni nouvelle alerte', async () => {
    const anomalousResponse = {
      ...mlResponse,
      prediction: { anomaly: true, score: 0.8, threshold: 0.5 },
    };
    const { app, requests, created, alertCreations, alertsByPrediction, predictions, predictionsByEvent } = makeHarness({
      upstreamResponse: () => new Response(JSON.stringify(anomalousResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const analyst = await loginAs(app, 'analyst');

    const first = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);
    expect(first.body.alert).not.toBeNull();
    await predictions.softDelete(new ObjectId(first.body.prediction.id), new ObjectId());
    expect(predictionsByEvent.has(eventId.toHexString())).toBe(false);

    const retry = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(409);

    expect(retry.body.error.code).toBe('PREDICTION_DELETED');
    expect(retry.body.error.message).toEqual(expect.any(String));
    expect(requests).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(predictionsByEvent.has(eventId.toHexString())).toBe(false);
    expect(alertCreations).toHaveLength(1);
    expect(alertsByPrediction.size).toBe(1);
  });

  it('traite le résultat deleted pendant la reprise : 409, réservation libérée en failed, aucune alerte', async () => {
    const anomalous = { ...mlResponse, prediction: { anomaly: true, score: 0.8, threshold: 0.5 } };
    const harness = makeHarness({
      failFirstMaterialization: true,
      upstreamResponse: () => new Response(JSON.stringify(anomalous), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const analyst = await loginAs(harness.app, 'analyst');

    await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(500);
    expect(harness.reservationStatus(eventId)).toBe('failed');
    // Suppression concurrente survenue après le contrôle préalable (optimisation non atomique) :
    // seule la matérialisation peut la détecter.
    harness.markDeletedSilently(eventId);
    const realCheck = harness.predictions.hasDeletedForEvent;
    harness.predictions.hasDeletedForEvent = vi.fn().mockResolvedValueOnce(false).mockImplementation(realCheck);

    const retry = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(409);

    expect(retry.body.error.code).toBe('PREDICTION_DELETED');
    expect(harness.reservationStatus(eventId)).toBe('failed');
    expect(harness.requests).toHaveLength(1);
    expect(harness.created).toHaveLength(0);
    expect(harness.alertCreations).toHaveLength(0);
    const again = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(409);
    expect(again.body.error.code).toBe('PREDICTION_DELETED');
    expect(harness.requests).toHaveLength(1);
  });

  it('traite le résultat deleted d’une réservation completed sans bail : 409 et réservation inchangée', async () => {
    const anomalous = { ...mlResponse, prediction: { anomaly: true, score: 0.8, threshold: 0.5 } };
    const harness = makeHarness({
      upstreamResponse: () => new Response(JSON.stringify(anomalous), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const analyst = await loginAs(harness.app, 'analyst');
    await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);
    expect(harness.reservationStatus(eventId)).toBe('completed');
    harness.markDeletedSilently(eventId);
    const realCheck = harness.predictions.hasDeletedForEvent;
    harness.predictions.hasDeletedForEvent = vi.fn().mockResolvedValueOnce(false).mockImplementation(realCheck);

    const retry = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(409);

    expect(retry.body.error.code).toBe('PREDICTION_DELETED');
    expect(harness.reservationStatus(eventId)).toBe('completed');
    expect(harness.requests).toHaveLength(1);
    expect(harness.created).toHaveLength(1);
    expect(harness.alertCreations).toHaveLength(1);
  });

  it('ne masque pas un bail perdu : deleted + fail() refusé donne 409 ANALYSIS_IN_PROGRESS', async () => {
    const harness = makeHarness();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    harness.predictions.createIdempotently = async () => {
      harness.expireReservation(eventId);
      return { status: 'deleted' as const };
    };
    const analyst = await loginAs(harness.app, 'analyst');

    const response = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(409);

    expect(response.body.error.code).toBe('ANALYSIS_IN_PROGRESS');
    expect(response.headers['retry-after']).toBe('1');
    expect(harness.reservationStatus(eventId)).toBe('running');
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('Réservation non libérée'));
    expect(harness.alertCreations).toHaveLength(0);
    consoleError.mockRestore();
  });

  it('propage une erreur de fail() après un résultat deleted au lieu de la masquer', async () => {
    const harness = makeHarness();
    harness.predictions.createIdempotently = async () => ({ status: 'deleted' as const });
    harness.analysisReservations.fail = async () => {
      throw new Error('MongoDB unavailable during release');
    };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const analyst = await loginAs(harness.app, 'analyst');

    const response = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(500);

    expect(response.body.error?.code).not.toBe('PREDICTION_DELETED');
    expect(harness.alertCreations).toHaveLength(0);
    consoleError.mockRestore();
  });

  it('ne crée qu’une prédiction lors de deux analyses concurrentes du même événement', async () => {
    const anomalousResponse = {
      ...mlResponse,
      prediction: { anomaly: true, score: 0.8, threshold: 0.5 },
    };
    let releasePrediction!: () => void;
    const predictionGate = new Promise<void>((resolve) => { releasePrediction = resolve; });
    const { app, requests, created, alertCreations } = makeHarness({
      upstreamResponse: () => new Response(JSON.stringify(anomalousResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
      predictionGate,
    });
    const analyst = await loginAs(app, 'analyst');
    const secondAnalyst = await loginAs(app, 'analyst');
    const firstPromise = analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).then((response) => response);
    const secondPromise = secondAnalyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).then((response) => response);
    for (let attempt = 0; attempt < 200 && requests.length < 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    releasePrediction();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    expect([200, 201, 409]).toContain(first.status);
    expect([200, 201, 409]).toContain(second.status);
    if (first.status !== 409 && second.status !== 409) {
      expect(first.body.prediction.id).toBe(second.body.prediction.id);
    }
    expect(requests).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(alertCreations.length).toBeLessThanOrEqual(2);
  });

  it('permet deux inférences concurrentes pour des événements distincts', async () => {
    const secondEventId = new ObjectId('66f2a4b8c123456789012398');
    let releasePrediction!: () => void;
    const predictionGate = new Promise<void>((resolve) => { releasePrediction = resolve; });
    const { app, requests, created } = makeHarness({
      additionalEvents: [{ ...networkEvent, id: secondEventId.toHexString() }],
      predictionGate,
    });
    const analyst = await loginAs(app, 'analyst');
    const secondAnalyst = await loginAs(app, 'analyst');
    const firstPromise = analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest);
    const secondPromise = secondAnalyst.post('/api/v1/analysis').set(csrfHeaders)
      .send({ eventId: secondEventId.toHexString() });
    for (let attempt = 0; attempt < 200 && requests.length < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    releasePrediction();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(requests).toHaveLength(2);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(created).toHaveLength(2);
  });

  it('reprend une inférence après un échec du service ML', async () => {
    let failed = false;
    const { app, requests, created } = makeHarness({
      upstreamResponse: () => {
        if (!failed) {
          failed = true;
          return new Response(null, { status: 503 });
        }
        return new Response(JSON.stringify(mlResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const analyst = await loginAs(app, 'analyst');

    await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(503);
    const retry = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);

    expect(retry.body.prediction).toBeDefined();
    expect(requests).toHaveLength(2);
    expect(created).toHaveLength(1);
  });

  it('refuse le résultat d’un ancien worker après la reprise du bail et conserve celui du nouveau', async () => {
    let releaseOldWorker!: () => void;
    const oldWorkerGate = new Promise<void>((resolve) => { releaseOldWorker = resolve; });
    const oldResult = {
      ...mlResponse,
      prediction: { anomaly: false, score: 0.2, threshold: 0.5 },
    };
    const newResult = {
      ...mlResponse,
      prediction: { anomaly: true, score: 0.9, threshold: 0.5 },
    };
    const { app, requests, created, predictionsByEvent, expireReservation, alertCreations } = makeHarness({
      predictionGateByCall: async (callNumber) => {
        if (callNumber === 1) await oldWorkerGate;
      },
      upstreamResponse: (callNumber) => (callNumber === 1
        ? new Response(JSON.stringify(oldResult), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify(newResult), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    });
    const oldWorkerAgent = await loginAs(app, 'analyst');
    const newWorkerAgent = await loginAs(app, 'admin');
    const oldWorkerPromise = oldWorkerAgent.post('/api/v1/analysis')
      .set(csrfHeaders).send(validRequest).then((response) => response);
    for (let attempt = 0; attempt < 200 && requests.length < 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expireReservation(eventId);

    const newWorker = await newWorkerAgent.post('/api/v1/analysis')
      .set(csrfHeaders).send(validRequest).expect(201);
    releaseOldWorker();
    const oldWorker = await oldWorkerPromise;

    expect(oldWorker.status).toBe(409);
    expect(requests).toHaveLength(2);
    expect(created).toHaveLength(1);
    expect(newWorker.body.prediction.result).toEqual(newResult.prediction);
    expect(predictionsByEvent.get(eventId.toHexString())?.result).toEqual(newResult.prediction);
    expect(alertCreations).toHaveLength(1);
  });

  it('matérialise une publication conservée après un échec sans refaire l’inférence', async () => {
    const { app, requests, created, predictionsByEvent } = makeHarness({ failFirstMaterialization: true });
    const analyst = await loginAs(app, 'analyst');

    await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(500);
    expect(predictionsByEvent.has(eventId.toHexString())).toBe(false);
    const retry = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);

    expect(requests).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(retry.body.prediction.result).toEqual(mlResponse.prediction);
    expect(predictionsByEvent.get(eventId.toHexString())?.result).toEqual(mlResponse.prediction);
  });

  it('retente la création de l’alerte sur le même événement après un échec', async () => {
    const anomalousResponse = {
      ...mlResponse,
      prediction: { anomaly: true, score: 0.8, threshold: 0.5 },
    };
    const { app, requests, created, alertCreations } = makeHarness({
      upstreamResponse: () => new Response(JSON.stringify(anomalousResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
      failAlertCreation: 1,
    });
    const analyst = await loginAs(app, 'analyst');

    await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(500);
    expect(created).toHaveLength(1);
    const retry = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(200);

    expect(retry.body.prediction.id).toBeDefined();
    expect(retry.body.alert).toMatchObject({ predictionId: retry.body.prediction.id, status: 'open' });
    expect(requests).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(alertCreations).toHaveLength(2);
  });

  it('traite séparément deux événements distincts aux caractéristiques identiques', async () => {
    const secondEventId = new ObjectId('66f2a4b8c123456789012399');
    const secondEvent: EventDto = { ...networkEvent, id: secondEventId.toHexString() };
    const { app, requests, created } = makeHarness({
      additionalEvents: [secondEvent],
    });
    const analyst = await loginAs(app, 'analyst');

    const first = await analyst.post('/api/v1/analysis').set(csrfHeaders).send(validRequest).expect(201);
    const second = await analyst.post('/api/v1/analysis').set(csrfHeaders)
      .send({ eventId: secondEventId.toHexString() }).expect(201);

    expect(first.body.prediction.id).not.toBe(second.body.prediction.id);
    expect(requests).toHaveLength(2);
    expect(created).toHaveLength(2);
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
