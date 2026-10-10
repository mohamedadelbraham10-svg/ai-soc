import { ObjectId } from 'mongodb';
import type { PredictionsListQuery } from './predictions.schemas.js';
import { decodePredictionCursor } from './predictions.schemas.js';
import type { PredictionFilters, PredictionPage, PredictionsStore } from './predictions.types.js';

export class PredictionsService {
  constructor(private readonly predictions: PredictionsStore) {}

  list(query: PredictionsListQuery): Promise<PredictionPage> {
    const filters: PredictionFilters = {
      ...(query.eventId === undefined ? {} : { eventId: new ObjectId(query.eventId) }),
      ...(query.importId === undefined ? {} : { importId: new ObjectId(query.importId) }),
      ...(query.anomaly === undefined ? {} : { anomaly: query.anomaly }),
      ...(query.from === undefined ? {} : { from: new Date(query.from) }),
      ...(query.to === undefined ? {} : { to: new Date(query.to) }),
    };
    const before = query.before === undefined ? undefined : decodePredictionCursor(query.before);

    return this.predictions.list({
      filters,
      limit: query.limit,
      ...(before === undefined ? {} : {
        before: { createdAt: before.createdAt, id: new ObjectId(before.id) },
      }),
    });
  }

  findById(id: string) {
    return this.predictions.findById(new ObjectId(id));
  }
}
