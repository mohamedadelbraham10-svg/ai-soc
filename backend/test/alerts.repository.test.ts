import { ObjectId, type Db, type Document } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import type { AlertDocument } from '../src/modules/alerts/alerts.types.js';
import { getAlertPriority } from '../src/modules/alerts/alerts.priority.js';

function makeDb() {
  const rows = new Map<string, AlertDocument>();
  const indexes: Array<{ keys: Document; options?: Document }> = [];
  let listCursor: {
    sort: ReturnType<typeof vi.fn>;
    skip: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    toArray: ReturnType<typeof vi.fn>;
  };
  listCursor = {
    sort: vi.fn(() => listCursor),
    skip: vi.fn(() => listCursor),
    limit: vi.fn(() => listCursor),
    toArray: vi.fn(async () => [...rows.values()]),
  };
  const collection = {
    createIndex: vi.fn(async (keys: Document, options?: Document) => {
      indexes.push({ keys, options });
      return 'index';
    }),
    updateOne: vi.fn(async (filter: Document, update: Document, options?: Document) => {
      if ('predictionId' in filter) {
        const key = (filter.predictionId as ObjectId).toHexString();
        const current = [...rows.values()].find((row) => row.predictionId.toHexString() === key);
        if (!current && options?.upsert) {
          await Promise.resolve();
          const concurrentInsert = [...rows.values()].find((row) => row.predictionId.toHexString() === key);
          if (concurrentInsert) throw Object.assign(new Error('duplicate prediction'), { code: 11000 });
          rows.set((update.$setOnInsert as AlertDocument)._id.toHexString(), update.$setOnInsert as AlertDocument);
          return { upsertedCount: 1, modifiedCount: 0 };
        }
        return { upsertedCount: 0, modifiedCount: 0 };
      }

      const current = rows.get((filter._id as ObjectId).toHexString());
      if (!current
        || current.updatedAt.getTime() !== (filter.updatedAt as Date).getTime()
        || current.history !== filter.history) {
        return { upsertedCount: 0, modifiedCount: 0 };
      }
      Object.assign(current, update.$set);
      if (update.$unset && 'assignedTo' in (update.$unset as Document)) delete current.assignedTo;
      if (update.$unset && 'resolvedAt' in (update.$unset as Document)) delete current.resolvedAt;
      current.history.push((update.$push as { history: AlertDocument['history'][number] }).history);
      return { upsertedCount: 0, modifiedCount: 1 };
    }),
    findOne: vi.fn(async (filter: Document) => {
      if ('predictionId' in filter) {
        return [...rows.values()].find((row) => row.predictionId.equals(filter.predictionId as ObjectId)) ?? null;
      }
      return rows.get((filter._id as ObjectId).toHexString()) ?? null;
    }),
    find: vi.fn(() => listCursor),
    countDocuments: vi.fn(async () => rows.size),
  };
  const db = { collection: vi.fn(() => collection) } as unknown as Db;
  return { db, collection, indexes, rows, listCursor };
}

