import { apiRequest } from '../../lib/api';
import type { SessionUser } from '../../lib/auth';

export type AlertStatus = 'open' | 'investigating' | 'resolved';
export type AlertPriority = 'low' | 'medium' | 'high' | 'critical';

export type AlertRecord = {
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

export type AlertHistoryRecord = {
  action: 'created' | 'assigned' | 'reassigned' | 'unassigned' | 'status_changed' | 'comment' | 'reopened';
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

export type AlertCommentRecord = {
  id: string;
  alertId: string;
  text: string;
  authorId: string;
  authorName: string;
  createdAt: string;
};

export type AlertEvent = {
  id: string;
  observedAt: string;
  source?: { ip: string; port?: number };
  destination?: { ip: string; port?: number };
  protocol?: string;
  flow?: { bytes?: number; packets?: number; durationMs?: number };
};

export type AlertPrediction = {
  id: string;
  model: string;
  modelVersion: string;
  result: { anomaly: boolean; score: number; threshold: number };
  createdAt: string;
};

export type AlertAssignee = { id: string; displayName: string; role: 'analyst' };

export type AlertStats = {
  total: number;
  byStatus: Record<AlertStatus, number>;
  byPriority: Record<AlertPriority, number>;
};

export type AlertListResult = {
  items: AlertRecord[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type AlertFilters = {
  status?: AlertStatus;
  priority?: AlertPriority;
  assignedTo?: string;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
};

export async function fetchAlerts(filters: AlertFilters = {}): Promise<AlertListResult> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return apiRequest<AlertListResult>(`/alerts${suffix}`);
}

export async function fetchAlert(alertId: string): Promise<{
  alert: AlertRecord & { history: AlertHistoryRecord[]; comments: AlertCommentRecord[] };
  prediction: AlertPrediction | null;
  event: AlertEvent | null;
}> {
  return apiRequest(`/alerts/${encodeURIComponent(alertId)}`);
}

export async function fetchAlertAssignees(): Promise<AlertAssignee[]> {
  const response = await apiRequest<{ assignees: AlertAssignee[] }>('/alerts/assignees');
  return response.assignees;
}

export async function updateAlertStatus(
  alertId: string,
  status: AlertStatus,
  details: { comment?: string; justification?: string } = {},
): Promise<AlertRecord> {
  const response = await apiRequest<{ alert: AlertRecord }>(`/alerts/${encodeURIComponent(alertId)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, ...details }),
  });
  return response.alert;
}

export async function assignAlert(alertId: string, analystId: string | null): Promise<AlertRecord> {
  const response = await apiRequest<{ alert: AlertRecord }>(`/alerts/${encodeURIComponent(alertId)}/assignment`, {
    method: 'PATCH',
    body: JSON.stringify({ analystId }),
  });
  return response.alert;
}

export async function addAlertComment(alertId: string, text: string): Promise<AlertRecord> {
  const response = await apiRequest<{ alert: AlertRecord }>(`/alerts/${encodeURIComponent(alertId)}/comments`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
  return response.alert;
}

export async function reopenAlert(alertId: string): Promise<AlertRecord> {
  const response = await apiRequest<{ alert: AlertRecord }>(`/alerts/${encodeURIComponent(alertId)}/reopen`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return response.alert;
}

/**
 * Mission 24C (M24A-07) : l'API refuse une pagination au-delà de 10 000 alertes (page × taille).
 * Au-delà, il faut affiner les filtres.
 */
export const ALERTS_PAGE_SIZE = 20;
export const ALERTS_MAX_PAGE = 10_000 / ALERTS_PAGE_SIZE;

/**
 * Mission 24 (V-04) : même règle que l'API, qui reste seule juge. Statut, affectation et
 * réouverture : un administrateur sur toute alerte ; un analyste sur une alerte non affectée ou
 * affectée à lui-même ; un viewer, jamais. Les commentaires sont ouverts à tout analyste et
 * administrateur (voir canCommentAlert).
 */
export function canModifyAlert(user: Pick<SessionUser, 'id' | 'role'> | null, alert: Pick<AlertRecord, 'assignedTo'>): boolean {
  if (user?.role === 'admin') return true;
  if (user?.role !== 'analyst') return false;
  return alert.assignedTo === null || alert.assignedTo === user.id;
}

/** Commentaire : tout analyste ou administrateur, quelle que soit l'affectation (pas un viewer). */
export function canCommentAlert(user: Pick<SessionUser, 'role'> | null): boolean {
  return user?.role === 'admin' || user?.role === 'analyst';
}

/** Analystes proposés à l'affectation : tous pour un administrateur, soi-même pour un analyste. */
export function assignmentChoices(user: Pick<SessionUser, 'id' | 'role'> | null, assignees: AlertAssignee[]): AlertAssignee[] {
  if (user?.role === 'admin') return assignees;
  return assignees.filter((assignee) => assignee.id === user?.id);
}

export function hasNextAlertsPage(page: number, totalPages: number): boolean {
  return page < totalPages && page < ALERTS_MAX_PAGE;
}
