import type { ObjectId } from 'mongodb';

export type PredictionResult = {
  anomaly: boolean;
  score: number;
  threshold: number;
};

export type PredictionDocument = {
  _id: ObjectId;
  idempotencyEventId?: ObjectId;
  eventId: ObjectId;
  importId: ObjectId;
  model: 'isolation-forest-v1';
  modelVersion: 'v1';
  preprocessingVersion: string;
  /** SHA-256 de l'artefact chargé par FastAPI. Absent des prédictions antérieures à la Mission 25B. */
  modelSha256?: string;
  result: PredictionResult;
  createdAt: Date;
  triggeredBy: ObjectId;
  deletedAt?: Date;
  deletedBy?: ObjectId;
};

/**
 * Résultat d’une matérialisation idempotente :
 * - `created`  : cet appel a inséré la prédiction de l’événement ;
 * - `existing` : une prédiction active existait déjà ;
 * - `deleted`  : la prédiction de l’événement a été supprimée logiquement et ne sera jamais recréée.
 */
export type IdempotentPredictionOutcome =
  | { status: 'created'; prediction: PredictionDto }
  | { status: 'existing'; prediction: PredictionDto }
  | { status: 'deleted' };

export type PredictionDto = {
  id: string;
  eventId: string;
  importId: string;
  model: PredictionDocument['model'];
  modelVersion: PredictionDocument['modelVersion'];
  preprocessingVersion: string;
  /** null pour une prédiction antérieure à la Mission 25B (empreinte non enregistrée). */
  modelSha256: string | null;
  result: PredictionResult;
  createdAt: string;
  triggeredBy: string;
};

export type PredictionFilters = {
  eventId?: ObjectId;
  importId?: ObjectId;
  anomaly?: boolean;
  from?: Date;
  to?: Date;
};

export type PredictionCursor = {
  createdAt: Date;
  id: ObjectId;
};

export type PredictionListOptions = {
  filters: PredictionFilters;
  limit: number;
  before?: PredictionCursor;
};

export type PredictionPage = {
  items: PredictionDto[];
  nextCursor: string | null;
};

export interface PredictionsStore {
  ensureIndexes(): Promise<void>;
  create(input: Omit<PredictionDocument, '_id'>): Promise<PredictionDto>;
  findLatestByEventId(eventId: ObjectId): Promise<PredictionDto | null>;
  /** Indique si au moins une prédiction de cet événement a été supprimée logiquement. */
  hasDeletedForEvent(eventId: ObjectId): Promise<boolean>;
  createIdempotently(input: Omit<PredictionDocument, '_id' | 'idempotencyEventId'>): Promise<IdempotentPredictionOutcome>;
  list(options: PredictionListOptions): Promise<PredictionPage>;
  findById(id: ObjectId): Promise<PredictionDto | null>;
  softDelete(id: ObjectId, deletedBy: ObjectId): Promise<PredictionDto | null>;
}
