import type { Collection, Db, Document, ObjectId } from 'mongodb';
import type { NormalizedNetworkEvent } from '../imports/imports.types.js';
import type { PredictionDocument, PredictionResult } from '../predictions/predictions.types.js';
import type { DashboardSummary, DashboardSummaryStore } from './dashboard.types.js';
import type { AlertDocument, AlertStatus, AlertPriority } from '../alerts/alerts.types.js';

type PredictionCounts = {
  _id: null;
  totalPredictions: number;
  anomalySignals: number;
  normalPredictions: number;
};

type TrendRow = {
  _id: string;
  anomalies: number;
  normalPredictions: number;
};

type ProtocolCount = {
  _id: string | null;
  count: number;
};

type RecentAnalysisDocument = {
  _id: ObjectId;
  eventId: ObjectId;
  createdAt: Date;
  result: PredictionResult;
  sourceIp?: string;
  sourcePort?: number;
  destinationIp?: string;
  destinationPort?: number;
  protocol?: string;
};

type AlertStatusCount = { _id: AlertStatus; count: number };
type RecentAlertDocument = {
  _id: ObjectId;
  title: string;
  createdAt: Date;
  priority: AlertPriority;
  status: AlertStatus;
};

export class DashboardRepository implements DashboardSummaryStore {
  constructor(private readonly db: Db) {}

  private get events(): Collection<NormalizedNetworkEvent> {
    return this.db.collection<NormalizedNetworkEvent>('network_events');
  }

  private get predictions(): Collection<PredictionDocument> {
    return this.db.collection<PredictionDocument>('predictions');
  }

  private get alerts(): Collection<AlertDocument> {
    return this.db.collection<AlertDocument>('alerts');
  }

  async getSummary(): Promise<DashboardSummary> {
    const end = new Date();
    end.setUTCHours(0, 0, 0, 0);
    end.setUTCDate(end.getUTCDate() + 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 14);

    const [
      totalEvents,
      analyzedFlowCount,
      predictionCounts,
      trendRows,
      protocolRows,
      recentRows,
      alertStatusRows,
      recentAlertRows,
    ] = await Promise.all([
      this.events.countDocuments(),
      this.predictions.aggregate<{ totalAnalyzedFlows: number } & Document>([
        { $match: { deletedAt: { $exists: false } } },
        { $group: { _id: '$eventId' } },
        { $count: 'totalAnalyzedFlows' },
      ]).next(),
      this.predictions.aggregate<PredictionCounts & Document>([
        {
          $match: { deletedAt: { $exists: false } },
        },
        {
          $group: {
            _id: null,
            totalPredictions: { $sum: 1 },
            anomalySignals: { $sum: { $cond: [{ $eq: ['$result.anomaly', true] }, 1, 0] } },
            normalPredictions: { $sum: { $cond: [{ $eq: ['$result.anomaly', false] }, 1, 0] } },
          },
        },
      ]).next(),
      this.predictions.aggregate<TrendRow & Document>([
        { $match: { deletedAt: { $exists: false }, createdAt: { $gte: start, $lt: end } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
            anomalies: { $sum: { $cond: [{ $eq: ['$result.anomaly', true] }, 1, 0] } },
            normalPredictions: { $sum: { $cond: [{ $eq: ['$result.anomaly', false] }, 1, 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ]).toArray(),
      this.events.aggregate<ProtocolCount & Document>([
        { $match: { kind: 'network_flow' } },
        { $group: { _id: { $ifNull: ['$protocol', null] }, count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
      ]).toArray(),
      this.predictions.aggregate<RecentAnalysisDocument & Document>([
        { $match: { deletedAt: { $exists: false } } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: 8 },
        {
          $lookup: {
            from: 'network_events',
            localField: 'eventId',
            foreignField: '_id',
            as: 'event',
          },
        },
        { $unwind: { path: '$event', preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id: 1,
            eventId: 1,
            createdAt: 1,
            result: 1,
            sourceIp: '$event.source.ip',
            sourcePort: '$event.source.port',
            destinationIp: '$event.destination.ip',
            destinationPort: '$event.destination.port',
            protocol: '$event.protocol',
          },
        },
      ]).toArray(),
      this.alerts.aggregate<AlertStatusCount & Document>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]).toArray(),
      this.alerts.aggregate<RecentAlertDocument & Document>([
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: 5 },
        { $project: { _id: 1, title: 1, createdAt: 1, priority: 1, status: 1 } },
      ]).toArray(),
    ]);
    const alertCounts = { open: 0, investigating: 0, resolved: 0 };
    for (const row of alertStatusRows) alertCounts[row._id] = row.count;

    const trendByDate = new Map(trendRows.map((row) => [row._id, row]));
    const anomalyTrend = Array.from({ length: 14 }, (_, index) => {
      const day = new Date(start);
      day.setUTCDate(start.getUTCDate() + index);
      const date = day.toISOString().slice(0, 10);
      const row = trendByDate.get(date);
      return {
        date,
        anomalies: row?.anomalies ?? 0,
        normalPredictions: row?.normalPredictions ?? 0,
      };
    });

    return {
      totalEvents,
      totalAnalyzedFlows: analyzedFlowCount?.totalAnalyzedFlows ?? 0,
      totalPredictions: predictionCounts?.totalPredictions ?? 0,
      anomalySignals: predictionCounts?.anomalySignals ?? 0,
      normalPredictions: predictionCounts?.normalPredictions ?? 0,
      anomalyTrend,
      protocolDistribution: protocolRows.map((row) => ({
        protocol: row._id ?? 'unknown',
        count: row.count,
      })),
      recentAnalyses: recentRows.map((row) => ({
        id: row._id.toHexString(),
        eventId: row.eventId.toHexString(),
        createdAt: row.createdAt.toISOString(),
        result: row.result,
        ...(row.sourceIp === undefined && row.sourcePort === undefined ? {} : {
          source: {
            ...(row.sourceIp === undefined ? {} : { ip: row.sourceIp }),
            ...(row.sourcePort === undefined ? {} : { port: row.sourcePort }),
          },
        }),
        ...(row.destinationIp === undefined && row.destinationPort === undefined ? {} : {
          destination: {
            ...(row.destinationIp === undefined ? {} : { ip: row.destinationIp }),
            ...(row.destinationPort === undefined ? {} : { port: row.destinationPort }),
          },
        }),
        ...(row.protocol === undefined ? {} : { protocol: row.protocol }),
      })),
      alerts: {
        available: true,
        counts: alertCounts,
        recent: recentAlertRows.map((row) => ({
          id: row._id.toHexString(),
          title: row.title,
          createdAt: row.createdAt.toISOString(),
          priority: row.priority,
          status: row.status,
        })),
      },
    };
  }
}
