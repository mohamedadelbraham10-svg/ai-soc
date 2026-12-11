// Mission 24 (V-04) : seuls l'analyste affecté et les administrateurs modifient une alerte affectée ;
// un analyste n'affecte une alerte qu'à lui-même ; chaque modification (et chaque refus) est
// journalisée. Tests sans MongoDB : le vrai AlertsRepository et la vraie application Express
// fonctionnent sur une base simulée en mémoire qui applique, comme MongoDB, la mise à jour
// conditionnelle (updatedAt + historique) et renvoie des copies des documents.
import session from 'express-session';
import request from 'supertest';
import { ObjectId, type Db, type Document } from 'mongodb';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import type { AlertDocument, AlertStatus } from '../src/modules/alerts/alerts.types.js';
import { formatSecurityLogLine, setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';

const frontendOrigin = 'http://localhost:5173';
const password = 'mission-24-v04-password';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const accounts = ['admin', 'analystA', 'analystB', 'viewer'] as const;
type Account = (typeof accounts)[number];
const roleOf: Record<Account, UserRole> = { admin: 'admin', analystA: 'analyst', analystB: 'analyst', viewer: 'viewer' };

let passwordHash: string;
let logEntries: SecurityLogEntry[];
let restoreSink: () => void;

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

beforeEach(() => {
  logEntries = [];
  restoreSink = setSecurityLogSink((entry) => logEntries.push(entry));
});

afterEach(() => restoreSink());

function copy(row: AlertDocument): AlertDocument {
  return { ...row, history: [...row.history], ...(row.comments ? { comments: [...row.comments] } : {}) };
}

/**
 * Base simulée : collection alerts (lecture par _id, mise à jour conditionnelle) et collection users
 * (recherche d'un analyste actif). `beforeWrite` permet d'intercaler une écriture concurrente entre
 * la lecture et l'écriture du dépôt.
 */
function makeHarness() {
  const users = new Map<Account, UserDocument>(accounts.map((account) => [account, {
    _id: new ObjectId(), emailNormalized: `${account.toLowerCase()}@m24-v04.test`, displayName: account, passwordHash,
    role: roleOf[account], active: true, createdAt: new Date(), updatedAt: new Date(),
  }]));
  const id = (account: Account) => users.get(account)!._id;
  const rows = new Map<string, AlertDocument>();
  const hooks: { beforeWrite?: () => void } = {};

  const alertsCollection = {
    findOne: async (filter: Document) => {
      const row = rows.get((filter._id as ObjectId).toHexString());
      return row ? copy(row) : null;
    },
    updateOne: async (filter: Document, update: Document) => {
      const hook = hooks.beforeWrite;
      hooks.beforeWrite = undefined;
      hook?.();
      const row = rows.get((filter._id as ObjectId).toHexString());
      if (!row
        || row.updatedAt.getTime() !== (filter.updatedAt as Date).getTime()
        || row.history.length !== (filter.history as unknown[]).length) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      Object.assign(row, update.$set);
      for (const key of Object.keys((update.$unset ?? {}) as Document)) delete row[key as keyof AlertDocument];
      const pushed = (update.$push ?? {}) as Record<string, unknown>;
      if (pushed.history) row.history = [...row.history, pushed.history as AlertDocument['history'][number]];
      if (pushed.comments) row.comments = [...(row.comments ?? []), pushed.comments as NonNullable<AlertDocument['comments']>[number]];
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
  const usersCollection = {
    findOne: async (filter: Document) => {
      const user = [...users.values()].find((candidate) => candidate._id.equals(filter._id as ObjectId));
      return user && user.active && user.role === filter.role ? user : null;
    },
  };
  const db = {
    command: async () => ({ ok: 1 }),
    collection: (name: string) => (name === 'users' ? usersCollection : alertsCollection),
  } as unknown as Db;

  function insertAlert(options: { assignedTo?: Account; status?: AlertStatus } = {}): string {
    const at = new Date(Date.now() - 60_000);
    const row: AlertDocument = {
      _id: new ObjectId(), predictionId: new ObjectId(), eventId: new ObjectId(),
      title: 'Alerte synthétique', description: 'Flux de test', score: 0.8, threshold: 0.5, priority: 'high',
      status: options.status ?? 'open', createdAt: at, updatedAt: at,
      ...(options.status === 'resolved' ? { resolvedAt: at } : {}),
      ...(options.assignedTo ? { assignedTo: id(options.assignedTo), assignedBy: id('admin'), assignedAt: at } : {}),
      history: [{ action: 'created', previousStatus: 'open', newStatus: 'open', changedBy: id('admin'), changedByName: 'admin', changedAt: at }],
    };
    rows.set(row._id.toHexString(), row);
    return row._id.toHexString();
  }

  const userStore: UserStore = {
    ensureIndexes: async () => undefined,
    findByEmail: async (email) => [...users.values()].find((user) => user.emailNormalized === email.trim().toLowerCase()) ?? null,
    findById: async (userId) => [...users.values()].find((user) => user._id.toHexString() === userId) ?? null,
    create: async () => { throw new Error('not used'); },
    touchLastLogin: async () => undefined,
    count: async () => users.size,
    countAdmins: async () => 1,
  };
  const config: AppConfig = {
    nodeEnv: 'test', port: 3000, mongoUri: 'mongodb://127.0.0.1:27017', mongoDb: 'ai_soc_test', frontendOrigin,
    sessionSecret: 'mission-24-v04-session-secret-long-enough',
    sessionStoreHmacKey: 'mission-24-v04-session-hmac-key-long-enough', isProduction: false, trustProxy: false,
  };
  const repository = new AlertsRepository(db);
  const app = createApp({
    db, imports: {} as ImportsRepository, alerts: repository, users: userStore,
    sessionStore: new session.MemoryStore(), config,
  });

  async function agent(account: Account) {
    const client = request.agent(app);
    await client.post('/api/v1/auth/login').set(csrf).send({ email: `${account.toLowerCase()}@m24-v04.test`, password }).expect(200);
    return client;
  }

  return { app, rows, hooks, id, insertAlert, agent, repository, row: (alertId: string) => rows.get(alertId)! };
}

type Harness = ReturnType<typeof makeHarness>;
type Agent = Awaited<ReturnType<Harness['agent']>>;

/** Les quatre opérations de modification, envoyées par l'API. */
const operations = {
  status: (client: Agent, alertId: string) => client.patch(`/api/v1/alerts/${alertId}/status`).set(csrf).send({ status: 'investigating' }),
  comment: (client: Agent, alertId: string) => client.post(`/api/v1/alerts/${alertId}/comments`).set(csrf).send({ text: 'Note confidentielle 4242' }),
  takeOver: (client: Agent, alertId: string, analystId: ObjectId) => client.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: analystId.toHexString() }),
  release: (client: Agent, alertId: string) => client.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: null }),
  reopen: (client: Agent, alertId: string) => client.post(`/api/v1/alerts/${alertId}/reopen`).set(csrf).send({}),
};

