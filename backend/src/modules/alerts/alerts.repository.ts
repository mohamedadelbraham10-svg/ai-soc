import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type {
  AlertAssignee,
  AlertDocument,
  AlertDto,
  AlertHistoryDto,
  AlertListOptions,
  AlertPage,
  AlertStats,
  AlertStatus,
  AlertPriority,
  AlertsStore,
} from './alerts.types.js';
import { alertPriorities, alertStatuses } from './alerts.types.js';
import { getAlertPriority } from './alerts.priority.js';

type UserRecord = {
  _id: ObjectId;
  displayName: string;
  role: 'admin' | 'analyst' | 'viewer';
  active: boolean;
};

export class AlertsRepository implements AlertsStore {
  constructor(private readonly db: Db) {}

  private get alerts(): Collection<AlertDocument> {
    return this.db.collection<AlertDocument>('alerts');
  }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.alerts.createIndex({ predictionId: 1 }, { unique: true }),
      this.alerts.createIndex({ createdAt: -1, _id: -1 }),
      this.alerts.createIndex({ status: 1, createdAt: -1 }),
      this.alerts.createIndex({ priority: 1, createdAt: -1 }),
      this.alerts.createIndex({ assignedTo: 1, createdAt: -1 }),
    ]);
  }

  async createFromPrediction(input: {
    id: ObjectId;
    eventId: ObjectId;
    triggeredBy: ObjectId;
    triggeredByName: string;
    anomaly: boolean;
    score: number;
    threshold: number;
    createdAt: Date;
  }): Promise<AlertDto | null> {
    if (!input.anomaly) return null;

    const now = new Date();
    const initialHistory = {
      previousStatus: 'open' as const,
      newStatus: 'open' as const,
      changedBy: input.triggeredBy,
      changedByName: input.triggeredByName,
      changedAt: now,
      comment: 'Alerte créée automatiquement à partir d’un signal d’anomalie.',
    };
    const document: AlertDocument = {
      _id: new ObjectId(),
      predictionId: input.id,
      eventId: input.eventId,
      title: 'Signal d’anomalie réseau',
      description: 'Le modèle a signalé ce flux comme atypique. Ce signal ne confirme pas une attaque.',
      score: input.score,
      threshold: input.threshold,
      priority: getAlertPriority(input.score, input.threshold),
      status: 'open',
      createdAt: input.createdAt,
      updatedAt: now,
      history: [initialHistory],
    };

    try {
      await this.alerts.updateOne(
        { predictionId: input.id },
        { $setOnInsert: document },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }

    const stored = await this.alerts.findOne({ predictionId: input.id });
    if (!stored) throw new Error('Alerte non disponible après une création idempotente.');
    return toAlertDto(stored);
  }

  async list(options: AlertListOptions): Promise<AlertPage> {
    const filter = toMongoFilter(options);
    const [documents, total] = await Promise.all([
      this.alerts.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((options.page - 1) * options.limit)
        .limit(options.limit)
        .toArray(),
      this.alerts.countDocuments(filter),
    ]);
    return {
      items: documents.map(toAlertDto),
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.ceil(total / options.limit),
    };
  }

  async findById(id: ObjectId): Promise<(AlertDto & { history: AlertHistoryDto[] }) | null> {
    const document = await this.alerts.findOne({ _id: id });
    return document ? { ...toAlertDto(document), history: document.history.map(toHistoryDto) } : null;
  }

  async getStats(): Promise<AlertStats> {
    const rows = await this.alerts.aggregate<{
      _id: { status: AlertStatus; priority: AlertPriority };
      count: number;
    }>([
      { $group: { _id: { status: '$status', priority: '$priority' }, count: { $sum: 1 } } },
    ]).toArray();
    const byStatus: Record<AlertStatus, number> = { open: 0, investigating: 0, resolved: 0 };
    const byPriority: Record<AlertPriority, number> = { low: 0, medium: 0, high: 0, critical: 0 };
    let total = 0;
    for (const row of rows) {
      byStatus[row._id.status] += row.count;
      byPriority[row._id.priority] += row.count;
      total += row.count;
    }
    return { total, byStatus, byPriority };
  }

  async getHistory(id: ObjectId): Promise<AlertHistoryDto[] | null> {
    const document = await this.alerts.findOne({ _id: id }, { projection: { history: 1 } });
    return document ? document.history.map(toHistoryDto) : null;
  }

  async updateStatus(input: {
    id: ObjectId;
    status: AlertStatus;
    changedBy: ObjectId;
    changedByName: string;
    comment?: string;
  }): Promise<AlertDto | null> {
    return this.updateWithHistory(input.id, (document, changedAt) => ({
      $set: {
        status: input.status,
        updatedAt: changedAt,
        ...(input.status === 'resolved' ? { resolvedAt: changedAt } : {}),
      },
      ...(input.status === 'resolved' ? {} : { $unset: { resolvedAt: '' } }),
      $push: {
        history: {
          previousStatus: document.status,
          newStatus: input.status,
          changedBy: input.changedBy,
          changedByName: input.changedByName,
          changedAt,
          ...(input.comment === undefined ? {} : { comment: input.comment }),
        },
      },
    }));
  }

  async assign(input: {
    id: ObjectId;
    assignedTo: ObjectId | null;
    changedBy: ObjectId;
    changedByName: string;
    comment?: string;
  }): Promise<AlertDto | null> {
    return this.updateWithHistory(input.id, (document, changedAt) => ({
      $set: { updatedAt: changedAt, ...(input.assignedTo ? { assignedTo: input.assignedTo } : {}) },
      ...(input.assignedTo === null ? { $unset: { assignedTo: '' } } : {}),
      $push: {
        history: {
          previousStatus: document.status,
          newStatus: document.status,
          changedBy: input.changedBy,
          changedByName: input.changedByName,
          changedAt,
          previousAssigneeId: document.assignedTo ?? null,
          newAssigneeId: input.assignedTo,
          ...(input.comment === undefined ? {} : { comment: input.comment }),
        },
      },
    }));
  }

  async isAssignableAnalyst(id: ObjectId): Promise<boolean> {
    const user = await this.db.collection<UserRecord>('users').findOne({
      _id: id,
      active: true,
      role: { $in: ['admin', 'analyst'] },
    });
    return user !== null;
  }

  async listAssignees(): Promise<AlertAssignee[]> {
    const users = await this.db.collection<UserRecord>('users')
      .find({ active: true, role: { $in: ['admin', 'analyst'] } })
      .project({ _id: 1, displayName: 1, role: 1 })
      .sort({ displayName: 1 })
      .toArray();
    return users.map((user) => ({
      id: user._id.toHexString(),
      displayName: user.displayName,
      role: user.role,
    }));
  }

  private async updateWithHistory(
    id: ObjectId,
    buildUpdate: (document: AlertDocument, changedAt: Date) => Parameters<Collection<AlertDocument>['updateOne']>[1],
  ): Promise<AlertDto | null> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await this.alerts.findOne({ _id: id });
      if (!current) return null;
      const changedAt = new Date();
      const result = await this.alerts.updateOne(
        { _id: id, updatedAt: current.updatedAt, history: current.history },
        buildUpdate(current, changedAt),
      );
      if (result.modifiedCount === 1) {
        const updated = await this.alerts.findOne({ _id: id });
        if (!updated) throw new Error('Alerte introuvable après sa mise à jour.');
        return toAlertDto(updated);
      }
    }
    throw new Error('Conflit de modification de l’alerte, réessayez.');
  }
}

