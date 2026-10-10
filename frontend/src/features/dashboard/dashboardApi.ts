import { apiRequest } from '../../lib/api';

export type DashboardSummaryData = {
  totalEvents: number;
  totalPredictions: number;
  anomalySignals: number;
  normalPredictions: number;
};

export async function fetchDashboardSummary(): Promise<DashboardSummaryData> {
  const response = await apiRequest<{ summary: DashboardSummaryData }>('/dashboard/summary');
  return response.summary;
}
