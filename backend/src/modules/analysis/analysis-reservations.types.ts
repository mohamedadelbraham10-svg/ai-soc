import type { ObjectId } from 'mongodb';
import type { PredictionDocument } from '../predictions/predictions.types.js';

export type AnalysisReservationStatus = 'pending' | 'running' | 'completed' | 'failed';
export type PublishedAnalysisResult = Omit<PredictionDocument, '_id' | 'idempotencyEventId'>;

export type AnalysisReservationClaim =
  | {
    acquired: true;
    leaseToken: string;
    generation: number;
    publishedResult: PublishedAnalysisResult | null;
  }
  | {
    acquired: false;
    status: AnalysisReservationStatus;
    generation: number;
    publishedResult: PublishedAnalysisResult | null;
  };

export type AnalysisReservationSnapshot = {
  status: AnalysisReservationStatus;
  generation: number;
  publishedResult: PublishedAnalysisResult | null;
};

export interface AnalysisReservationsStore {
  ensureIndexes(): Promise<void>;
  acquire(eventId: ObjectId): Promise<AnalysisReservationClaim>;
  find(eventId: ObjectId): Promise<AnalysisReservationSnapshot | null>;
  publish(
    eventId: ObjectId,
    leaseToken: string,
    generation: number,
    result: PublishedAnalysisResult,
  ): Promise<PublishedAnalysisResult | null>;
  renew(eventId: ObjectId, leaseToken: string, generation: number): Promise<boolean>;
  complete(eventId: ObjectId, leaseToken: string, generation: number): Promise<boolean>;
  reconcileMaterialized(
    eventId: ObjectId,
    generation: number,
    result: PublishedAnalysisResult,
  ): Promise<boolean>;
  fail(eventId: ObjectId, leaseToken: string, generation: number): Promise<boolean>;
}
