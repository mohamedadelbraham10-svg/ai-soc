import expressSession from 'express-session';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ObjectId, type Db } from 'mongodb';
import type { AppConfig } from '../src/config/env.js';
import { readConfig } from '../src/config/env.js';
import { DEFAULT_GEMINI_MODEL, parseGeminiConfig } from '../src/config/gemini.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { EventDto, EventsStore } from '../src/modules/events/events.types.js';
import type { AlertDto, AlertsStore } from '../src/modules/alerts/alerts.types.js';
import { ASSISTANT_REQUESTS_PER_WINDOW } from '../src/modules/assistant/assistant.routes.js';
import { ASSISTANT_SYSTEM_INSTRUCTION, buildAlertContext } from '../src/modules/assistant/assistant.context.js';
import { ASSISTANT_KNOWLEDGE } from '../src/modules/assistant/assistant.knowledge.js';
import {
  AssistantError,
  GeminiClient,
  type AssistantModelClient,
  type AssistantRequest,
} from '../src/modules/assistant/gemini.client.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';

const frontendOrigin = 'http://localhost:5173';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const password = 'assistant-test-password';
const FAKE_KEY = 'AQ.test-key-for-unit-tests_0123456789';
const alertId = new ObjectId();
const eventId = new ObjectId();
const alert: AlertDto = {
  id: alertId.toHexString(),
  predictionId: new ObjectId().toHexString(),
  eventId: eventId.toHexString(),
  title: 'Signal d’anomalie réseau',
  description: 'Flux signalé comme atypique, sans confirmation d’attaque.',
  score: 0.7035,
  threshold: 0.5567,
  priority: 'medium',
  status: 'open',
  assignedTo: null,
  assignedBy: null,
  assignedAt: null,
  createdAt: '2026-12-15T09:06:00.000Z',
  updatedAt: '2026-12-15T09:06:00.000Z',
  resolvedAt: null,
};
const event: EventDto = {
  id: eventId.toHexString(),
  importId: new ObjectId().toHexString(),
  recordNumber: 7,
  profile: 'network-flow-v1',
  kind: 'network_flow',
  observedAt: '2026-12-15T09:06:00.000Z',
  ingestedAt: '2026-12-15T09:10:00.000Z',
  source: { ip: '192.0.2.15', port: 51000 },
  destination: { ip: '203.0.113.200', port: 443 },
  protocol: 'tcp',
  flow: { bytes: 10_000_000_000, packets: 7_000_000, durationMs: 3_600_000 },
};

let passwordHash: string;
beforeAll(async () => { passwordHash = await hashPassword(password); });

let restoreSink: (() => void) | undefined;
afterEach(() => { restoreSink?.(); restoreSink = undefined; });
function captureLogs() {
  const entries: SecurityLogEntry[] = [];
  restoreSink = setSecurityLogSink((entry) => entries.push(entry));
  return entries;
}

class FakeClient implements AssistantModelClient {
  readonly model = 'gemini-test';
  calls: AssistantRequest[] = [];
  failWith: AssistantError | undefined;
  async generate(req: AssistantRequest) {
    this.calls.push(req);
    if (this.failWith) throw this.failWith;
    return { text: 'Réponse de test', truncated: false };
  }
}

function harness(client?: AssistantModelClient) {
  const usersByRole = new Map<UserRole, UserDocument>((['admin', 'analyst', 'viewer'] as const).map((role) => [role, {
    _id: new ObjectId(), emailNormalized: `${role}@example.test`, displayName: role, passwordHash, role, active: true,
    createdAt: new Date(), updatedAt: new Date(),
  }]));
  const users: UserStore = {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => [...usersByRole.values()].find((u) => u.emailNormalized === email) ?? null,
    findById: async (id) => [...usersByRole.values()].find((u) => u._id.toHexString() === id) ?? null,
    create: async () => { throw new Error('not used'); },
    touchLastLogin: async () => undefined,
    count: async () => usersByRole.size,
    countAdmins: async () => 1,
  };
  const alerts = {
    ensureIndexes: async () => undefined,
    findById: vi.fn(async (id: ObjectId) => (id.equals(alertId)
      ? { ...alert, history: [], comments: [{ id: 'c1', alertId: alert.id, text: 'Commentaire interne secret', authorId: 'x', authorName: 'Analyste Dupont', createdAt: alert.createdAt }] }
      : null)),
  } as unknown as AlertsStore;
  const events: EventsStore = {
    list: async () => ({ events: [], nextCursor: null }),
    findById: vi.fn(async (id: ObjectId) => (id.equals(eventId) ? event : null)),
  };
  const config: AppConfig = {
    nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test', frontendOrigin,
    sessionSecret: 'test-session-secret-that-is-long-enough-to-sign',
    sessionStoreHmacKey: 'test-session-hmac-key-that-is-long-enough',
    isProduction: false,
  };
  const app = createApp({
    db: { command: async () => ({ ok: 1 }) } as unknown as Db,
    imports: {} as ImportsRepository,
    users, alerts, events,
    sessionStore: new expressSession.MemoryStore(),
    config,
    ...(client ? { assistantClient: client } : {}),
  });
  return { app };
}

