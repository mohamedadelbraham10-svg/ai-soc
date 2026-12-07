import { ObjectId, type Db, type Document } from 'mongodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardRepository } from '../src/modules/dashboard/dashboard.repository.js';

function cursor<T>(values: T[]) {
  return {
    next: async () => values[0] ?? null,
    toArray: async () => values,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('DashboardRepository', () => {
  it('agrège uniquement les données MongoDB et joint les détails des analyses récentes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
    const eventId = new ObjectId();
    const predictionId = new ObjectId();
    const createdAt = new Date('2026-11-25T12:00:00.000Z');
    const eventCollection = {
      countDocuments: vi.fn(async (filter?: Document) => filter?.kind === 'network_flow' ? 18 : 20),
      aggregate: vi.fn(() => cursor([
        { _id: 'tcp', count: 12 },
        { _id: null, count: 6 },
      ])),
    };
    const predictionCollection = {
      aggregate: vi.fn((pipeline: Document[]) => {
        if (pipeline.some((stage) => '$lookup' in stage)) {
          return cursor([{
            _id: predictionId,
            eventId,
            createdAt,
            result: { anomaly: true, score: 0.7, threshold: 0.5 },
            sourceIp: '192.0.2.1',
            sourcePort: 40000,
            destinationIp: '198.51.100.2',
            destinationPort: 443,
            protocol: 'tcp',
          }]);
        }
        if (pipeline.some((stage) => '$count' in stage)) {
          return cursor([{ totalAnalyzedFlows: 2 }]);
        }
        if (pipeline.some((stage) => JSON.stringify(stage).includes('$dateToString'))) {
          return cursor([{ _id: '2026-11-25', anomalies: 1, normalPredictions: 2 }]);
        }
        return cursor([{
          _id: null,
          totalPredictions: 3,
          anomalySignals: 1,
          normalPredictions: 2,
        }]);
      }),
    };
    const alertCollection = {
      aggregate: vi.fn((pipeline: Document[]) => {
        if (pipeline.some((stage) => '$sort' in stage)) {
          return cursor([{
            _id: new ObjectId(),
            title: 'Signal d’anomalie réseau',
            createdAt,
            priority: 'medium',
            status: 'open',
          }]);
        }
        return cursor([{ _id: 'open', count: 2 }, { _id: 'resolved', count: 1 }]);
      }),
    };
    const db = {
      collection: vi.fn((name: string) => {
        if (name === 'network_events') return eventCollection;
        if (name === 'predictions') return predictionCollection;
        return alertCollection;
      }),
    } as unknown as Db;

    const summary = await new DashboardRepository(db).getSummary();
    vi.useRealTimers();

    expect(summary.totalEvents).toBe(20);
    expect(summary.totalAnalyzedFlows).toBe(2);
    expect(summary.totalPredictions).toBe(3);
    expect(summary.anomalySignals).toBe(1);
    expect(summary.normalPredictions).toBe(2);
    expect(summary.anomalyTrend).toHaveLength(14);
    expect(summary.anomalyTrend.find((point) => point.date !== '2026-11-25'))
      .toMatchObject({ anomalies: 0, normalPredictions: 0 });
    expect(summary.anomalyTrend.find((point) => point.date === '2026-11-25'))
      .toEqual({ date: '2026-11-25', anomalies: 1, normalPredictions: 2 });
    expect(summary.protocolDistribution).toEqual([
      { protocol: 'tcp', count: 12 },
      { protocol: 'unknown', count: 6 },
    ]);
    expect(summary.recentAnalyses).toEqual([{
      id: predictionId.toHexString(),
      eventId: eventId.toHexString(),
      createdAt: createdAt.toISOString(),
      result: { anomaly: true, score: 0.7, threshold: 0.5 },
      source: { ip: '192.0.2.1', port: 40000 },
      destination: { ip: '198.51.100.2', port: 443 },
      protocol: 'tcp',
    }]);
    expect(summary.alerts).toEqual({
      available: true,
      counts: { open: 2, investigating: 0, resolved: 1 },
      recent: [{
        id: expect.any(String),
        title: 'Signal d’anomalie réseau',
        createdAt: createdAt.toISOString(),
        priority: 'medium',
        status: 'open',
      }],
    });
    expect(eventCollection.countDocuments).toHaveBeenCalledWith();
    expect(eventCollection.aggregate).toHaveBeenCalledWith(expect.arrayContaining([
      { $match: { kind: 'network_flow' } },
    ]));
    expect(predictionCollection.aggregate).toHaveBeenCalledTimes(4);
    expect(predictionCollection.aggregate).toHaveBeenCalledWith(expect.arrayContaining([
      { $group: { _id: '$eventId' } },
      { $count: 'totalAnalyzedFlows' },
    ]));
    expect(predictionCollection.aggregate).toHaveBeenCalledWith(expect.arrayContaining([
      { $limit: 8 },
      expect.objectContaining({
        $lookup: expect.objectContaining({
          from: 'network_events',
          localField: 'eventId',
          foreignField: '_id',
        }),
      }),
    ]));

  });
});
