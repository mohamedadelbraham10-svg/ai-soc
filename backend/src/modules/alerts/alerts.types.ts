import type { ObjectId } from 'mongodb';

export const alertStatuses = ['open', 'investigating', 'resolved'] as const;
export const alertPriorities = ['low', 'medium', 'high', 'critical'] as const;

export type AlertStatus = (typeof alertStatuses)[number];
export type AlertPriority = (typeof alertPriorities)[number];

export type AlertHistoryEntry = {
  previousStatus: AlertStatus;
  newStatus: AlertStatus;
  changedBy: ObjectId;
  changedByName: string;
  changedAt: Date;
  comment?: string;
  previousAssigneeId?: ObjectId | null;
  newAssigneeId?: ObjectId | null;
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
  createdAt: Date;
  updatedAt: Date;
  resolvedAt?: Date;
  history: AlertHistoryEntry[];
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
  previousStatus: AlertStatus;
  newStatus: AlertStatus;
  changedBy: string;
  changedByName: string;
  changedAt: string;
  comment?: string;
  previousAssigneeId?: string | null;
  newAssigneeId?: string | null;
};

export type AlertAssignee = {
  id: string;
  displayName: string;
  role: 'admin' | 'analyst';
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
  findById(id: ObjectId): Promise<(AlertDto & { history: AlertHistoryDto[] }) | null>;
  getStats(): Promise<AlertStats>;
  getHistory(id: ObjectId): Promise<AlertHistoryDto[] | null>;
  updateStatus(input: {
    id: ObjectId;
    status: AlertStatus;
    changedBy: ObjectId;
    changedByName: string;
    comment?: string;
  }): Promise<AlertDto | null>;
  assign(input: {
    id: ObjectId;
    assignedTo: ObjectId | null;
    changedBy: ObjectId;
    changedByName: string;
    comment?: string;
  }): Promise<AlertDto | null>;
  isAssignableAnalyst(id: ObjectId): Promise<boolean>;
  listAssignees(): Promise<AlertAssignee[]>;
}