async function loginAs(app: ReturnType<typeof harness>['app'], role: UserRole) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrf).send({ email: `${role}@example.test`, password }).expect(200);
  return agent;
}

const question = { messages: [{ role: 'user', text: 'Que signifie un signal d’anomalie ?' }] };

describe('ASSIST-01 configuration', () => {
  it('est désactivée sans clé et utilise le modèle par défaut avec une clé', () => {
    expect(parseGeminiConfig({})).toBeUndefined();
    expect(parseGeminiConfig({ AI_SOC_GEMINI_API_KEY: ` ${FAKE_KEY} ` })).toEqual({ apiKey: FAKE_KEY, model: DEFAULT_GEMINI_MODEL });
    expect(parseGeminiConfig({ AI_SOC_GEMINI_API_KEY: 'AIzaSy-standard_key_0123456789', AI_SOC_GEMINI_MODEL: 'gemini-3.8-flash' })?.model).toBe('gemini-3.8-flash');
  });

  it('refuse une clé mal copiée ou un modèle invalide sans jamais citer la valeur', () => {
    for (const bad of ['"AQ.abcdefghijklmnopqrstu"', 'AQ.abc defghijklmnopqrstuvw', 'court']) {
      try {
        parseGeminiConfig({ AI_SOC_GEMINI_API_KEY: bad });
        throw new Error('aurait dû échouer');
      } catch (error) {
        expect((error as Error).message).toContain('AI_SOC_GEMINI_API_KEY');
        expect((error as Error).message).not.toContain(bad);
      }
    }
    expect(() => parseGeminiConfig({ AI_SOC_GEMINI_API_KEY: FAKE_KEY, AI_SOC_GEMINI_MODEL: '../admin' })).toThrow(/AI_SOC_GEMINI_MODEL/);
    expect(() => parseGeminiConfig({ AI_SOC_GEMINI_MODEL: 'gemini-3.8-flash' })).toThrow(/AI_SOC_GEMINI_API_KEY/);
  });

  it('est lue par readConfig', () => {
    const base = { NODE_ENV: 'test', MONGODB_DB: 'x', SESSION_SECRET: 's'.repeat(32), SESSION_STORE_HMAC_KEY: 'k'.repeat(32) };
    expect(readConfig(base).gemini).toBeUndefined();
    expect(readConfig({ ...base, AI_SOC_GEMINI_API_KEY: FAKE_KEY }).gemini?.apiKey).toBe(FAKE_KEY);
    expect(() => readConfig({ ...base, AI_SOC_GEMINI_API_KEY: 'mauvaise clé' })).toThrow(/Configuration invalide\. AI_SOC_GEMINI_API_KEY/);
  });
});