describe('V-04 — un analyste ne modifie pas l’alerte d’un collègue', () => {
  it('statut, prise en charge, libération et réouverture : 403 ALERT_ASSIGNED_TO_OTHER, rien n’est écrit', async () => {
    const harness = makeHarness();
    const analystB = await harness.agent('analystB');
    const assigned = harness.insertAlert({ assignedTo: 'analystA' });
    const resolved = harness.insertAlert({ assignedTo: 'analystA', status: 'resolved' });
    const before = [copy(harness.row(assigned)), copy(harness.row(resolved))];

    const responses = [
      ['status', await operations.status(analystB, assigned)],
      ['assignment', await operations.takeOver(analystB, assigned, harness.id('analystB'))],
      ['assignment', await operations.release(analystB, assigned)],
      ['reopen', await operations.reopen(analystB, resolved)],
    ] as const;
    for (const [operation, response] of responses) {
      expect(response.status, operation).toBe(403);
      expect(response.body.error.code, operation).toBe('ALERT_ASSIGNED_TO_OTHER');
    }
    expect(harness.row(assigned)).toEqual(before[0]);
    expect(harness.row(resolved)).toEqual(before[1]);

    // Chaque refus est journalisé (avertissement), avec l'opération et le motif.
    const refused = logEntries.filter((entry) => entry.event === 'alerts.modification_refused');
    expect(refused.map((entry) => entry.operation)).toEqual(['status', 'assignment', 'assignment', 'reopen']);
    for (const entry of refused) {
      expect(entry).toMatchObject({ level: 'warn', actorId: harness.id('analystB').toHexString(), role: 'analyst', reason: 'ALERT_ASSIGNED_TO_OTHER' });
    }
    expect(logEntries.some((entry) => entry.event.startsWith('alerts.') && entry.event !== 'alerts.modification_refused')).toBe(false);
  });

  it('un analyste n’affecte une alerte qu’à lui-même : 403 ASSIGNMENT_FORBIDDEN, même sur sa propre alerte', async () => {
    const harness = makeHarness();
    const analystA = await harness.agent('analystA');
    const unassigned = harness.insertAlert();
    const own = harness.insertAlert({ assignedTo: 'analystA' });

    for (const alertId of [unassigned, own]) {
      const before = copy(harness.row(alertId));
      const response = await operations.takeOver(analystA, alertId, harness.id('analystB'));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('ASSIGNMENT_FORBIDDEN');
      expect(harness.row(alertId)).toEqual(before);
    }
    expect(logEntries.filter((entry) => entry.event === 'alerts.modification_refused').map((entry) => entry.reason))
      .toEqual(['ASSIGNMENT_FORBIDDEN', 'ASSIGNMENT_FORBIDDEN']);
  });

  it('un viewer reste refusé par rôle (403 FORBIDDEN) ; une alerte absente reste 404', async () => {
    const harness = makeHarness();
    const viewer = await harness.agent('viewer');
    const analystA = await harness.agent('analystA');
    const alertId = harness.insertAlert();
    expect((await operations.status(viewer, alertId)).body.error.code).toBe('FORBIDDEN');
    expect((await operations.comment(viewer, alertId)).status).toBe(403);
    expect((await operations.status(analystA, new ObjectId().toHexString())).status).toBe(404);
    expect((await operations.comment(analystA, new ObjectId().toHexString())).status).toBe(404);
    // Le refus par rôle reste journalisé (access.forbidden), et rien n'est écrit.
    expect(logEntries.filter((entry) => entry.event === 'access.forbidden' && entry.role === 'viewer')).toHaveLength(2);
    expect(harness.row(alertId).comments).toBeUndefined();
  });
});

