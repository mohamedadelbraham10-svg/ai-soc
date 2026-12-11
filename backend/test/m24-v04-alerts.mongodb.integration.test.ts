// Mission 24 (V-04) : restriction des modifications d'alertes, vérifiée sur MongoDB réel, avec de
// vraies requêtes HTTP concurrentes. Exécutée seulement avec AI_SOC_MONGODB_TEST_URI, sur une base
// ai_soc_m21b_m24v04_t_<uuid> créée puis supprimée par le harnais audité (URI locale, base vide,
// marqueur de propriété). Comptes et alertes synthétiques, limités à cette base temporaire.
import expressSession from 'express-session';
import request from 'supertest';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import type { AlertDocument } from '../src/modules/alerts/alerts.types.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const password = 'm24-v04-mongodb-password';
const rounds = 25;
/** Délai ajouté après chaque lecture d'alerte : deux requêtes simultanées lisent avant d'écrire. */
const readDelayMs = 10;

/**
 * Base réelle dont la collection alerts est instrumentée : chaque lecture d'alerte rend la main
 * après `readDelayMs` (les deux requêtes concurrentes lisent donc le même état avant d'écrire), et
 * chaque écriture conditionnelle refusée par MongoDB (état changé depuis la lecture) est comptée.
 * Les opérations restent exécutées par MongoDB ; seul l'ordonnancement est forcé.
 */
