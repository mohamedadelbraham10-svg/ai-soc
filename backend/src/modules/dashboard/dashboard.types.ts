export type DashboardSummary = {
  totalEvents: number;
  totalPredictions: number;
  anomalySignals: number;
  normalPredictions: number;
};

export interface DashboardSummaryStore {
  getSummary(): Promise<DashboardSummary>;
}
