import express from 'express';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import session from 'express-session';
import request from 'supertest';
import { ObjectId } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { UserDocument, UserStore } from '../src/db/users.js';
import { requireSameOrigin } from '../src/middleware/security.js';
import { createImportsRouter } from '../src/modules/imports/imports.routes.js';
import type { ImportCounters, ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { ImportDocument, NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { importLimits } from '../src/modules/imports/import-limits.js';

const frontendOrigin = 'http://localhost:5173';
const requestHeaders = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

function makeUser(role: UserDocument['role']): UserDocument {
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}@example.test`,
    displayName: role,
    passwordHash: 'not-used-in-these-route-tests',
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeHarness() {
  const usersByRole = new Map(['admin', 'analyst', 'viewer'].map((role) => [role, makeUser(role as UserDocument['role'])]));
  const users: UserStore = {
    ensureIndexes: vi.fn(async () => undefined),
    findByEmail: vi.fn(async () => null),
    findById: vi.fn(async (id: string) => [...usersByRole.values()].find((user) => user._id.toHexString() === id) ?? null),
    create: vi.fn(async () => { throw new Error('not used'); }),
    touchLastLogin: vi.fn(async () => undefined),
    count: vi.fn(async () => usersByRole.size),
    countAdmins: vi.fn(async () => 1),
  };

  let document: ImportDocument | null = null;
  const events: NormalizedNetworkEvent[] = [];
  const repository = {
    create: vi.fn(async (input: { createdBy: ObjectId; logicalName: string; format: 'csv' | 'jsonl'; profile: ImportDocument['profile'] }) => {
      const now = new Date();
      document = {
        _id: new ObjectId(),
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
        logicalName: input.logicalName,
        format: input.format,
        profile: input.profile,
        status: 'processing',
        recordCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        errorCount: 0,
        errors: [],
        errorsTruncated: false,
        fileSizeBytes: 0,
        cleanupPending: false,
      };
      return document;
    }),
    insertEvents: vi.fn(async (batch: NormalizedNetworkEvent[]) => { events.push(...batch); }),
    updateProgress: vi.fn(async (_id: ObjectId, counters: ImportCounters) => {
      if (document) Object.assign(document, counters);
    }),
    finish: vi.fn(async (_id: ObjectId, counters: ImportCounters) => {
      if (!document) return null;
      Object.assign(document, counters, {
        status: counters.rejectedCount > 0 ? 'completed_with_errors' : 'completed',
      });
      return document;
    }),
    failAndCleanup: vi.fn(async (_id: ObjectId, counters: ImportCounters, error: ImportDocument['errors'][number]) => {
      if (!document) return null;
      events.splice(0, events.length);
      Object.assign(document, counters, {
        acceptedCount: 0,
        status: 'failed',
        errors: [...counters.errors, error].slice(0, 100),
        errorCount: counters.errorCount + 1,
        cleanupPending: false,
      });
      return document;
    }),
    findById: vi.fn(async (_id: ObjectId) => document),
    findByIdString: vi.fn(async (id: string) => document?._id.toHexString() === id ? document : null),
    list: vi.fn(async () => document ? [document] : []),
  } as unknown as ImportsRepository;

  const app = express();
  app.use(session({
    name: 'ai-soc.sid',
    secret: 'test-only-session-secret-long-enough-for-signing',
    resave: false,
    saveUninitialized: false,
    store: new session.MemoryStore(),
  }));
  app.use((req, _res, next) => {
    const role = req.get('x-test-role') as UserDocument['role'] | undefined;
    const user = role ? usersByRole.get(role) : undefined;
    if (user) req.session.userId = user._id.toHexString();
    next();
  });
  const api = express.Router();
  api.use(requireSameOrigin(frontendOrigin));
  api.use('/imports', createImportsRouter(repository, users));
  app.use('/api/v1', api);

  return { app, repository, events, getDocument: () => document };
}

function importUrl(format: 'csv' | 'jsonl', profile: 'network-flow-v1' | 'security-event-v1') {
  return `/api/v1/imports?logicalName=smoke-import&format=${format}&profile=${profile}`;
}

const validFlowCsv = [
  'timestamp,source_ip,destination_ip,protocol,source_port,bytes',
  '2026-09-25T10:00:00Z,192.0.2.1,198.51.100.7,tcp,5353,91',
].join('\n');

async function fixture(name: string): Promise<Buffer> {
  return readFile(new URL(`./fixtures/imports/${name}`, import.meta.url));
}

describe('API des imports', () => {
  it('autorise admin et analyst, normalise puis stocke les événements valides', async () => {
    const adminHarness = makeHarness();
    const adminResponse = await request(adminHarness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', Buffer.from(validFlowCsv), { filename: 'flow.csv', contentType: 'text/csv' })
      .expect(201);
    expect(adminResponse.body.import).toMatchObject({ status: 'completed', acceptedCount: 1, rejectedCount: 0 });
    expect(adminHarness.events).toHaveLength(1);
    expect(adminHarness.events[0]).toMatchObject({ kind: 'network_flow', source: { ip: '192.0.2.1' } });

    const analystHarness = makeHarness();
    const eventJsonl = '{"timestamp":"2026-09-25T10:00:00Z","event_type":"auth_failure","severity":"high"}';
    await request(analystHarness.app)
      .post(importUrl('jsonl', 'security-event-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', Buffer.from(eventJsonl), { filename: 'events.jsonl', contentType: 'application/jsonl' })
      .expect(201);
    expect(analystHarness.events).toHaveLength(1);
  });

  it('refuse l’import pour viewer, visiteur et requête sans protection CSRF', async () => {
    const viewerHarness = makeHarness();
    await request(viewerHarness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'viewer' })
      .attach('file', Buffer.from(validFlowCsv), { filename: 'flow.csv' })
      .expect(403);
    expect(viewerHarness.repository.create).not.toHaveBeenCalled();

    await request(viewerHarness.app)
      .get('/api/v1/imports/profiles')
      .expect(401);

    const missingCsrf = await request(makeHarness().app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set('X-Test-Role', 'admin')
      .attach('file', Buffer.from(validFlowCsv), { filename: 'flow.csv' })
      .expect(403);
    expect(missingCsrf.body.error.code).toBe('CSRF_REJECTED');
  });

  it('retourne un import partiel avec une erreur exploitable pour une ligne JSONL invalide', async () => {
    const harness = makeHarness();
    const jsonl = [
      '{"timestamp":"2026-09-25T10:00:00Z","event_type":"auth_failure","severity":"high"}',
      '{bad-json}',
    ].join('\n');
    const response = await request(harness.app)
      .post(importUrl('jsonl', 'security-event-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', Buffer.from(jsonl), { filename: 'events.jsonl' })
      .expect(201);

    expect(response.body.import).toMatchObject({
      status: 'completed_with_errors',
      recordCount: 2,
      acceptedCount: 1,
      rejectedCount: 1,
      errors: [{ recordNumber: 2, lineNumber: 2, code: 'INVALID_JSON_LINE' }],
    });
    expect(harness.events).toHaveLength(1);
  });

  it('refuse les archives ZIP et marque l’import comme échoué', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', Buffer.from([0x50, 0x4b, 0x03, 0x04]), { filename: 'renamed.csv', contentType: 'text/csv' })
      .expect(415);

    expect(response.body.error.code).toBe('ZIP_NOT_SUPPORTED');
    expect(harness.getDocument()?.status).toBe('failed');
    expect(harness.events).toHaveLength(0);
  });

  it('annule les lots déjà écrits après une erreur structurelle CSV fatale', async () => {
    const harness = makeHarness();
    const rows = Array.from({ length: 501 }, (_, index) =>
      `2026-09-25T10:00:00Z,192.0.2.1,198.51.100.${index % 200 + 1},tcp,5353,91`,
    );
    const csv = [
      'timestamp,source_ip,destination_ip,protocol,source_port,bytes',
      ...rows,
      '2026-09-25T10:00:00Z,"unfinished,198.51.100.7,tcp,5353,91',
    ].join('\n');
    const response = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', Buffer.from(csv), { filename: 'flow.csv' })
      .expect(422);

    expect(response.body.error.code).toBe('MALFORMED_CSV');
    expect(harness.repository.insertEvents).toHaveBeenCalled();
    expect(harness.repository.failAndCleanup).toHaveBeenCalled();
    expect(harness.getDocument()?.status).toBe('failed');
    expect(harness.events).toHaveLength(0);
  });

  it('n’accepte qu’un fichier et refuse les options de profil invalides', async () => {
    const harness = makeHarness();
    await request(harness.app)
      .post('/api/v1/imports?logicalName=smoke-import&format=csv&profile=custom')
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', Buffer.from(validFlowCsv), { filename: 'flow.csv' })
      .expect(400);
    expect(harness.repository.create).not.toHaveBeenCalled();
  });

  it('ne se fie pas à l’extension et rejette un fichier dont le contenu ne correspond pas au format choisi', async () => {
    const harness = makeHarness();
    const jsonNamedCsv = '{"timestamp":"2026-09-25T10:00:00Z","event_type":"auth_failure","severity":"high"}';
    const response = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', Buffer.from(jsonNamedCsv), { filename: 'looks-like-a-csv.csv', contentType: 'text/csv' })
      .expect(422);
    expect(['INVALID_HEADER', 'MALFORMED_CSV']).toContain(response.body.error.code);
    expect(harness.getDocument()?.status).toBe('failed');
    expect(harness.events).toHaveLength(0);
  });

  it('refuse plusieurs fichiers et nettoie le fichier déjà traité', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', Buffer.from(validFlowCsv), { filename: 'flow.csv' })
      .attach('extra', Buffer.from(validFlowCsv), { filename: 'extra.csv' })
      .expect(400);
    expect(response.body.error.code).toBe('MULTIPLE_FILES');
    expect(harness.repository.failAndCleanup).toHaveBeenCalled();
    expect(harness.getDocument()?.status).toBe('failed');
    expect(harness.events).toHaveLength(0);
  });

  it('importe une fixture CSV multi-enregistrements et ne persiste que les documents normalisés', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', await fixture('network-flow-valid.csv'), { filename: 'network-flow.csv' })
      .expect(201);

    expect(response.body.import).toMatchObject({
      status: 'completed', recordCount: 2, acceptedCount: 2, rejectedCount: 0, errorCount: 0,
    });
    expect(harness.events).toHaveLength(2);
    expect(harness.events[0]).toMatchObject({
      kind: 'network_flow', source: { ip: '192.0.2.10', port: 51514 },
      destination: { ip: '198.51.100.20', port: 443 }, protocol: 'tcp',
      flow: { bytes: 1400, packets: 12, durationMs: 82.5 },
    });
    expect(harness.events[0]).not.toHaveProperty('raw');
    expect(harness.events[0]).not.toHaveProperty('source_ip');
  });

  it('importe une fixture JSONL multi-enregistrements de sécurité', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('jsonl', 'security-event-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', await fixture('security-event-valid.jsonl'), { filename: 'security-events.jsonl' })
      .expect(201);

    expect(response.body.import).toMatchObject({
      status: 'completed', recordCount: 2, acceptedCount: 2, rejectedCount: 0, errorCount: 0,
    });
    expect(harness.events).toHaveLength(2);
    expect(harness.events[0]).toMatchObject({
      kind: 'security_event', profile: 'security-event-v1',
      event: { type: 'authentication_failure', severity: 'high', action: 'blocked' },
    });
    expect(harness.events[0].observedAt).toEqual(new Date('2026-09-25T10:00:00Z'));
  });

  it('compte les erreurs CSV par champ et termine avec erreurs partielles', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', await fixture('network-flow-row-errors.csv'), { filename: 'flow-errors.csv' })
      .expect(201);

    expect(response.body.import).toMatchObject({
      status: 'completed_with_errors', recordCount: 5, acceptedCount: 1,
      rejectedCount: 4, errorCount: 4,
    });
    expect(response.body.import.errors.map((error: { field?: string }) => error.field)).toEqual([
      'timestamp', 'source_ip', 'protocol', 'destination_ip',
    ]);
    expect(JSON.stringify(response.body)).not.toContain('999.1.1.1');
    expect(harness.events).toHaveLength(1);
  });

  it('compte les erreurs JSONL par ligne sans perdre les événements valides', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('jsonl', 'security-event-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'analyst' })
      .attach('file', await fixture('security-event-row-errors.jsonl'), { filename: 'security-errors.jsonl' })
      .expect(201);

    expect(response.body.import).toMatchObject({
      status: 'completed_with_errors', recordCount: 5, acceptedCount: 1,
      rejectedCount: 4, errorCount: 4,
    });
    expect(response.body.import.errors.map((error: { code: string }) => error.code)).toEqual([
      'INVALID_FIELD', 'INVALID_FIELD', 'INVALID_FIELD', 'INVALID_JSON_LINE',
    ]);
    expect(JSON.stringify(response.body)).not.toContain('999.1.1.1');
    expect(harness.events).toHaveLength(1);
  });

  it('marque les en-têtes inconnus et dupliqués comme échecs fatals et annule les événements', async () => {
    for (const name of ['network-flow-unknown-column.csv', 'network-flow-duplicate-column.csv']) {
      const harness = makeHarness();
      const response = await request(harness.app)
        .post(importUrl('csv', 'network-flow-v1'))
        .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
        .attach('file', await fixture(name), { filename: name })
        .expect(422);

      expect(response.body.error.code).toBe('INVALID_HEADER');
      expect(response.body.import.status).toBe('failed');
      expect(harness.events).toHaveLength(0);
    }
  });

  it('marque un flux UTF-8 invalide comme failed et nettoie Mongo/repository', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('jsonl', 'security-event-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', await fixture('invalid-utf8.jsonl'), { filename: 'invalid.jsonl' })
      .expect(422);

    expect(response.body.error.code).toBe('INVALID_UTF8');
    expect(response.body.import).toMatchObject({ status: 'failed', acceptedCount: 0 });
    expect(harness.events).toHaveLength(0);
  });

  it('marque un dépassement de taille fichier comme failed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ai-soc-import-size-'));
    const path = join(directory, 'too-large.csv');
    try {
      const output = await open(path, 'w');
      try {
        const chunk = Buffer.alloc(64 * 1024, 0x0a);
        let remaining = importLimits.maxFileBytes + 1;
        while (remaining > 0) {
          const next = chunk.subarray(0, Math.min(chunk.length, remaining));
          await output.write(next);
          remaining -= next.length;
        }
      } finally {
        await output.close();
      }
      const harness = makeHarness();
      const response = await request(harness.app)
        .post(importUrl('csv', 'network-flow-v1'))
        .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
        .attach('file', path)
        .expect(413);

      expect(response.body.error.code).toBe('FILE_TOO_LARGE');
      expect(response.body.import).toMatchObject({ status: 'failed', acceptedCount: 0 });
      expect(harness.events).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('permet à tous les rôles authentifiés de lire l’historique, et refuse les lectures anonymes', async () => {
    const harness = makeHarness();
    const uploaded = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
      .attach('file', await fixture('network-flow-valid.csv'), { filename: 'flow.csv' })
      .expect(201);
    const importId = uploaded.body.import.id as string;

    for (const role of ['admin', 'analyst', 'viewer'] as const) {
      const history = await request(harness.app)
        .get('/api/v1/imports')
        .set('X-Test-Role', role)
        .expect(200);
      expect(history.body.imports).toHaveLength(1);
      await request(harness.app)
        .get(`/api/v1/imports/${importId}`)
        .set('X-Test-Role', role)
        .expect(200);
    }
    await request(harness.app).get('/api/v1/imports').expect(401);
    await request(harness.app).get(`/api/v1/imports/${importId}`).expect(401);
    await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set(requestHeaders)
      .attach('file', await fixture('network-flow-valid.csv'), { filename: 'flow.csv' })
      .expect(401);
  });

  it('refuse une origine CSRF différente même si le marqueur est présent', async () => {
    const harness = makeHarness();
    const response = await request(harness.app)
      .post(importUrl('csv', 'network-flow-v1'))
      .set({ Origin: 'https://attacker.invalid', 'X-CSRF-Guard': '1', 'X-Test-Role': 'admin' })
      .attach('file', await fixture('network-flow-valid.csv'), { filename: 'flow.csv' })
      .expect(403);
    expect(response.body.error.code).toBe('CSRF_REJECTED');
    expect(harness.repository.create).not.toHaveBeenCalled();
  });

  it('ne journalise ni ne retourne le contenu brut quand Mongo renvoie une erreur', async () => {
    const harness = makeHarness();
    const rawSecret = '192.0.2.123-private-payload';
    vi.spyOn(harness.repository, 'insertEvents').mockRejectedValue(new Error(rawSecret));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await request(harness.app)
        .post(importUrl('csv', 'network-flow-v1'))
        .set({ ...requestHeaders, 'X-Test-Role': 'admin' })
        .attach('file', await fixture('network-flow-valid.csv'), { filename: 'flow.csv' })
        .expect(500);

      expect(JSON.stringify(response.body)).not.toContain(rawSecret);
      expect(log).not.toHaveBeenCalled();
      expect(harness.getDocument()).toMatchObject({ status: 'failed', acceptedCount: 0 });
    } finally {
      log.mockRestore();
    }
  });
});
