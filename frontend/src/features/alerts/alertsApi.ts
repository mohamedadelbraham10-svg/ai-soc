import { apiRequest } from '../../lib/api';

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
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
};

export type AlertHistoryRecord = {
  previousStatus: AlertStatus;
  newStatus: AlertStatus;
  changedBy: string;
  changedByName: string;
  changedAt: string;
  comment?: string;
  previousAssigneeId?: string | null;
  newAssigneeId?: string | null;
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

export type AlertAssignee = { id: string; displayName: string; role: 'admin' | 'analyst' };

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
  alert: AlertRecord & { history: AlertHistoryRecord[] };
  prediction: AlertPrediction | null;
  event: AlertEvent | null;
}> {
  return apiRequest(`/alerts/${encodeURIComponent(alertId)}`);
}

export async function fetchAlertAssignees(): Promise<AlertAssignee[]> {
  const response = await apiRequest<{ assignees: AlertAssignee[] }>('/alerts/assignees');
  return response.assignees;
}

export async function updateAlertStatus(alertId: string, status: AlertStatus, comment: string): Promise<AlertRecord> {
  const response = await apiRequest<{ alert: AlertRecord }>(`/alerts/${encodeURIComponent(alertId)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, ...(comment ? { comment } : {}) }),
  });
  return response.alert;
}

export async function assignAlert(alertId: string, analystId: string | null, comment: string): Promise<AlertRecord> {
  const response = await apiRequest<{ alert: AlertRecord }>(`/alerts/${encodeURIComponent(alertId)}/assignment`, {
    method: 'PATCH',
    body: JSON.stringify({ analystId, ...(comment ? { comment } : {}) }),
  });
  return response.alert;
}
