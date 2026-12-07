import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type {
  IdempotentPredictionOutcome,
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
      this.predictions.createIndex(
        { idempotencyEventId: 1 },
        { unique: true, partialFilterExpression: { idempotencyEventId: { $exists: true } } },
      ),
    ]);
  }

  async create(input: Omit<PredictionDocument, '_id'>): Promise<PredictionDto> {
    const document: PredictionDocument = { _id: new ObjectId(), ...input };
    await this.predictions.insertOne(document);
    return toPredictionDto(document);
  }

  async findLatestByEventId(eventId: ObjectId): Promise<PredictionDto | null> {
    const document = await this.predictions.findOne(
      { eventId, deletedAt: { $exists: false } },
      { sort: { createdAt: -1, _id: -1 } },
    );
    return document ? toPredictionDto(document) : null;
  }

  async hasDeletedForEvent(eventId: ObjectId): Promise<boolean> {
    const deleted = await this.predictions.findOne(
      { eventId, deletedAt: { $exists: true } },
      { projection: { _id: 1 } },
    );
    return deleted !== null;
  }

  async createIdempotently(
    input: Omit<PredictionDocument, '_id' | 'idempotencyEventId'>,
  ): Promise<IdempotentPredictionOutcome> {
    const existing = await this.findLatestByEventId(input.eventId);
    if (existing) return { status: 'existing', prediction: existing };

    // Prédictions historiques supprimées avant la Mission 21B : elles n'ont plus
    // d'idempotencyEventId et ne réservent donc pas l'index. Ce contrôle n'est pas
    // atomique ; la migration M21B remet le champ pour rendre la protection atomique.
    if (await this.hasDeletedForEvent(input.eventId)) return { status: 'deleted' };

    const document: PredictionDocument = {
      _id: new ObjectId(),
      ...input,
      idempotencyEventId: input.eventId,
    };
    try {
      // L'index unique partiel idempotencyEventId garantit au plus un document par
      // événement. softDelete conserve ce champ : un document supprimé continue donc
      // d'occuper la place et $setOnInsert ne peut jamais insérer une nouvelle prédiction.
      await this.predictions.updateOne(
        { idempotencyEventId: input.eventId },
        { $setOnInsert: document },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }

    const holder = await this.predictions.findOne({ idempotencyEventId: input.eventId });
    if (!holder) throw new Error('Prédiction non disponible après une création idempotente.');
    if (holder.deletedAt) return { status: 'deleted' };
    return {
      status: holder._id.equals(document._id) ? 'created' : 'existing',
      prediction: toPredictionDto(holder),
    };
  }

  async list(options: PredictionListOptions): Promise<PredictionPage> {
    const filter = toMongoFilter(options.filters);
    filter.deletedAt = { $exists: false };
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
    const document = await this.predictions.findOne({
      _id: id,
      deletedAt: { $exists: false },
    });
    return document ? toPredictionDto(document) : null;
  }

  async softDelete(id: ObjectId, deletedBy: ObjectId): Promise<PredictionDto | null> {
    const deletedAt = new Date();
    const result = await this.predictions.findOneAndUpdate(
      { _id: id, deletedAt: { $exists: false } },
      {
        // idempotencyEventId est volontairement conservé : il réserve l'événement dans
        // l'index unique partiel et empêche atomiquement toute recréation.
        $set: { deletedAt, deletedBy },
      },
      { returnDocument: 'after' },
    );
    return result ? toPredictionDto(result) : null;
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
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
    modelSha256: document.modelSha256 ?? null,
    result: {
      anomaly: document.result.anomaly,
      score: document.result.score,
      threshold: document.result.threshold,
    },
    createdAt: document.createdAt.toISOString(),
    triggeredBy: document.triggeredBy.toHexString(),
  };
}