function withForcedInterleaving(database: Db, counters: { conflicts: number }): Db {
  const wrap = (collection: object) => new Proxy(collection, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== 'function') return value;
      if (property === 'findOne') {
        return async (...args: unknown[]) => {
          const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          await new Promise((resolve) => setTimeout(resolve, readDelayMs));
          return result;
        };
      }
      if (property === 'updateOne') {
        return async (...args: unknown[]) => {
          const result = await (value as (...a: unknown[]) => Promise<{ matchedCount: number }>).apply(target, args);
          if (result.matchedCount === 0) counters.conflicts += 1;
          return result;
        };
      }
      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
  return new Proxy(database, {
    get(target, property) {
      if (property === 'collection') {
        return (name: string, ...rest: unknown[]) => {
          const collection = target.collection(name, ...(rest as []));
          return name === 'alerts' ? wrap(collection) : collection;
        };
      }
      const value = Reflect.get(target, property) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** Envoie deux requêtes ensemble, dans un ordre qui alterne d'une manche à l'autre. */
async function concurrently<T>(round: number, first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> {
  if (round % 2 === 0) return Promise.all([first(), second()]);
  const [b, a] = await Promise.all([second(), first()]);
  return [a, b];
}

testSuite('Mission 24 (V-04) — modifications d’alertes sur MongoDB isolée', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let restoreSink: () => void = () => undefined;
  const logEntries: SecurityLogEntry[] = [];
  const ids: Record<'admin' | 'analystA' | 'analystB', ObjectId> = {} as never;
  let agents: Record<'admin' | 'analystA' | 'analystB', ReturnType<typeof request.agent>>;
  const counters = { conflicts: 0 };

  beforeAll(async () => {
    restoreSink = setSecurityLogSink((entry) => logEntries.push(entry));
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'm24v04');
    db = temporaryDatabase.db;
    await new AlertsRepository(db).ensureIndexes();
    const users = new UserRepository(db);
    await users.ensureIndexes();
    const hash = await hashPassword(password);
    for (const [key, role] of [['admin', 'admin'], ['analystA', 'analyst'], ['analystB', 'analyst']] as const) {
      const user = await users.create({ email: `${key.toLowerCase()}@m24-v04.test`, displayName: key, passwordHash: hash, role });
      ids[key] = user._id;
    }
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: temporaryDatabase.databaseName, frontendOrigin,
      sessionSecret: 'm24-v04-mongodb-session-secret-long-enough',
      sessionStoreHmacKey: 'm24-v04-mongodb-session-hmac-key-long-enough', isProduction: false,
    };
    const app = createApp({
      db, users, imports: {} as ImportsRepository, alerts: new AlertsRepository(withForcedInterleaving(db, counters)),
      sessionStore: new expressSession.MemoryStore(), config,
    });
    agents = {} as typeof agents;
    for (const key of ['admin', 'analystA', 'analystB'] as const) {
      agents[key] = request.agent(app);
      await agents[key].post('/api/v1/auth/login').set(csrf).send({ email: `${key.toLowerCase()}@m24-v04.test`, password }).expect(200);
    }
  }, 60_000);

  afterAll(async () => {
    restoreSink();
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  async function insertAlert(assignedTo?: ObjectId): Promise<string> {
    const at = new Date(Date.now() - 60_000);
    const document: AlertDocument = {
      _id: new ObjectId(), predictionId: new ObjectId(), eventId: new ObjectId(),
      title: 'Alerte synthétique V-04', description: 'Flux de test', score: 0.8, threshold: 0.5, priority: 'high',
      status: 'open', createdAt: at, updatedAt: at,
      ...(assignedTo ? { assignedTo, assignedBy: ids.admin, assignedAt: at } : {}),
      history: [{ action: 'created', previousStatus: 'open', newStatus: 'open', changedBy: ids.admin, changedByName: 'admin', changedAt: at }],
    };
    await db.collection<AlertDocument>('alerts').insertOne(document);
    return document._id.toHexString();
  }

  const stored = (alertId: string) => db.collection<AlertDocument>('alerts').findOne({ _id: new ObjectId(alertId) });

  it('refus réels : l’alerte d’un collègue reste intacte en base, chaque refus est journalisé ; seul un commentaire est accepté', async () => {
    const alertId = await insertAlert(ids.analystA);
    const before = await stored(alertId);
    const responses = await Promise.all([
      agents.analystB.patch(`/api/v1/alerts/${alertId}/status`).set(csrf).send({ status: 'investigating' }),
      agents.analystB.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: ids.analystB.toHexString() }),
      agents.analystA.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: ids.analystB.toHexString() }),
    ]);
    expect(responses.map((response) => [response.status, response.body.error?.code])).toEqual([
      [403, 'ALERT_ASSIGNED_TO_OTHER'],
      [403, 'ALERT_ASSIGNED_TO_OTHER'],
      [403, 'ASSIGNMENT_FORBIDDEN'],
    ]);
    expect(await stored(alertId)).toEqual(before);
    expect(logEntries.filter((entry) => entry.event === 'alerts.modification_refused' && entry.targetId === alertId)).toHaveLength(3);
    // En revanche, B peut commenter l'alerte de A : seul le commentaire est ajouté.
    await agents.analystB.post(`/api/v1/alerts/${alertId}/comments`).set(csrf).send({ text: 'Avis de B' }).expect(201);
    const afterComment = (await stored(alertId))!;
    expect(afterComment.comments?.map((comment) => [comment.authorId.toHexString(), comment.text])).toEqual([[ids.analystB.toHexString(), 'Avis de B']]);
    expect(afterComment).toMatchObject({ status: before!.status, assignedTo: ids.analystA });
  });

  it(`concurrence (${rounds} manches) : deux analystes prennent la même alerte, un seul l’obtient`, async () => {
    const winners = new Set<string>();
    const conflictsBefore = counters.conflicts;
    for (let round = 0; round < rounds; round += 1) {
      const alertId = await insertAlert();
      const responses = await concurrently(
        round,
        async () => agents.analystA.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: ids.analystA.toHexString() }),
        async () => agents.analystB.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: ids.analystB.toHexString() }),
      );
      const statuses = responses.map((response) => response.status);
      expect([...statuses].sort()).toEqual([200, 403]);
      const winner = statuses[0] === 200 ? ids.analystA : ids.analystB;
      const document = await stored(alertId);
      expect(document?.assignedTo).toEqual(winner);
      expect(document?.history.filter((entry) => entry.action === 'assigned')).toHaveLength(1);
      expect(logEntries.filter((entry) => entry.event === 'alerts.assignment_changed' && entry.targetId === alertId)).toHaveLength(1);
      winners.add(winner.toHexString());
    }
    // Les deux ordres ont gagné au moins une fois, et MongoDB a réellement refusé des écritures
    // fondées sur un état périmé (chemin « conflit, relecture, nouveau contrôle »).
    expect(winners.size).toBe(2);
    expect(counters.conflicts - conflictsBefore).toBeGreaterThan(0);
  }, 60_000);

  it(`concurrence (${rounds} manches) : l’analyste affecté change le statut pendant que l’administrateur réaffecte`, async () => {
    const outcomes = { applied: 0, refused: 0 };
    const conflictsBefore = counters.conflicts;
    for (let round = 0; round < rounds; round += 1) {
      const alertId = await insertAlert(ids.analystA);
      const [statusChange, reassignment] = await concurrently(
        round,
        async () => agents.analystA.patch(`/api/v1/alerts/${alertId}/status`).set(csrf).send({ status: 'investigating' }),
        async () => agents.admin.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: ids.analystB.toHexString() }),
      );
      expect(reassignment.status).toBe(200);
      expect([200, 403]).toContain(statusChange.status);
      const history = (await stored(alertId))!.history;
      const statusIndex = history.findIndex((entry) => entry.action === 'status_changed' && entry.changedBy.equals(ids.analystA));
      const reassignedIndex = history.findIndex((entry) => entry.action === 'reassigned');
      expect(reassignedIndex).toBeGreaterThan(0);
      if (statusChange.status === 200) {
        // Accepté seulement s'il a été appliqué quand A était encore l'analyste affecté.
        outcomes.applied += 1;
        expect(statusIndex).toBeGreaterThan(0);
        expect(statusIndex).toBeLessThan(reassignedIndex);
      } else {
        outcomes.refused += 1;
        expect(statusChange.body.error.code).toBe('ALERT_ASSIGNED_TO_OTHER');
        expect(statusIndex).toBe(-1);
      }
    }
    expect(outcomes.applied + outcomes.refused).toBe(rounds);
    expect(outcomes.applied).toBeGreaterThan(0);
    expect(outcomes.refused).toBeGreaterThan(0);
    expect(counters.conflicts - conflictsBefore).toBeGreaterThan(0);
  }, 60_000);

  it(`concurrence (${rounds} manches) : un collègue commente pendant que l’affecté change le statut et que l’administrateur réaffecte`, async () => {
    // Décision de clôture : tout analyste commente, même l'alerte d'un collègue. Le commentaire ne
    // doit jamais être perdu ni écraser une autre modification, et ne donne aucun autre droit.
    const conflictsBefore = counters.conflicts;
    for (let round = 0; round < rounds; round += 1) {
      const alertId = await insertAlert(ids.analystA);
      const [comment, statusChange, reassignment, refusedStatus] = await Promise.all([
        agents.analystB.post(`/api/v1/alerts/${alertId}/comments`).set(csrf).send({ text: `Note de B ${round}` }),
        agents.analystA.patch(`/api/v1/alerts/${alertId}/status`).set(csrf).send({ status: 'investigating' }),
        agents.admin.patch(`/api/v1/alerts/${alertId}/assignment`).set(csrf).send({ analystId: ids.analystB.toHexString() }),
        // B commente, mais ne peut pas changer le statut tant que l'alerte est à A.
        round % 2 === 0
          ? agents.analystB.patch(`/api/v1/alerts/${alertId}/status`).set(csrf).send({ status: 'resolved', justification: 'x' })
          : Promise.resolve(null),
      ]);
      expect(comment.status).toBe(201);
      expect(reassignment.status).toBe(200);
      expect([200, 403]).toContain(statusChange.status);
      const document = (await stored(alertId))!;
      // Le commentaire est conservé, une seule fois, avec son auteur.
      expect(document.comments ?? []).toHaveLength(1);
      expect(document.comments![0]!.authorId).toEqual(ids.analystB);
      expect(document.comments![0]!.text).toBe(`Note de B ${round}`);
      expect(document.history.filter((entry) => entry.action === 'comment')).toHaveLength(1);
      expect(document.assignedTo).toEqual(ids.analystB);
      // Le changement de statut de A n'est accepté qu'appliqué avant la réaffectation.
      const statusIndex = document.history.findIndex((entry) => entry.action === 'status_changed' && entry.changedBy.equals(ids.analystA));
      const reassignedIndex = document.history.findIndex((entry) => entry.action === 'reassigned');
      if (statusChange.status === 200) expect(statusIndex).toBeLessThan(reassignedIndex);
      else expect(statusIndex).toBe(-1);
      // Avant la réaffectation, B (simple commentateur) ne peut pas résoudre l'alerte de A ; après,
      // elle est à lui : le résultat doit être cohérent avec l'historique.
      if (refusedStatus) {
        const resolvedByB = document.history.findIndex((entry) => entry.action === 'status_changed' && entry.newStatus === 'resolved');
        if (refusedStatus.status === 200) expect(resolvedByB).toBeGreaterThan(reassignedIndex);
        else {
          expect(refusedStatus.status === 403 || refusedStatus.status === 409).toBe(true);
          expect(resolvedByB).toBe(-1);
        }
      }
    }
    expect(counters.conflicts - conflictsBefore).toBeGreaterThan(0);
  }, 120_000);
});
