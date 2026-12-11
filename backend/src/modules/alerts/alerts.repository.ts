import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type {
  AlertActorRole,
  AlertCommentDto,
  AlertAssignee,
  AlertDocument,
  AlertDto,
  AlertHistoryDto,
  AlertListOptions,
  AlertMutation,
  AlertPage,
  AlertStats,
  AlertStatus,
  AlertPriority,
  AlertsStore,
} from './alerts.types.js';
import { AlertWorkflowError as WorkflowError } from './alerts.types.js';
import { getAlertPriority } from './alerts.priority.js';

type UserRecord = {
  _id: ObjectId;
  displayName: string;
  role: 'admin' | 'analyst' | 'viewer';
  active: boolean;
};

/**
 * Mission 24C (M24A-07) : durée maximale accordée par MongoDB à une recherche d'alertes (liste et
 * comptage). La recherche textuelle lit chaque alerte : son coût croît avec la collection. Au-delà
 * de cette durée, MongoDB abandonne la requête (MaxTimeMSExpired) au lieu de continuer à charger
 * le serveur.
 */
export const ALERTS_LIST_MAX_TIME_MS = 2_000;

export class AlertsRepository implements AlertsStore {
  constructor(
    private readonly db: Db,
    private readonly listMaxTimeMs = ALERTS_LIST_MAX_TIME_MS,
  ) {}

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
      action: 'created' as const,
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

    // Une seule alerte par événement. L'upsert sur eventId avec $setOnInsert ne modifie
    // jamais une alerte existante. L'atomicité entre requêtes concurrentes est garantie
    // par l'index unique partiel alerts_eventId_unique, créé UNIQUEMENT par la migration
    // M21B (jamais au démarrage). Sans cet index, deux upserts simultanés peuvent encore
    // insérer deux alertes : voir docs/migrations/m21b-idempotency.md.
    let duplicateKeyError: unknown;
    try {
      await this.alerts.updateOne(
        { eventId: input.eventId },
        { $setOnInsert: document },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const field = duplicateKeyField(error);
      // Collision de concurrence attendue : relire l'alerte gagnante. Toute autre clé
      // unique inattendue n'est pas masquée.
      if (field !== undefined && field !== 'eventId' && field !== 'predictionId') throw error;
      duplicateKeyError = error;
    }

    const stored = await this.alerts.findOne(
      { eventId: input.eventId },
      { sort: { createdAt: 1, _id: 1 } },
    );
    if (!stored) {
      // Collision sur predictionId sans alerte pour cet événement : incohérence de données.
      if (duplicateKeyError) throw duplicateKeyError;
      throw new Error('Alerte non disponible après une création idempotente.');
    }
    return toAlertDto(stored);
  }

  async list(options: AlertListOptions): Promise<AlertPage> {
    const filter = toMongoFilter(options);
    const [documents, total] = await Promise.all([
      this.alerts.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((options.page - 1) * options.limit)
        .limit(options.limit)
        .maxTimeMS(this.listMaxTimeMs)
        .toArray(),
      this.alerts.countDocuments(filter, { maxTimeMS: this.listMaxTimeMs }),
    ]);
    return {
      items: documents.map(toAlertDto),
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.ceil(total / options.limit),
    };
  }

