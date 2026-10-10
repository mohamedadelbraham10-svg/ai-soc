import type { Collection, Db, Document } from 'mongodb';
import type { NormalizedNetworkEvent } from '../imports/imports.types.js';
import type { PredictionDocument } from '../predictions/predictions.types.js';
import type { DashboardSummary, DashboardSummaryStore } from './dashboard.types.js';

type PredictionCounts = {
  _id: null;
  totalPredictions: number;
  anomalySignals: number;
  normalPredictions: number;
};

export class DashboardRepository implements DashboardSummaryStore {
  constructor(private readonly db: Db) {}

  private get events(): Collection<NormalizedNetworkEvent> {
    return this.db.collection<NormalizedNetworkEvent>('network_events');
  }

  private get predictions(): Collection<PredictionDocument> {
    return this.db.collection<PredictionDocument>('predictions');
  }

  async getSummary(): Promise<DashboardSummary> {
    const [totalEvents, predictionCounts] = await Promise.all([
      this.events.countDocuments(),
      this.predictions.aggregate<PredictionCounts & Document>([
        {
          $group: {
            _id: null,
            totalPredictions: { $sum: 1 },
            anomalySignals: { $sum: { $cond: [{ $eq: ['$result.anomaly', true] }, 1, 0] } },
            normalPredictions: { $sum: { $cond: [{ $eq: ['$result.anomaly', false] }, 1, 0] } },
          },
        },
      ]).next(),
    ]);

    return {
      totalEvents,
      totalPredictions: predictionCounts?.totalPredictions ?? 0,
      anomalySignals: predictionCounts?.anomalySignals ?? 0,
      normalPredictions: predictionCounts?.normalPredictions ?? 0,
    };
  }
}