describe('V-04 — modifications permises', () => {
  it('l’analyste affecté modifie son alerte ; une alerte non affectée reste ouverte à tout analyste', async () => {
    const harness = makeHarness();
    const analystA = await harness.agent('analystA');
    const analystB = await harness.agent('analystB');
    const own = harness.insertAlert({ assignedTo: 'analystA' });
    const unassigned = harness.insertAlert();

    expect((await operations.status(analystA, own)).status).toBe(200);
    expect((await operations.comment(analystA, own)).status).toBe(201);
    expect((await operations.status(analystB, unassigned)).status).toBe(200);
    expect((await operations.comment(analystB, unassigned)).status).toBe(201);
    // B prend l'alerte libre : A ne peut plus en changer le statut (il peut encore la commenter) ;
    // B peut la libérer.
    expect((await operations.takeOver(analystB, unassigned, harness.id('analystB'))).status).toBe(200);
    expect((await operations.status(analystA, unassigned)).status).toBe(403);
    expect((await operations.release(analystB, unassigned)).status).toBe(200);
    expect(harness.row(unassigned).assignedTo).toBeUndefined();
    expect((await operations.comment(analystA, unassigned)).status).toBe(201);
  });

  it('un administrateur modifie, réaffecte et rouvre toute alerte', async () => {
    const harness = makeHarness();
    const admin = await harness.agent('admin');
    const alertId = harness.insertAlert({ assignedTo: 'analystA' });
    const resolved = harness.insertAlert({ assignedTo: 'analystA', status: 'resolved' });

    expect((await operations.status(admin, alertId)).status).toBe(200);
    expect((await operations.comment(admin, alertId)).status).toBe(201);
    expect((await operations.takeOver(admin, alertId, harness.id('analystB'))).status).toBe(200);
    expect(harness.row(alertId).assignedTo).toEqual(harness.id('analystB'));
    expect((await operations.reopen(admin, resolved)).status).toBe(200);
  });

  it('l’analyste affecté rouvre son alerte résolue', async () => {
    const harness = makeHarness();
    const analystA = await harness.agent('analystA');
    const resolved = harness.insertAlert({ assignedTo: 'analystA', status: 'resolved' });
    const response = await operations.reopen(analystA, resolved);
    expect(response.status).toBe(200);
    expect(response.body.alert.status).toBe('investigating');
  });
});

