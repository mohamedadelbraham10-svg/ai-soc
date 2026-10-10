import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type {
  PredictionDocument,
  PredictionDto,
  PredictionFilters,
  PredictionListOptions,
  PredictionPage,
  PredictionsStore,
} from './predictions.types.js';
import { encodePredictionCursor } from './predictions.schemas.js';

export class PredictionsRepository implements PredictionsStore {
  constructor(private readonly db: Db) {}

  private get predictions(): Collection<PredictionDocument> {
    return this.db.collection<PredictionDocument>('predictions');
  }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.predictions.createIndex({ eventId: 1, createdAt: -1 }),
      this.predictions.createIndex({ createdAt: -1 }),
      this.predictions.createIndex({ importId: 1, createdAt: -1 }),
    ]);
  }

  async create(input: Omit<PredictionDocument, '_id'>): Promise<PredictionDto> {
    const document: PredictionDocument = { _id: new ObjectId(), ...input };
    await this.predictions.insertOne(document);
    return toPredictionDto(document);
  }

  async list(options: PredictionListOptions): Promise<PredictionPage> {
    const filter = toMongoFilter(options.filters);
    if (options.before) {
      filter.$or = [
        { createdAt: { $lt: options.before.createdAt } },
        { createdAt: options.before.createdAt, _id: { $lt: options.before.id } },
      ];
    }

    const documents = await this.predictions
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(options.limit + 1)
      .toArray();

    const hasMore = documents.length > options.limit;
    const pageDocuments = hasMore ? documents.slice(0, options.limit) : documents;
    const last = pageDocuments.at(-1);
    return {
      items: pageDocuments.map(toPredictionDto),
      nextCursor: hasMore && last
        ? encodePredictionCursor({ createdAt: last.createdAt, id: last._id.toHexString() })
        : null,
    };
  }

  async findById(id: ObjectId): Promise<PredictionDto | null> {
    const document = await this.predictions.findOne({ _id: id });
    return document ? toPredictionDto(document) : null;
  }
}

function toMongoFilter(filters: PredictionFilters): Filter<PredictionDocument> {
  const filter: Filter<PredictionDocument> = {};
  if (filters.eventId !== undefined) filter.eventId = filters.eventId;
  if (filters.importId !== undefined) filter.importId = filters.importId;
  if (filters.anomaly !== undefined) filter['result.anomaly'] = filters.anomaly;
  if (filters.from !== undefined || filters.to !== undefined) {
    const createdAt: { $gte?: Date; $lte?: Date } = {};
    if (filters.from !== undefined) createdAt.$gte = filters.from;
    if (filters.to !== undefined) createdAt.$lte = filters.to;
    filter.createdAt = createdAt;
  }
  return filter;
}

function toPredictionDto(document: PredictionDocument): PredictionDto {
  return {
    id: document._id.toHexString(),
    eventId: document.eventId.toHexString(),
    importId: document.importId.toHexString(),
    model: document.model,
    modelVersion: document.modelVersion,
    preprocessingVersion: document.preprocessingVersion,
    result: {
      anomaly: document.result.anomaly,
      score: document.result.score,
      threshold: document.result.threshold,
    },
    createdAt: document.createdAt.toISOString(),
    triggeredBy: document.triggeredBy.toHexString(),
  };
}
