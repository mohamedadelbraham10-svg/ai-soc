import { apiRequest } from '../../lib/api';

export type DashboardSummaryData = {
  totalEvents: number;
  totalAnalyzedFlows: number;
  totalPredictions: number;
  anomalySignals: number;
  normalPredictions: number;
  anomalyTrend: { date: string; anomalies: number; normalPredictions: number }[];
  protocolDistribution: { protocol: string; count: number }[];
  recentAnalyses: {
    id: string;
    eventId: string;
    createdAt: string;
    result: { anomaly: boolean; score: number; threshold: number };
    source?: { ip?: string; port?: number };
    destination?: { ip?: string; port?: number };
    protocol?: string;
  }[];
  alerts: {
    available: true;
    counts: { open: number; investigating: number; resolved: number };
    recent: {
      id: string;
      title: string;
      createdAt: string;
      priority: 'low' | 'medium' | 'high' | 'critical';
      status: 'open' | 'investigating' | 'resolved';
    }[];
  };
};

export async function fetchDashboardSummary(): Promise<DashboardSummaryData> {
  const response = await apiRequest<{ summary: DashboardSummaryData }>('/dashboard/summary');
  return response.summary;
}