describe('V-04 — journal de sécurité des modifications d’alertes', () => {
  it('chaque modification réussie est journalisée avec l’auteur, l’alerte et les états avant/après', async () => {
    const harness = makeHarness();
    const analystA = await harness.agent('analystA');
    const admin = await harness.agent('admin');
    const alertId = harness.insertAlert({ assignedTo: 'analystA' });
    const a = harness.id('analystA').toHexString();
    const b = harness.id('analystB').toHexString();

    await operations.status(analystA, alertId).expect(200);
    await operations.comment(analystA, alertId).expect(201);
    await operations.takeOver(admin, alertId, harness.id('analystB')).expect(200);
    await admin.patch(`/api/v1/alerts/${alertId}/status`).set(csrf).send({ status: 'resolved', justification: 'Faux positif.' }).expect(200);
    await operations.reopen(admin, alertId).expect(200);

    const changes = logEntries.filter((entry) => entry.event.startsWith('alerts.'));
    expect(changes.map((entry) => [entry.event, entry.role, entry.previousAlertStatus, entry.alertStatus, entry.previousAssigneeId, entry.assigneeId]))
      .toEqual([
        ['alerts.status_changed', 'analyst', 'open', 'investigating', a, a],
        ['alerts.commented', 'analyst', 'investigating', 'investigating', a, a],
        ['alerts.assignment_changed', 'admin', 'investigating', 'investigating', a, b],
        ['alerts.status_changed', 'admin', 'investigating', 'resolved', b, b],
        ['alerts.reopened', 'admin', 'resolved', 'investigating', b, b],
      ]);
    for (const entry of changes) {
      expect(entry).toMatchObject({ level: 'info', targetId: alertId, method: expect.any(String), path: expect.stringContaining(alertId) });
      expect(entry.actorId).toBe(harness.id(entry.role === 'admin' ? 'admin' : 'analystA').toHexString());
      // Le texte des commentaires et des justifications n'est jamais recopié dans le journal.
      const line = formatSecurityLogLine(entry);
      expect(line).not.toContain('4242');
      expect(line).not.toContain('Faux positif');
    }
  });
});

describe('V-04 — concurrence : le contrôle porte sur l’état réellement modifié', () => {
  it('si un collègue prend l’alerte entre la lecture et l’écriture, la modification est refusée sans rien écrire', async () => {
    const harness = makeHarness();
    const analystB = await harness.agent('analystB');
    const alertId = harness.insertAlert();
    // Écriture concurrente intercalée : analystA prend l'alerte juste avant l'écriture de B.
    harness.hooks.beforeWrite = () => {
      const row = harness.row(alertId);
      const at = new Date();
      row.assignedTo = harness.id('analystA');
      row.updatedAt = at;
      row.history = [...row.history, {
        action: 'assigned', previousStatus: row.status, newStatus: row.status,
        changedBy: harness.id('analystA'), changedByName: 'analystA', changedAt: at,
        previousAssigneeId: null, newAssigneeId: harness.id('analystA'),
      }];
    };

    const response = await operations.status(analystB, alertId);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('ALERT_ASSIGNED_TO_OTHER');
    expect(harness.row(alertId).status).toBe('open');
    expect(harness.row(alertId).history.map((entry) => entry.action)).toEqual(['created', 'assigned']);
  });

  it('deux analystes prennent la même alerte en même temps : un seul l’obtient', async () => {
    for (let round = 0; round < 20; round += 1) {
      const harness = makeHarness();
      const [analystA, analystB] = await Promise.all([harness.agent('analystA'), harness.agent('analystB')]);
      const alertId = harness.insertAlert();
      const responses = await Promise.all([
        operations.takeOver(analystA, alertId, harness.id('analystA')),
        operations.takeOver(analystB, alertId, harness.id('analystB')),
      ]);
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([200, 403]);
      const winner = responses[0]!.status === 200 ? 'analystA' : 'analystB';
      expect(harness.row(alertId).assignedTo).toEqual(harness.id(winner));
      expect(harness.row(alertId).history.filter((entry) => entry.action === 'assigned')).toHaveLength(1);
      expect(responses.find((response) => response.status === 403)!.body.error.code).toBe('ALERT_ASSIGNED_TO_OTHER');
    }
  });
});