describe('ASSIST-01 client Gemini', () => {
  const ok = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

  it('envoie la clé en en-tête (jamais dans l’URL), sans suivre de redirection', async () => {
    const fetchImpl = vi.fn(async () => ok({ candidates: [{ content: { parts: [{ text: 'Bon' }, { text: 'jour' }] }, finishReason: 'STOP' }] }));
    const client = new GeminiClient({ apiKey: FAKE_KEY, model: 'gemini-3.5-flash-lite' }, fetchImpl as unknown as typeof fetch);
    const reply = await client.generate({ system: 'consignes', turns: [{ role: 'user', text: 'Salut' }, { role: 'model', text: 'Oui ?' }, { role: 'user', text: 'Aide' }] });
    expect(reply).toEqual({ text: 'Bonjour', truncated: false });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(url).not.toContain(FAKE_KEY);
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(FAKE_KEY);
    expect(init.redirect).toBe('error');
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'consignes' }] });
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user']);
  });

  it('signale une réponse coupée et traduit chaque échec', async () => {
    const make = (response: Response | Error) => new GeminiClient(
      { apiKey: FAKE_KEY, model: 'm-1' },
      (async () => { if (response instanceof Error) throw response; return response; }) as unknown as typeof fetch,
    );
    const turns = { system: 's', turns: [{ role: 'user' as const, text: 'q' }] };
    await expect(make(ok({ candidates: [{ content: { parts: [{ text: 'début' }] }, finishReason: 'MAX_TOKENS' }] })).generate(turns))
      .resolves.toEqual({ text: 'début', truncated: true });
    const cases: [Response | Error, string][] = [
      [ok({ error: {} }, 403), 'rejected_key'],
      [ok({ error: {} }, 400), 'rejected_key'],
      [ok({ error: {} }, 429), 'quota'],
      [ok({ error: {} }, 500), 'unavailable'],
      [new TypeError('réseau'), 'unavailable'],
      [ok({ promptFeedback: { blockReason: 'SAFETY' } }), 'blocked'],
      [ok({ candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] }), 'blocked'],
      [ok({ candidates: [] }), 'empty'],
      [new Response('pas du json', { status: 200 }), 'unavailable'],
      [new Response('x'.repeat(600 * 1024), { status: 200 }), 'unavailable'],
    ];
    for (const [response, reason] of cases) {
      await expect(make(response).generate(turns)).rejects.toMatchObject({ reason });
    }
  });
});

describe('ASSIST-01 contexte d’alerte', () => {
  it('ne contient ni adresse IP, ni commentaire, ni nom', () => {
    const text = buildAlertContext(alert, event);
    expect(text).toContain('Port destination : 443');
    expect(text).toContain('Octets : 10000000000');
    expect(text).toContain('Score du modèle : 0.7035');
    expect(text).not.toMatch(/192\.0\.2|203\.0\.113/);
    expect(buildAlertContext(alert, null)).toContain('Flux associé : introuvable');
  });

  it('ASSIST-02 : la fiche de connaissances est envoyée et ne contient aucune donnée sensible', () => {
    expect(ASSISTANT_SYSTEM_INSTRUCTION).toContain(ASSISTANT_KNOWLEDGE);
    expect(ASSISTANT_KNOWLEDGE).toContain('0,5567');
    expect(ASSISTANT_KNOWLEDGE).toContain('Un flux ne s\'analyse qu\'une fois');
    // Ni adresse IP, ni e-mail, ni nom de variable de configuration, ni valeur ressemblant à une clé.
    expect(ASSISTANT_KNOWLEDGE).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
    expect(ASSISTANT_KNOWLEDGE).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(ASSISTANT_KNOWLEDGE).not.toMatch(/\b(AI_SOC_|SESSION_|MONGODB_)\w*/);
    expect(ASSISTANT_KNOWLEDGE).not.toMatch(/[A-Za-z0-9_-]{32,}/);
    // Reste court : il accompagne chaque question.
    expect(ASSISTANT_SYSTEM_INSTRUCTION.length).toBeLessThan(12_000);
  });
});

