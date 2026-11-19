export type DashboardSummary = {
  totalEvents: number;
  totalAnalyzedFlows: number;
  totalPredictions: number;
  anomalySignals: number;
  normalPredictions: number;
  anomalyTrend: {
    date: string;
    anomalies: number;
    normalPredictions: number;
  }[];
  protocolDistribution: {
    protocol: string;
    count: number;
  }[];
  recentAnalyses: DashboardRecentAnalysis[];
  alerts: {
    available: true;
    counts: { open: number; investigating: number; resolved: number };
    recent: DashboardRecentAlert[];
  };
};

export type DashboardRecentAlert = {
  id: string;
  title: string;
  createdAt: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'investigating' | 'resolved';
};

export type DashboardRecentAnalysis = {
  id: string;
  eventId: string;
  createdAt: string;
  result: {
    anomaly: boolean;
    score: number;
    threshold: number;
  };
  source?: { ip?: string; port?: number };
  destination?: { ip?: string; port?: number };
  protocol?: string;
};

export interface DashboardSummaryStore {
  getSummary(): Promise<DashboardSummary>;
}