describe('AlertsRepository', () => {
  it('ne crée pas d’alerte pour une prédiction normale', async () => {
    const { db, collection } = makeDb();
    const repository = new AlertsRepository(db);

    await expect(repository.createFromPrediction({
      id: new ObjectId(),
      eventId: new ObjectId(),
      triggeredBy: new ObjectId(),
      triggeredByName: 'Initiateur',
      anomaly: false,
      score: 0.1,
      threshold: 0.5,
      createdAt: new Date(),
    })).resolves.toBeNull();
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  it('crée une alerte pour une anomalie et retourne la même alerte lors de requêtes concurrentes', async () => {
    const { db, rows, collection } = makeDb();
    const repository = new AlertsRepository(db);
    await repository.ensureIndexes();
    const input = {
      id: new ObjectId(),
      eventId: new ObjectId(),
      triggeredBy: new ObjectId(),
      triggeredByName: 'Initiateur',
      anomaly: true,
      score: 0.8,
      threshold: 0.5,
      createdAt: new Date('2026-11-06T12:00:00.000Z'),
    };

    const [first, second] = await Promise.all([
      repository.createFromPrediction(input),
      repository.createFromPrediction(input),
    ]);

    expect(first?.id).toBe(second?.id);
    expect(first).toMatchObject({
      predictionId: input.id.toHexString(),
      eventId: input.eventId.toHexString(),
      priority: 'high',
      status: 'open',
      score: input.score,
      threshold: input.threshold,
    });
    expect(rows.size).toBe(1);
    expect(collection.updateOne).toHaveBeenCalledTimes(2);
    expect(collection.createIndex).toHaveBeenCalledWith({ predictionId: 1 }, { unique: true });
  });

  it('enregistre les changements de statut, d’affectation et leurs commentaires sans écraser l’historique', async () => {
    const { db, rows } = makeDb();
    const repository = new AlertsRepository(db);
    const input = {
      id: new ObjectId(),
      eventId: new ObjectId(),
      triggeredBy: new ObjectId(),
      triggeredByName: 'Initiateur',
      anomaly: true,
      score: 0.8,
      threshold: 0.5,
      createdAt: new Date(),
    };
    const created = await repository.createFromPrediction(input);
    const analystId = new ObjectId();
    const actorId = new ObjectId();

    await repository.updateStatus({
      id: new ObjectId(created!.id),
      status: 'investigating',
      changedBy: actorId,
      changedByName: 'Analyst',
      comment: 'Prise en charge',
    });
    await repository.assign({
      id: new ObjectId(created!.id),
      assignedTo: analystId,
      changedBy: actorId,
      changedByName: 'Analyst',
      comment: 'Affectée à l’analyste',
    });
    await repository.updateStatus({
      id: new ObjectId(created!.id),
      status: 'resolved',
      changedBy: actorId,
      changedByName: 'Analyst',
      comment: 'Analyse terminée',
    });

    const stored = rows.get(created!.id)!;
    const history = await repository.getHistory(new ObjectId(created!.id));
    expect(stored.status).toBe('resolved');
    expect(stored.assignedTo).toEqual(analystId);
    expect(stored.resolvedAt).toBeInstanceOf(Date);
    expect(history).toHaveLength(4);
    expect(history?.map((entry) => [entry.previousStatus, entry.newStatus])).toEqual([
      ['open', 'open'],
      ['open', 'investigating'],
      ['investigating', 'investigating'],
      ['investigating', 'resolved'],
    ]);
    expect(history?.[2]).toMatchObject({
      changedBy: actorId.toHexString(),
      comment: 'Affectée à l’analyste',
      previousAssigneeId: null,
      newAssigneeId: analystId.toHexString(),
    });
  });

  it('applique les filtres validés et la pagination dans la requête MongoDB', async () => {
    const { db, collection, listCursor } = makeDb();
    const repository = new AlertsRepository(db);
    const assignedTo = new ObjectId();
    const from = new Date('2026-11-01T00:00:00.000Z');
    const to = new Date('2026-11-06T23:59:59.999Z');
    await repository.createFromPrediction({
      id: new ObjectId(),
      eventId: new ObjectId(),
      triggeredBy: new ObjectId(),
      triggeredByName: 'Initiateur',
      anomaly: true,
      score: 0.8,
      threshold: 0.5,
      createdAt: new Date(),
    });

    const page = await repository.list({
      filters: { status: 'open', priority: 'high', assignedTo, from, to, search: '[flow]' },
      page: 3,
      limit: 10,
    });

    expect(collection.find).toHaveBeenCalledWith(expect.objectContaining({
      status: 'open',
      priority: 'high',
      assignedTo,
      createdAt: { $gte: from, $lte: to },
      $or: [
        { title: /\[flow\]/i },
        { description: /\[flow\]/i },
      ],
    }));
    expect(listCursor.skip).toHaveBeenCalledWith(20);
    expect(listCursor.limit).toHaveBeenCalledWith(10);
    expect(page).toMatchObject({ page: 3, limit: 10, total: 1, totalPages: 1 });
  });
});

describe('getAlertPriority', () => {
  it.each([
    [0.59, 0.5, 'low'],
    [0.6, 0.5, 'medium'],
    [0.75, 0.5, 'high'],
    [1, 0.5, 'critical'],
  ] as const)('classe un écart score-seuil de %s - %s comme %s', (score, threshold, expected) => {
    expect(getAlertPriority(score, threshold)).toBe(expected);
  });
});