  async findById(id: ObjectId): Promise<(AlertDto & { history: AlertHistoryDto[]; comments: AlertCommentDto[] }) | null> {
    const document = await this.alerts.findOne({ _id: id });
    return document ? {
      ...toAlertDto(document),
      history: document.history.map(toHistoryDto),
      comments: (document.comments ?? []).map(toCommentDto),
    } : null;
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
    actorRole: AlertActorRole;
    comment?: string;
    justification?: string;
  }): Promise<AlertMutation | null> {
    return this.updateWithHistory(input.id, (document, changedAt) => {
      assertMayModify(document, input.changedBy, input.actorRole);
      // Mission 22B : une alerte résolue ne se modifie plus (code dédié) ; seule la réouverture est possible.
      if (document.status === 'resolved') throw new WorkflowError('ALERT_RESOLVED');
      if (document.status === input.status) throw new WorkflowError('INVALID_TRANSITION');
      if (document.status === 'open' && input.status === 'resolved' && !input.justification?.trim()) {
        throw new WorkflowError('JUSTIFICATION_REQUIRED');
      }
      const allowed = document.status === 'open'
        ? input.status === 'investigating' || input.status === 'resolved'
        : input.status === 'open' || input.status === 'resolved';
      if (!allowed) throw new WorkflowError('INVALID_TRANSITION');

      return {
        $set: {
          status: input.status,
          updatedAt: changedAt,
          ...(input.status === 'resolved' ? { resolvedAt: changedAt } : {}),
        },
        ...(input.status === 'resolved' ? {} : { $unset: { resolvedAt: '' } }),
        $push: {
          history: {
            action: 'status_changed',
            previousStatus: document.status,
            newStatus: input.status,
            changedBy: input.changedBy,
            changedByName: input.changedByName,
            changedAt,
            ...(input.comment === undefined ? {} : { comment: input.comment }),
            ...(input.justification === undefined ? {} : { justification: input.justification }),
          },
        },
      };
    });
  }

  async assign(input: {
    id: ObjectId;
    assignedTo: ObjectId | null;
    changedBy: ObjectId;
    changedByName: string;
    actorRole: AlertActorRole;
  }): Promise<AlertMutation | null> {
    // Mission 24 (V-04) : un analyste ne peut que prendre l'alerte pour lui-même ou la libérer ;
    // l'affectation à un autre analyste est réservée aux administrateurs.
    if (input.actorRole !== 'admin' && input.assignedTo !== null && !input.assignedTo.equals(input.changedBy)) {
      throw new WorkflowError('ASSIGNMENT_FORBIDDEN');
    }
    if (input.assignedTo && !(await this.isAssignableAnalyst(input.assignedTo))) {
      throw new WorkflowError('INVALID_ASSIGNEE');
    }
    return this.updateWithHistory(input.id, (document, changedAt) => {
      assertMayModify(document, input.changedBy, input.actorRole);
      if (document.status === 'resolved') throw new WorkflowError('ALERT_RESOLVED');
      if (input.assignedTo === null && document.assignedTo === undefined) {
        throw new WorkflowError('NO_CHANGE');
      }
      if (input.assignedTo?.equals(document.assignedTo)) {
        throw new WorkflowError('NO_CHANGE');
      }
      return {
        $set: {
          updatedAt: changedAt,
          ...(input.assignedTo ? {
            assignedTo: input.assignedTo,
            assignedBy: input.changedBy,
            assignedAt: changedAt,
          } : {}),
        },
        ...(input.assignedTo === null ? { $unset: { assignedTo: '', assignedBy: '', assignedAt: '' } } : {}),
        $push: {
          history: {
            action: input.assignedTo === null
              ? 'unassigned'
              : document.assignedTo ? 'reassigned' : 'assigned',
            previousStatus: document.status,
            newStatus: document.status,
            changedBy: input.changedBy,
            changedByName: input.changedByName,
            changedAt,
            previousAssigneeId: document.assignedTo ?? null,
            newAssigneeId: input.assignedTo,
          },
        },
      };
    });
  }

  async addComment(input: {
    id: ObjectId;
    text: string;
    authorId: ObjectId;
    authorName: string;
    actorRole: AlertActorRole;
  }): Promise<AlertMutation | null> {
    // Mission 24 (V-04, décision de clôture) : tout analyste et tout administrateur commente une
    // alerte, même affectée à un collègue. Le commentaire est seulement ajouté (aucune modification
    // ni suppression n'existe), avec son auteur et sa date, fixés par le serveur. Il ne change ni le
    // statut ni l'affectation : les autres opérations restent soumises à assertMayModify.
    // La règle du workflow est inchangée : pas de commentaire sur une alerte résolue.
    return this.updateWithHistory(input.id, (document, createdAt) => {
      if (document.status === 'resolved') throw new WorkflowError('ALERT_RESOLVED');
      const commentId = new ObjectId();
      return {
        $set: { updatedAt: createdAt },
        $push: {
          comments: {
            _id: commentId,
            alertId: input.id,
            text: input.text,
            authorId: input.authorId,
            authorName: input.authorName,
            createdAt,
          },
          history: {
            action: 'comment',
            previousStatus: document.status,
            newStatus: document.status,
            changedBy: input.authorId,
            changedByName: input.authorName,
            changedAt: createdAt,
            comment: input.text,
          },
        },
      };
    });
  }

  async reopen(input: {
    id: ObjectId;
    changedBy: ObjectId;
    changedByName: string;
    actorRole: AlertActorRole;
  }): Promise<AlertMutation | null> {
    return this.updateWithHistory(input.id, (document, changedAt) => {
      assertMayModify(document, input.changedBy, input.actorRole);
      if (document.status !== 'resolved') throw new WorkflowError('ALERT_NOT_RESOLVED');
      return {
        $set: { status: 'investigating', updatedAt: changedAt },
        $unset: { resolvedAt: '' },
        $push: {
          history: {
            action: 'reopened',
            previousStatus: 'resolved',
            newStatus: 'investigating',
            changedBy: input.changedBy,
            changedByName: input.changedByName,
            changedAt,
          },
        },
      };
    });
  }

  async isAssignableAnalyst(id: ObjectId): Promise<boolean> {
    const user = await this.db.collection<UserRecord>('users').findOne({
      _id: id,
      active: true,
      role: 'analyst',
    });
    return user !== null;
  }

  async listAssignees(): Promise<AlertAssignee[]> {
    const users = await this.db.collection<UserRecord>('users')
      .find({ active: true, role: 'analyst' })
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
  ): Promise<AlertMutation | null> {
    // La mise à jour n'est appliquée que si l'alerte n'a pas changé depuis sa lecture (updatedAt et
    // historique) : les contrôles de buildUpdate, y compris celui de l'affectation (V-04), portent
    // donc toujours sur l'état réellement modifié. Sinon, nouvelle lecture et nouveau contrôle.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await this.alerts.findOne({ _id: id });
      if (!current) return null;
      const changedAt = new Date();
      const update = buildUpdate(current, changedAt);
      const result = await this.alerts.updateOne(
        { _id: id, updatedAt: current.updatedAt, history: current.history },
        update,
      );
      if (result.modifiedCount === 1) {
        const updated = await this.alerts.findOne({ _id: id });
        if (!updated) throw new Error('Alerte introuvable après sa mise à jour.');
        return {
          alert: toAlertDto(updated),
          previousStatus: current.status,
          previousAssigneeId: current.assignedTo?.toHexString() ?? null,
        };
      }
    }
    throw new Error('Conflit de modification de l’alerte, réessayez.');
  }
}