describe('V-04 — commentaires : accès croisés entre analystes', () => {
  it('chaque analyste commente l’alerte de l’autre ; tous les rôles lisent tous les commentaires, avec auteur et date', async () => {
    const harness = makeHarness();
    const [analystA, analystB, admin, viewer] = await Promise.all(
      (['analystA', 'analystB', 'admin', 'viewer'] as const).map((account) => harness.agent(account)),
    );
    const alertOfA = harness.insertAlert({ assignedTo: 'analystA' });
    const alertOfB = harness.insertAlert({ assignedTo: 'analystB' });
    const startedAt = Date.now();

    await analystB.post(`/api/v1/alerts/${alertOfA}/comments`).set(csrf).send({ text: 'Avis de B sur l’alerte de A' }).expect(201);
    await analystA.post(`/api/v1/alerts/${alertOfB}/comments`).set(csrf).send({ text: 'Avis de A sur l’alerte de B' }).expect(201);
    await admin.post(`/api/v1/alerts/${alertOfA}/comments`).set(csrf).send({ text: 'Avis de l’administrateur' }).expect(201);

    for (const reader of [analystA, analystB, admin, viewer]) {
      const detail = await reader.get(`/api/v1/alerts/${alertOfA}`).expect(200);
      expect(detail.body.alert.comments.map((comment: { authorId: string; authorName: string; text: string }) =>
        [comment.authorId, comment.authorName, comment.text])).toEqual([
        [harness.id('analystB').toHexString(), 'analystB', 'Avis de B sur l’alerte de A'],
        [harness.id('admin').toHexString(), 'admin', 'Avis de l’administrateur'],
      ]);
      for (const comment of detail.body.alert.comments as Array<{ createdAt: string }>) {
        const at = Date.parse(comment.createdAt);
        expect(at).toBeGreaterThanOrEqual(startedAt - 1_000);
        expect(at).toBeLessThanOrEqual(Date.now());
      }
      const other = await reader.get(`/api/v1/alerts/${alertOfB}`).expect(200);
      expect(other.body.alert.comments).toHaveLength(1);
      expect(other.body.alert.comments[0].authorId).toBe(harness.id('analystA').toHexString());
    }
    // L'affectation n'a pas bougé ; l'historique trace chaque commentaire avec son auteur.
    expect(harness.row(alertOfA).assignedTo).toEqual(harness.id('analystA'));
    expect(harness.row(alertOfA).history.filter((entry) => entry.action === 'comment').map((entry) => entry.changedByName))
      .toEqual(['analystB', 'admin']);
  });

  it('commenter l’alerte d’un collègue ne donne aucun droit sur son statut, son affectation ni sa réouverture', async () => {
    const harness = makeHarness();
    const analystB = await harness.agent('analystB');
    const alertId = harness.insertAlert({ assignedTo: 'analystA' });
    const resolvedId = harness.insertAlert({ assignedTo: 'analystA', status: 'resolved' });

    await operations.comment(analystB, alertId).expect(201);
    const afterComment = copy(harness.row(alertId));
    for (const response of [
      await operations.status(analystB, alertId),
      await operations.takeOver(analystB, alertId, harness.id('analystB')),
      await operations.release(analystB, alertId),
      await analystB.patch(`/api/v1/alerts/${alertId}/status`).set(csrf).send({ status: 'resolved', justification: 'Je commente donc je résous.' }),
      await operations.reopen(analystB, resolvedId),
    ]) {
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('ALERT_ASSIGNED_TO_OTHER');
    }
    expect(harness.row(alertId)).toEqual(afterComment);
    expect(harness.row(resolvedId).status).toBe('resolved');
    expect(logEntries.filter((entry) => entry.event === 'alerts.modification_refused')).toHaveLength(5);
  });

  it('auteur et date sont fixés par le serveur : un client ne peut ni les fournir ni usurper un autre auteur', async () => {
    const harness = makeHarness();
    const analystB = await harness.agent('analystB');
    const alertId = harness.insertAlert({ assignedTo: 'analystA' });
    for (const body of [
      { text: 'Faux auteur', authorId: harness.id('admin').toHexString() },
      { text: 'Fausse date', createdAt: '2020-01-01T00:00:00Z' },
      { text: 'Faux nom', authorName: 'admin' },
    ]) {
      const response = await analystB.post(`/api/v1/alerts/${alertId}/comments`).set(csrf).send(body);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('INVALID_ALERT_COMMENT');
    }
    expect(harness.row(alertId).comments).toBeUndefined();
  });

  it('un commentaire existant ne peut être ni modifié ni supprimé, par personne', async () => {
    const harness = makeHarness();
    const [analystA, analystB, admin] = await Promise.all(
      (['analystA', 'analystB', 'admin'] as const).map((account) => harness.agent(account)),
    );
    const alertId = harness.insertAlert({ assignedTo: 'analystA' });
    await analystB.post(`/api/v1/alerts/${alertId}/comments`).set(csrf).send({ text: 'Commentaire original' }).expect(201);
    // Copie figée (JSON : identifiants en hexadécimal, dates en ISO) de l'état initial.
    const snapshot = () => JSON.parse(JSON.stringify(harness.row(alertId).comments)) as Array<{ _id: string }>;
    const original = snapshot();
    const commentId = original[0]!._id;

    for (const client of [analystA, analystB, admin]) {
      for (const response of [
        await client.patch(`/api/v1/alerts/${alertId}/comments/${commentId}`).set(csrf).send({ text: 'Modifié' }),
        await client.put(`/api/v1/alerts/${alertId}/comments/${commentId}`).set(csrf).send({ text: 'Remplacé' }),
        await client.delete(`/api/v1/alerts/${alertId}/comments/${commentId}`).set(csrf),
        await client.delete(`/api/v1/alerts/${alertId}/comments`).set(csrf),
        await client.patch(`/api/v1/alerts/${alertId}/comments`).set(csrf).send({ text: 'Modifié' }),
      ]) {
        expect(response.status).toBe(404);
      }
    }
    expect(snapshot()).toEqual(original);
    expect(original).toHaveLength(1);
  });

  it('la règle du workflow est inchangée : aucun commentaire sur une alerte résolue, quel que soit l’auteur', async () => {
    const harness = makeHarness();
    const [analystA, analystB, admin] = await Promise.all(
      (['analystA', 'analystB', 'admin'] as const).map((account) => harness.agent(account)),
    );
    const resolvedId = harness.insertAlert({ assignedTo: 'analystA', status: 'resolved' });
    for (const client of [analystA, analystB, admin]) {
      const response = await operations.comment(client, resolvedId);
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('ALERT_RESOLVED');
    }
    expect(harness.row(resolvedId).comments).toBeUndefined();
  });

  it('le commentaire d’un collègue est journalisé avec son auteur et l’analyste affecté, sans son texte', async () => {
    const harness = makeHarness();
    const analystB = await harness.agent('analystB');
    const alertId = harness.insertAlert({ assignedTo: 'analystA' });
    await operations.comment(analystB, alertId).expect(201);
    const entry = logEntries.find((candidate) => candidate.event === 'alerts.commented');
    expect(entry).toMatchObject({
      level: 'info', actorId: harness.id('analystB').toHexString(), role: 'analyst', targetId: alertId,
      previousAssigneeId: harness.id('analystA').toHexString(), assigneeId: harness.id('analystA').toHexString(),
    });
    expect(formatSecurityLogLine(entry!)).not.toContain('4242');
  });

  it('concurrence (20 manches) : deux analystes commentent la même alerte en même temps, aucun commentaire n’est perdu', async () => {
    for (let round = 0; round < 20; round += 1) {
      const harness = makeHarness();
      const [analystA, analystB] = await Promise.all([harness.agent('analystA'), harness.agent('analystB')]);
      const alertId = harness.insertAlert({ assignedTo: 'analystA' });
      const responses = await Promise.all([
        analystA.post(`/api/v1/alerts/${alertId}/comments`).set(csrf).send({ text: `A ${round}` }),
        analystB.post(`/api/v1/alerts/${alertId}/comments`).set(csrf).send({ text: `B ${round}` }),
      ]);
      expect(responses.map((response) => response.status)).toEqual([201, 201]);
      const comments = harness.row(alertId).comments!;
      expect(comments.map((comment) => comment.text).sort()).toEqual([`A ${round}`, `B ${round}`]);
      expect(new Set(comments.map((comment) => comment.authorId.toHexString())))
        .toEqual(new Set([harness.id('analystA').toHexString(), harness.id('analystB').toHexString()]));
      expect(harness.row(alertId).assignedTo).toEqual(harness.id('analystA'));
    }
  });
});