function toMongoFilter(options: AlertListOptions): Filter<AlertDocument> {
  const filter: Filter<AlertDocument> = {};
  const { status, priority, assignedTo, from, to, search } = options.filters;
  if (status !== undefined) filter.status = status;
  if (priority !== undefined) filter.priority = priority;
  if (assignedTo !== undefined) filter.assignedTo = assignedTo;
  if (from !== undefined || to !== undefined) {
    const createdAt: { $gte?: Date; $lte?: Date } = {};
    if (from !== undefined) createdAt.$gte = from;
    if (to !== undefined) createdAt.$lte = to;
    filter.createdAt = createdAt;
  }
  if (search !== undefined) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const expression = new RegExp(escaped, 'i');
    const idFilters: Filter<AlertDocument>[] = [
      { title: expression },
      { description: expression },
    ];
    if (ObjectId.isValid(search)) {
      const id = new ObjectId(search);
      idFilters.push({ _id: id }, { eventId: id }, { predictionId: id });
    }
    filter.$or = idFilters;
  }
  return filter;
}

function toAlertDto(document: AlertDocument): AlertDto {
  return {
    id: document._id.toHexString(),
    predictionId: document.predictionId.toHexString(),
    eventId: document.eventId.toHexString(),
    title: document.title,
    description: document.description,
    score: document.score,
    threshold: document.threshold,
    priority: document.priority,
    status: document.status,
    assignedTo: document.assignedTo?.toHexString() ?? null,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    resolvedAt: document.resolvedAt?.toISOString() ?? null,
  };
}

function toHistoryDto(entry: AlertDocument['history'][number]): AlertHistoryDto {
  return {
    previousStatus: entry.previousStatus,
    newStatus: entry.newStatus,
    changedBy: entry.changedBy.toHexString(),
    changedByName: entry.changedByName,
    changedAt: entry.changedAt.toISOString(),
    ...(entry.comment === undefined ? {} : { comment: entry.comment }),
    ...(entry.previousAssigneeId === undefined ? {} : {
      previousAssigneeId: entry.previousAssigneeId?.toHexString() ?? null,
    }),
    ...(entry.newAssigneeId === undefined ? {} : {
      newAssigneeId: entry.newAssigneeId?.toHexString() ?? null,
    }),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
