import { ObjectId, type Db, type Document } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import type { AlertDocument } from '../src/modules/alerts/alerts.types.js';
import { getAlertPriority } from '../src/modules/alerts/alerts.priority.js';

function makeDb() {
  const rows = new Map<string, AlertDocument>();
  const indexes: Array<{ keys: Document; options?: Document }> = [];
  const listCursor: {
    sort: ReturnType<typeof vi.fn>;
    skip: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    toArray: ReturnType<typeof vi.fn>;
    maxTimeMS: ReturnType<typeof vi.fn>;
  } = {
    maxTimeMS: vi.fn(() => listCursor),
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
      if ('eventId' in filter && options?.upsert) {
        // Simule les deux index uniques (eventId partiel et predictionId) de MongoDB.
        const inserted = update.$setOnInsert as AlertDocument;
        const sameEvent = () => [...rows.values()].find((row) => row.eventId.equals(filter.eventId as ObjectId));
        if (sameEvent()) return { upsertedCount: 0, modifiedCount: 0 };
        await Promise.resolve();
        if (sameEvent()) {
          throw Object.assign(new Error('E11000 eventId'), { code: 11000, keyPattern: { eventId: 1 } });
        }
        if ([...rows.values()].some((row) => row.predictionId.equals(inserted.predictionId))) {
          throw Object.assign(new Error('E11000 predictionId'), { code: 11000, keyPattern: { predictionId: 1 } });
        }
        rows.set(inserted._id.toHexString(), inserted);
        return { upsertedCount: 1, modifiedCount: 0 };
      }

      const current = rows.get((filter._id as ObjectId).toHexString());
      if (!current
        || current.updatedAt.getTime() !== (filter.updatedAt as Date).getTime()
        || current.history !== filter.history) {
        return { upsertedCount: 0, modifiedCount: 0 };
      }
      Object.assign(current, update.$set);
      if (update.$unset) {
        for (const key of Object.keys(update.$unset as Document)) delete current[key as keyof AlertDocument];
      }
      const pushed = update.$push as Record<string, unknown> | undefined;
      if (pushed?.history) current.history.push(pushed.history as AlertDocument['history'][number]);
      if (pushed?.comments) {
        current.comments ??= [];
        current.comments.push(pushed.comments as NonNullable<AlertDocument['comments']>[number]);
      }
      return { upsertedCount: 0, modifiedCount: 1 };
    }),
    findOne: vi.fn(async (filter: Document) => {
      if ('eventId' in filter) {
        return [...rows.values()]
          .filter((row) => row.eventId.equals(filter.eventId as ObjectId))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null;
      }
      if ('predictionId' in filter) {
        return [...rows.values()].find((row) => row.predictionId.equals(filter.predictionId as ObjectId)) ?? null;
      }
      if ('role' in filter) {
        return {
          _id: filter._id,
          displayName: 'Analyst',
          role: 'analyst',
          active: true,
        };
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

  it('relit l’alerte existante après une collision E11000 sur predictionId', async () => {
    const { db, collection, rows } = makeDb();
    const repository = new AlertsRepository(db);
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
    const first = await repository.createFromPrediction(input);
    collection.updateOne.mockImplementationOnce(async () => {
      throw Object.assign(new Error('E11000 predictionId'), { code: 11000, keyPattern: { predictionId: 1 } });
    });

    await expect(repository.createFromPrediction(input)).resolves.toMatchObject({ id: first?.id });
    expect(rows.size).toBe(1);
  });

  it('ne masque ni une collision sur une clé inattendue, ni une erreur MongoDB, ni une incohérence', async () => {
    const { db, collection } = makeDb();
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
    const unexpected = Object.assign(new Error('E11000 other'), { code: 11000, keyPattern: { title: 1 } });
    collection.updateOne.mockImplementationOnce(async () => { throw unexpected; });
    await expect(repository.createFromPrediction(input)).rejects.toBe(unexpected);

    const network = Object.assign(new Error('network'), { code: 6 });
    collection.updateOne.mockImplementationOnce(async () => { throw network; });
    await expect(repository.createFromPrediction(input)).rejects.toBe(network);

    // Collision predictionId alors qu'aucune alerte n'existe pour l'événement : erreur d'origine conservée.
    const orphanCollision = Object.assign(new Error('E11000 predictionId'), { code: 11000, keyPattern: { predictionId: 1 } });
    collection.updateOne.mockImplementationOnce(async () => { throw orphanCollision; });
    await expect(repository.createFromPrediction(input)).rejects.toBe(orphanCollision);
  });

  it('ne modifie jamais une alerte existante lors d’une nouvelle création pour le même événement', async () => {
    const { db, rows } = makeDb();
    const repository = new AlertsRepository(db);
    const eventId = new ObjectId();
    const base = { eventId, triggeredBy: new ObjectId(), triggeredByName: 'Initiateur', anomaly: true, threshold: 0.5 };
    const first = await repository.createFromPrediction({ ...base, id: new ObjectId(), score: 0.6, createdAt: new Date('2026-11-06T12:00:00Z') });
    const original = [...rows.values()][0]!;
    const before = {
      id: original._id.toHexString(),
      predictionId: original.predictionId.toHexString(),
      score: original.score,
      createdAt: original.createdAt.getTime(),
      updatedAt: original.updatedAt.getTime(),
      history: original.history.length,
    };

    const second = await repository.createFromPrediction({ ...base, id: new ObjectId(), score: 0.99, createdAt: new Date('2026-11-07T12:00:00Z') });

    expect(second).toEqual(first);
    const after = [...rows.values()][0]!;
    expect(rows.size).toBe(1);
    expect({
      id: after._id.toHexString(),
      predictionId: after.predictionId.toHexString(),
      score: after.score,
      createdAt: after.createdAt.getTime(),
      updatedAt: after.updatedAt.getTime(),
      history: after.history.length,
    }).toEqual(before);
  });

  it('ne crée jamais une deuxième alerte pour un même événement, même avec une autre prédiction', async () => {
    const { db, rows } = makeDb();
    const repository = new AlertsRepository(db);
    const eventId = new ObjectId();
    const base = {
      eventId,
      triggeredBy: new ObjectId(),
      triggeredByName: 'Initiateur',
      anomaly: true,
      score: 0.8,
      threshold: 0.5,
      createdAt: new Date('2026-11-06T12:00:00.000Z'),
    };

    const first = await repository.createFromPrediction({ ...base, id: new ObjectId() });
    const second = await repository.createFromPrediction({ ...base, id: new ObjectId() });

    expect(second?.id).toBe(first?.id);
    expect(second?.predictionId).toBe(first?.predictionId);
    expect(rows.size).toBe(1);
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
      changedByName: 'Analyst', actorRole: 'admin',
      comment: 'Prise en charge',
    });
    await repository.assign({
      id: new ObjectId(created!.id),
      assignedTo: analystId,
      changedBy: actorId,
      changedByName: 'Analyst', actorRole: 'admin',
    });
    await repository.updateStatus({
      id: new ObjectId(created!.id),
      status: 'resolved',
      changedBy: actorId,
      changedByName: 'Analyst', actorRole: 'admin',
      comment: 'Analyse terminée',
    });

    const stored = rows.get(created!.id)!;
    const history = await repository.getHistory(new ObjectId(created!.id));
    expect(stored.status).toBe('resolved');
    expect(stored.assignedTo).toEqual(analystId);
    expect(stored.assignedBy).toEqual(actorId);
    expect(stored.assignedAt).toBeInstanceOf(Date);
    expect(stored.resolvedAt).toBeInstanceOf(Date);
    expect(history).toHaveLength(4);
    expect(history?.map((entry) => [entry.previousStatus, entry.newStatus])).toEqual([
      ['open', 'open'],
      ['open', 'investigating'],
      ['investigating', 'investigating'],
      ['investigating', 'resolved'],
    ]);
    expect(history?.[2]).toMatchObject({
      action: 'assigned',
      changedBy: actorId.toHexString(),
      previousAssigneeId: null,
      newAssigneeId: analystId.toHexString(),
    });
  });

  it('impose les transitions autorisées et réserve la réouverture à une action explicite', async () => {
      const { db, rows } = makeDb();
      const repository = new AlertsRepository(db);
      const created = await repository.createFromPrediction({
        id: new ObjectId(),
        eventId: new ObjectId(),
        triggeredBy: new ObjectId(),
        triggeredByName: 'Initiateur',
        anomaly: true,
        score: 0.8,
        threshold: 0.5,
        createdAt: new Date(),
      });
      const id = new ObjectId(created!.id);
      const actor = new ObjectId();
      const actorName = 'Analyst';

      await expect(repository.updateStatus({
        id, status: 'resolved', changedBy: actor, changedByName: actorName, actorRole: 'admin',
      })).rejects.toMatchObject({ code: 'JUSTIFICATION_REQUIRED' });
      await repository.updateStatus({ id, status: 'investigating', changedBy: actor, changedByName: actorName, actorRole: 'admin' });
      await repository.updateStatus({ id, status: 'open', changedBy: actor, changedByName: actorName, actorRole: 'admin' });
      await repository.updateStatus({
        id,
        status: 'resolved',
        changedBy: actor,
        changedByName: actorName, actorRole: 'admin',
        justification: 'Le traitement direct est justifié.',
      });
      await expect(repository.updateStatus({
        id, status: 'open', changedBy: actor, changedByName: actorName, actorRole: 'admin',
      })).rejects.toMatchObject({ code: 'ALERT_RESOLVED' });
      await repository.reopen({ id, changedBy: actor, changedByName: actorName, actorRole: 'admin' });

      const stored = rows.get(created!.id)!;
      expect(stored.status).toBe('investigating');
      expect(stored.resolvedAt).toBeUndefined();
      expect(stored.history.map((entry) => entry.action)).toEqual([
        'created',
        'status_changed',
        'status_changed',
        'status_changed',
        'reopened',
      ]);
  });

  it('Mission 22B : refuse toute modification d’une alerte résolue avec ALERT_RESOLVED, sans rien écrire', async () => {
      const { db, rows } = makeDb();
      const repository = new AlertsRepository(db);
      const created = await repository.createFromPrediction({
        id: new ObjectId(),
        eventId: new ObjectId(),
        triggeredBy: new ObjectId(),
        triggeredByName: 'Initiateur',
        anomaly: true,
        score: 0.8,
        threshold: 0.5,
        createdAt: new Date(),
      });
      const id = new ObjectId(created!.id);
      const actor = new ObjectId();
      const actorName = 'Analyst';

      // Même statut demandé sur une alerte non résolue : reste INVALID_TRANSITION.
      await expect(repository.updateStatus({ id, status: 'open', changedBy: actor, changedByName: actorName, actorRole: 'admin' }))
        .rejects.toMatchObject({ code: 'INVALID_TRANSITION' });

      await repository.updateStatus({
        id, status: 'resolved', changedBy: actor, changedByName: actorName, actorRole: 'admin', justification: 'Faux positif confirmé.',
      });
      const historyLength = rows.get(created!.id)!.history.length;

      for (const status of ['open', 'investigating', 'resolved'] as const) {
        await expect(repository.updateStatus({
          id, status, changedBy: actor, changedByName: actorName, actorRole: 'admin', justification: 'x',
        })).rejects.toMatchObject({ code: 'ALERT_RESOLVED' });
      }
      await expect(repository.addComment({ id, text: 'Commentaire tardif', authorId: actor, authorName: actorName, actorRole: 'admin' }))
        .rejects.toMatchObject({ code: 'ALERT_RESOLVED' });
      await expect(repository.assign({ id, assignedTo: null, changedBy: actor, changedByName: actorName, actorRole: 'admin' }))
        .rejects.toMatchObject({ code: 'ALERT_RESOLVED' });

      const stored = rows.get(created!.id)!;
      expect(stored.status).toBe('resolved');
      expect(stored.history).toHaveLength(historyLength);
      expect(stored.comments ?? []).toHaveLength(0);

      // La réouverture explicite reste possible, puis les modifications redeviennent autorisées.
      await repository.reopen({ id, changedBy: actor, changedByName: actorName, actorRole: 'admin' });
      await expect(repository.addComment({ id, text: 'Après réouverture', authorId: actor, authorName: actorName, actorRole: 'admin' }))
        .resolves.toMatchObject({ alert: { status: 'investigating' } });
  });

  it('conserve les commentaires et les relations alerte-événement-prédiction avec l’historique', async () => {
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
      const authorId = new ObjectId();
      await repository.addComment({
        id: new ObjectId(created!.id),
        text: 'Analyse complémentaire.',
        authorId,
        authorName: 'Analyst', actorRole: 'admin',
      });
      await repository.updateStatus({
        id: new ObjectId(created!.id),
        status: 'investigating',
        changedBy: authorId,
        changedByName: 'Analyst', actorRole: 'admin',
      });

      const stored = rows.get(created!.id)!;
      const detail = await repository.findById(new ObjectId(created!.id));
      expect(stored.eventId).toEqual(input.eventId);
      expect(stored.predictionId).toEqual(input.id);
      expect(detail?.comments).toHaveLength(1);
      expect(detail?.comments[0]).toMatchObject({
        alertId: created!.id,
        text: 'Analyse complémentaire.',
        authorId: authorId.toHexString(),
        authorName: 'Analyst',
      });
      expect(detail?.history.map((entry) => entry.action)).toEqual(['created', 'comment', 'status_changed']);
  });

  it('ne considère que les analystes actifs comme affectables', async () => {
      const { db, collection } = makeDb();
      const repository = new AlertsRepository(db);
      const analystId = new ObjectId();

      await expect(repository.isAssignableAnalyst(analystId)).resolves.toBe(true);
      expect(collection.findOne).toHaveBeenCalledWith({
        _id: analystId,
        active: true,
        role: 'analyst',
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

describe('getAlertPriority (Mission 25B : part de la plage ]seuil, 1])', () => {
  // Seuil 0,5 : plage utile de largeur 0,5 ; bornes à 0,625 / 0,75 / 0,875.
  it.each([
    [0.5000001, 0.5, 'low'],
    [0.6249999, 0.5, 'low'],
    [0.625, 0.5, 'medium'],
    [0.7499999, 0.5, 'medium'],
    [0.75, 0.5, 'high'],
    [0.8749999, 0.5, 'high'],
    [0.875, 0.5, 'critical'],
    [1, 0.5, 'critical'],
  ] as const)('classe le score %s avec le seuil %s comme %s', (score, threshold, expected) => {
    expect(getAlertPriority(score, threshold)).toBe(expected);
  });

  it('applique les mêmes parts de plage au seuil réel du modèle de démonstration', () => {
    const threshold = 0.5566798739756987;
    const width = 1 - threshold;
    expect(getAlertPriority(threshold + width * 0.25, threshold)).toBe('medium');
    expect(getAlertPriority(threshold + width * 0.5, threshold)).toBe('high');
    expect(getAlertPriority(threshold + width * 0.75, threshold)).toBe('critical');
    // Scores mesurés en Mission 25 : transfert de 10 Go (0,704) et valeurs extrêmes (0,731).
    expect(getAlertPriority(0.7035, threshold)).toBe('medium');
    expect(getAlertPriority(0.7313, threshold)).toBe('medium');
    expect(getAlertPriority(0.5635, threshold)).toBe('low');
  });

  it.each([
    ['score égal au seuil', 0.5, 0.5],
    ['score sous le seuil', 0.4, 0.5],
    ['score non fini', Number.NaN, 0.5],
    ['seuil non fini', 0.9, Number.POSITIVE_INFINITY],
    ['seuil au maximum du domaine', 1, 1],
  ] as const)('reste en priorité low pour un %s', (_label, score, threshold) => {
    expect(getAlertPriority(score, threshold)).toBe('low');
  });

  it('borne un score hors domaine (> 1) au niveau critical sans erreur', () => {
    expect(getAlertPriority(1.5, 0.5)).toBe('critical');
  });
});