describe('ASSIST-01 routes /api/v1/assistant', () => {
  it('exige une session et indique si l’assistant est disponible', async () => {
    await request(harness(new FakeClient()).app).get('/api/v1/assistant').expect(401);
    const off = await loginAs(harness().app, 'viewer');
    expect((await off.get('/api/v1/assistant').expect(200)).body).toEqual({ available: false });
    const on = await loginAs(harness(new FakeClient()).app, 'viewer');
    expect((await on.get('/api/v1/assistant').expect(200)).body).toEqual({ available: true, model: 'gemini-test' });
  });

  it('répond 503 sans clé et refuse sans protection CSRF', async () => {
    const off = await loginAs(harness().app, 'analyst');
    expect((await off.post('/api/v1/assistant/chat').set(csrf).send(question).expect(503)).body.error.code).toBe('ASSISTANT_DISABLED');
    const on = await loginAs(harness(new FakeClient()).app, 'analyst');
    await on.post('/api/v1/assistant/chat').set({ Origin: frontendOrigin }).send(question).expect(403);
  });

  it('transmet la conversation, sans contexte d’alerte par défaut, et journalise sans le contenu', async () => {
    const logs = captureLogs();
    const client = new FakeClient();
    const viewer = await loginAs(harness(client).app, 'viewer');
    const res = await viewer.post('/api/v1/assistant/chat').set(csrf).send(question).expect(200);
    expect(res.body).toEqual({ reply: 'Réponse de test', truncated: false });
    expect(client.calls[0]!.turns).toEqual(question.messages);
    expect(client.calls[0]!.system).not.toContain('Contexte d’alerte joint');
    const entry = logs.find((e) => e.event === 'assistant.chat');
    expect(entry).toMatchObject({ scope: 'general' });
    expect(JSON.stringify(logs)).not.toContain('signal d’anomalie ?');
  });

  it('joint l’alerte demandée sans adresse IP ni commentaire', async () => {
    const client = new FakeClient();
    const analyst = await loginAs(harness(client).app, 'analyst');
    await analyst.post('/api/v1/assistant/chat').set(csrf).send({ ...question, alertId: alert.id }).expect(200);
    const system = client.calls[0]!.system;
    expect(system).toContain('Contexte d’alerte joint');
    expect(system).toContain('Port destination : 443');
    expect(system).not.toMatch(/192\.0\.2|203\.0\.113|Commentaire interne|Dupont/);
    await analyst.post('/api/v1/assistant/chat').set(csrf).send({ ...question, alertId: new ObjectId().toHexString() }).expect(404);
  });

  it('accepte une conversation maximale entièrement accentuée sous la limite de 16 Ko', async () => {
    const client = new FakeClient();
    const analyst = await loginAs(harness(client).app, 'analyst');
    const messages = Array.from({ length: 3 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: 'é'.repeat(2000) }));
    await analyst.post('/api/v1/assistant/chat').set(csrf).send({ messages, alertId: alert.id }).expect(200);
    expect(client.calls).toHaveLength(1);
  });

  it('valide strictement le corps', async () => {
    const analyst = await loginAs(harness(new FakeClient()).app, 'analyst');
    const bad = [
      { messages: [] },
      { messages: [{ role: 'model', text: 'fin par le modèle' }] },
      { messages: [{ role: 'system', text: 'x' }] },
      { messages: [{ role: 'user', text: '   ' }] },
      { messages: [{ role: 'user', text: 'x'.repeat(2001) }] },
      { messages: Array.from({ length: 21 }, () => ({ role: 'user', text: 'x' })) },
      { messages: Array.from({ length: 4 }, () => ({ role: 'user', text: 'x'.repeat(1900) })) },
      { ...question, alertId: 'pas-un-id' },
      { ...question, extra: true },
    ];
    for (const body of bad) await analyst.post('/api/v1/assistant/chat').set(csrf).send(body).expect(400);
  });

  it('traduit les échecs de Gemini en messages sans détail technique', async () => {
    const logs = captureLogs();
    const client = new FakeClient();
    client.failWith = new AssistantError('quota');
    const analyst = await loginAs(harness(client).app, 'analyst');
    const res = await analyst.post('/api/v1/assistant/chat').set(csrf).send(question).expect(429);
    expect(res.body.error.code).toBe('ASSISTANT_QUOTA');
    client.failWith = new AssistantError('rejected_key');
    expect((await analyst.post('/api/v1/assistant/chat').set(csrf).send(question).expect(502)).body.error.code).toBe('ASSISTANT_CONFIGURATION');
    expect(logs.filter((e) => e.event === 'assistant.failure').map((e) => e.reason)).toEqual(['quota', 'rejected_key']);
  });

  it(`limite chaque utilisateur à ${ASSISTANT_REQUESTS_PER_WINDOW} messages par fenêtre`, async () => {
    const logs = captureLogs();
    const { app } = harness(new FakeClient());
    const analyst = await loginAs(app, 'analyst');
    for (let i = 0; i < ASSISTANT_REQUESTS_PER_WINDOW; i += 1) {
      await analyst.post('/api/v1/assistant/chat').set(csrf).send(question).expect(200);
    }
    const res = await analyst.post('/api/v1/assistant/chat').set(csrf).send(question).expect(429);
    expect(res.body.error.code).toBe('ASSISTANT_RATE_LIMITED');
    expect(logs.some((e) => e.event === 'assistant.rate_limited')).toBe(true);
    // Un autre utilisateur n'est pas concerné.
    const viewer = await loginAs(app, 'viewer');
    await viewer.post('/api/v1/assistant/chat').set(csrf).send(question).expect(200);
  });
});
