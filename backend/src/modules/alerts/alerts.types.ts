import type { ObjectId } from 'mongodb';

export const alertStatuses = ['open', 'investigating', 'resolved'] as const;
export const alertPriorities = ['low', 'medium', 'high', 'critical'] as const;
export const alertHistoryActions = ['created', 'assigned', 'reassigned', 'unassigned', 'status_changed', 'comment', 'reopened'] as const;

export type AlertStatus = (typeof alertStatuses)[number];
export type AlertPriority = (typeof alertPriorities)[number];
export type AlertHistoryAction = (typeof alertHistoryActions)[number];

export type AlertHistoryEntry = {
  action?: AlertHistoryAction;
  previousStatus: AlertStatus;
  newStatus: AlertStatus;
  changedBy: ObjectId;
  changedByName: string;
  changedAt: Date;
  comment?: string;
  justification?: string;
  previousAssigneeId?: ObjectId | null;
  newAssigneeId?: ObjectId | null;
};

export type AlertCommentDocument = {
  _id: ObjectId;
  alertId: ObjectId;
  text: string;
  authorId: ObjectId;
  authorName: string;
  createdAt: Date;
};

export type AlertDocument = {
  _id: ObjectId;
  predictionId: ObjectId;
  eventId: ObjectId;
  title: string;
  description: string;
  score: number;
  threshold: number;
  priority: AlertPriority;
  status: AlertStatus;
  assignedTo?: ObjectId;
  assignedBy?: ObjectId;
  assignedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt?: Date;
  history: AlertHistoryEntry[];
  comments?: AlertCommentDocument[];
};

export type AlertDto = {
  id: string;
  predictionId: string;
  eventId: string;
  title: string;
  description: string;
  score: number;
  threshold: number;
  priority: AlertPriority;
  status: AlertStatus;
  assignedTo: string | null;
  assignedBy: string | null;
  assignedAt: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
};

export type AlertListFilters = {
  status?: AlertStatus;
  priority?: AlertPriority;
  assignedTo?: ObjectId;
  from?: Date;
  to?: Date;
  search?: string;
};

export type AlertListOptions = {
  filters: AlertListFilters;
  page: number;
  limit: number;
};

export type AlertPage = {
  items: AlertDto[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type AlertStats = {
  total: number;
  byStatus: Record<AlertStatus, number>;
  byPriority: Record<AlertPriority, number>;
};

export type AlertHistoryDto = {
  action: AlertHistoryAction;
  previousStatus: AlertStatus;
  newStatus: AlertStatus;
  changedBy: string;
  changedByName: string;
  changedAt: string;
  comment?: string;
  justification?: string;
  previousAssigneeId?: string | null;
  newAssigneeId?: string | null;
};

export type AlertCommentDto = {
  id: string;
  alertId: string;
  text: string;
  authorId: string;
  authorName: string;
  createdAt: string;
};

export type AlertAssignee = {
  id: string;
  displayName: string;
  role: 'analyst';
};

/**
 * Mission 24 (V-04) : rôle de l'auteur d'une modification. Un administrateur modifie toute alerte ;
 * un analyste seulement une alerte non affectée ou affectée à lui-même (statut, affectation,
 * réouverture) ; tout analyste peut commenter. Le contrôle est fait par le dépôt, dans la mise à
 * jour conditionnelle : il porte sur l'état réellement modifié.
 */
export type AlertActorRole = 'admin' | 'analyst';

/** Résultat d'une modification : l'alerte modifiée et l'état qui la précédait (journal de sécurité). */
export type AlertMutation = {
  alert: AlertDto;
  previousStatus: AlertStatus;
  previousAssigneeId: string | null;
};

export interface AlertsStore {
  ensureIndexes(): Promise<void>;
  createFromPrediction(input: {
    id: ObjectId;
    eventId: ObjectId;
    triggeredBy: ObjectId;
    triggeredByName: string;
    anomaly: boolean;
    score: number;
    threshold: number;
    createdAt: Date;
  }): Promise<AlertDto | null>;
  list(options: AlertListOptions): Promise<AlertPage>;
  findById(id: ObjectId): Promise<(AlertDto & { history: AlertHistoryDto[]; comments: AlertCommentDto[] }) | null>;
  getStats(): Promise<AlertStats>;
  getHistory(id: ObjectId): Promise<AlertHistoryDto[] | null>;
  updateStatus(input: {
    id: ObjectId;
    status: AlertStatus;
    changedBy: ObjectId;
    changedByName: string;
    actorRole: AlertActorRole;
    comment?: string;
    justification?: string;
  }): Promise<AlertMutation | null>;
  assign(input: {
    id: ObjectId;
    assignedTo: ObjectId | null;
    changedBy: ObjectId;
    changedByName: string;
    actorRole: AlertActorRole;
  }): Promise<AlertMutation | null>;
  addComment(input: {
    id: ObjectId;
    text: string;
    authorId: ObjectId;
    authorName: string;
    actorRole: AlertActorRole;
  }): Promise<AlertMutation | null>;
  reopen(input: {
    id: ObjectId;
    changedBy: ObjectId;
    changedByName: string;
    actorRole: AlertActorRole;
  }): Promise<AlertMutation | null>;
  isAssignableAnalyst(id: ObjectId): Promise<boolean>;
  listAssignees(): Promise<AlertAssignee[]>;
}

export type AlertWorkflowErrorCode =
  | 'INVALID_TRANSITION'
  | 'JUSTIFICATION_REQUIRED'
  | 'ALERT_NOT_RESOLVED'
  | 'ALERT_RESOLVED'
  | 'NO_CHANGE'
  | 'INVALID_ASSIGNEE'
  | 'ALERT_ASSIGNED_TO_OTHER'
  | 'ASSIGNMENT_FORBIDDEN';

export class AlertWorkflowError extends Error {
  constructor(readonly code: AlertWorkflowErrorCode) {
    super(code);
    this.name = 'AlertWorkflowError';
  }
}