/**
 * Mission 24 (V-04) : un administrateur modifie toute alerte ; un analyste, seulement une alerte
 * non affectée ou affectée à lui-même (statut, affectation, réouverture). Les commentaires n'y sont
 * pas soumis (voir addComment).
 */
function assertMayModify(document: AlertDocument, actorId: ObjectId, actorRole: AlertActorRole): void {
  if (actorRole === 'admin') return;
  if (!document.assignedTo || document.assignedTo.equals(actorId)) return;
  throw new WorkflowError('ALERT_ASSIGNED_TO_OTHER');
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
    assignedBy: document.assignedBy?.toHexString() ?? null,
    assignedAt: document.assignedAt?.toISOString() ?? null,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    resolvedAt: document.resolvedAt?.toISOString() ?? null,
  };
}

function toHistoryDto(entry: AlertDocument['history'][number]): AlertHistoryDto {
  return {
    action: entry.action ?? inferHistoryAction(entry),
    previousStatus: entry.previousStatus,
    newStatus: entry.newStatus,
    changedBy: entry.changedBy.toHexString(),
    changedByName: entry.changedByName,
    changedAt: entry.changedAt.toISOString(),
    ...(entry.comment === undefined ? {} : { comment: entry.comment }),
    ...(entry.justification === undefined ? {} : { justification: entry.justification }),
    ...(entry.previousAssigneeId === undefined ? {} : {
      previousAssigneeId: entry.previousAssigneeId?.toHexString() ?? null,
    }),
    ...(entry.newAssigneeId === undefined ? {} : {
      newAssigneeId: entry.newAssigneeId?.toHexString() ?? null,
    }),
  };
}

function inferHistoryAction(entry: AlertDocument['history'][number]): AlertHistoryDto['action'] {
  if (entry.previousAssigneeId !== undefined) {
    if (entry.newAssigneeId === null) return 'unassigned';
    return entry.previousAssigneeId === null ? 'assigned' : 'reassigned';
  }
  if (entry.previousStatus === 'open' && entry.newStatus === 'open') return 'created';
  return 'status_changed';
}

function toCommentDto(comment: NonNullable<AlertDocument['comments']>[number]): AlertCommentDto {
  return {
    id: comment._id.toHexString(),
    alertId: comment.alertId.toHexString(),
    text: comment.text,
    authorId: comment.authorId.toHexString(),
    authorName: comment.authorName,
    createdAt: comment.createdAt.toISOString(),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

/** Premier champ de l'index unique en collision, si MongoDB le fournit (keyPattern). */
function duplicateKeyField(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('keyPattern' in error)) return undefined;
  const { keyPattern } = error as { keyPattern?: unknown };
  if (typeof keyPattern !== 'object' || keyPattern === null) return undefined;
  return Object.keys(keyPattern)[0];
}
