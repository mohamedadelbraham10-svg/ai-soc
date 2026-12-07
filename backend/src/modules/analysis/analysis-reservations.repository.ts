import { randomUUID } from 'node:crypto';
import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type {
  AnalysisReservationClaim,
  AnalysisReservationSnapshot,
  AnalysisReservationStatus,
  AnalysisReservationsStore,
  PublishedAnalysisResult,
} from './analysis-reservations.types.js';

type AnalysisReservationDocument = {
  _id: ObjectId;
  eventId: ObjectId;
  status: AnalysisReservationStatus;
  generation: number;
  leaseToken?: string;
  leaseExpiresAt?: Date;
  publishedResult?: PublishedAnalysisResult;
  createdAt: Date;
  updatedAt: Date;
};

const defaultLeaseDurationMs = 60_000;

export class AnalysisReservationsRepository implements AnalysisReservationsStore {
  constructor(
    private readonly db: Db,
    private readonly leaseDurationMs = defaultLeaseDurationMs,
  ) {
    if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new Error('La durée de réservation doit être un nombre positif.');
    }
  }

  private get reservations(): Collection<AnalysisReservationDocument> {
    return this.db.collection<AnalysisReservationDocument>('analysis_reservations');
  }

  async ensureIndexes(): Promise<void> {
    await this.reservations.createIndex({ eventId: 1 }, { unique: true });
  }

  async acquire(eventId: ObjectId): Promise<AnalysisReservationClaim> {
    const now = new Date();
    const leaseToken = randomUUID();
    try {
      await this.reservations.updateOne(
        { eventId },
        {
          $setOnInsert: {
            _id: new ObjectId(),
            eventId,
            status: 'pending',
            generation: 0,
            createdAt: now,
            updatedAt: now,
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }

    const acquired = await this.reservations.findOneAndUpdate(
      {
        eventId,
        $or: [
          { status: 'pending' },
          { status: 'failed' },
          { status: 'running', leaseExpiresAt: { $lte: now } },
        ],
      },
      {
        $inc: { generation: 1 },
        $set: {
          status: 'running',
          leaseToken,
          leaseExpiresAt: new Date(now.getTime() + this.leaseDurationMs),
          updatedAt: now,
        },
      },
      { returnDocument: 'after' },
    );
    if (acquired) {
      return {
        acquired: true,
        leaseToken,
        generation: acquired.generation,
        publishedResult: acquired.publishedResult ?? null,
      };
    }

    const current = await this.reservations.findOne({ eventId });
    if (!current) throw new Error('Réservation d’analyse introuvable après sa création.');
    return {
      acquired: false,
      status: current.status,
      generation: current.generation,
      publishedResult: current.publishedResult ?? null,
    };
  }

  async find(eventId: ObjectId): Promise<AnalysisReservationSnapshot | null> {
    const document = await this.reservations.findOne({ eventId });
    return document ? {
      status: document.status,
      generation: document.generation,
      publishedResult: document.publishedResult ?? null,
    } : null;
  }

  async publish(
    eventId: ObjectId,
    leaseToken: string,
    generation: number,
    result: PublishedAnalysisResult,
  ): Promise<PublishedAnalysisResult | null> {
    if (!result.eventId.equals(eventId)) {
      throw new Error('Le résultat publié doit appartenir à l’événement réservé.');
    }
    const now = new Date();
    const updated = await this.reservations.findOneAndUpdate(
      {
        eventId,
        status: 'running',
        leaseToken,
        generation,
        leaseExpiresAt: { $gt: now },
        publishedResult: { $exists: false },
      },
      { $set: { publishedResult: result, updatedAt: now } },
      { returnDocument: 'after' },
    );
    return updated?.publishedResult ?? null;
  }

  async renew(eventId: ObjectId, leaseToken: string, generation: number): Promise<boolean> {
    const now = new Date();
    const result = await this.reservations.updateOne(
      { eventId, status: 'running', leaseToken, generation, leaseExpiresAt: { $gt: now } },
      { $set: { leaseExpiresAt: new Date(now.getTime() + this.leaseDurationMs), updatedAt: now } },
    );
    return result.modifiedCount === 1;
  }

  async complete(eventId: ObjectId, leaseToken: string, generation: number): Promise<boolean> {
    const now = new Date();
    const result = await this.reservations.updateOne(
      { eventId, status: 'running', leaseToken, generation, leaseExpiresAt: { $gt: now } },
      {
        $set: { status: 'completed', updatedAt: now },
        $unset: { leaseToken: '', leaseExpiresAt: '' },
      },
    );
    return result.modifiedCount === 1;
  }

  async reconcileMaterialized(
    eventId: ObjectId,
    generation: number,
    result: PublishedAnalysisResult,
  ): Promise<boolean> {
    const materializedResultFilter: Filter<AnalysisReservationDocument> = {
      eventId,
      generation,
      'publishedResult.eventId': result.eventId,
      'publishedResult.importId': result.importId,
      'publishedResult.model': result.model,
      'publishedResult.modelVersion': result.modelVersion,
      'publishedResult.preprocessingVersion': result.preprocessingVersion,
      // null correspond aussi à un champ absent : réservations antérieures à la Mission 25B.
      'publishedResult.modelSha256': result.modelSha256 ?? null,
      'publishedResult.result.anomaly': result.result.anomaly,
      'publishedResult.result.score': result.result.score,
      'publishedResult.result.threshold': result.result.threshold,
      'publishedResult.createdAt': result.createdAt,
      'publishedResult.triggeredBy': result.triggeredBy,
    };
    const now = new Date();
    const updateResult = await this.reservations.updateOne(
      {
        ...materializedResultFilter,
        status: { $in: ['running', 'failed'] },
      },
      {
        $set: { status: 'completed', updatedAt: now },
        $unset: { leaseToken: '', leaseExpiresAt: '' },
      },
    );
    if (updateResult.modifiedCount === 1) return true;

    const current = await this.reservations.findOne({
      ...materializedResultFilter,
      status: 'completed',
    });
    return current !== null;
  }

  async fail(eventId: ObjectId, leaseToken: string, generation: number): Promise<boolean> {
    const now = new Date();
    const result = await this.reservations.updateOne(
      { eventId, status: 'running', leaseToken, generation, leaseExpiresAt: { $gt: now } },
      {
        $set: { status: 'failed', updatedAt: now },
        $unset: { leaseToken: '', leaseExpiresAt: '' },
      },
    );
    return result.modifiedCount === 1;
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
