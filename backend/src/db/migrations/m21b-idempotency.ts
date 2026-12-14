import type { Db, Document, ObjectId } from 'mongodb';
import { parseMongoUri } from '../../config/mongodb-uri.js';

/**
 * Migration M21B : consolidation atomique de l'idempotence des alertes et des prédictions.
 *
 * Elle n'est JAMAIS appelée au démarrage du backend. Elle est lancée uniquement par
 * le script explicite src/scripts/migrate-m21b-idempotency.ts (simulation par défaut).
 *
 * Opérations en mode exécution :
 * 1. remettre idempotencyEventId = eventId sur les prédictions supprimées qui en sont
 *    dépourvues (suppressions antérieures à la Mission 21B) ;
 * 2. créer l'index unique partiel alerts_eventId_unique.
 */

export const ALERTS_EVENT_UNIQUE_INDEX_NAME = 'alerts_eventId_unique';
export const alertsEventUniqueIndex = {
  key: { eventId: 1 },
  options: {
    name: ALERTS_EVENT_UNIQUE_INDEX_NAME,
    unique: true,
    partialFilterExpression: { eventId: { $type: 'objectId' } },
  },
} as const;

const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const databaseNamePattern = /^[A-Za-z0-9_-]{1,63}$/;

export type IndexState = 'present' | 'absent' | 'conflicting';

export type M21bAnalysis = {
  databaseName: string;
  alerts: {
    total: number;
    missingOrInvalidEventId: number;
    duplicateEventIdGroups: number;
    duplicateEventIdDocuments: number;
    duplicatePredictionIdGroups: number;
  };
  predictions: {
    total: number;
    active: number;
    deleted: number;
    activeWithoutIdempotencyKey: number;
    deletedWithoutIdempotencyKey: number;
    deletedWithInvalidEventId: number;
    idempotencyKeyMismatches: number;
    eventsWithSeveralActive: number;
    backfillCandidates: number;
    skippedAlreadyReserved: number;
    skippedSeveralForSameEvent: number;
  };
  indexes: {
    alertsEventUnique: IndexState;
    predictionsIdempotencyUnique: IndexState;
  };
  blockers: string[];
  warnings: string[];
};

export type M21bReport = M21bAnalysis & {
  mode: 'simulation' | 'execution';
  applied: { backfilledPredictions: number; backfillConflicts: number; alertsIndexCreated: boolean };
  verification: { ok: boolean; details: string[] } | null;
};

/** Marqueur de format du fichier de sauvegarde, vérifié par le script de retour arrière. */
export const M21B_BACKUP_FORMAT = 'ai-soc-m21b-backup-v1';

export type M21bBackupSnapshot = {
  format: typeof M21B_BACKUP_FORMAT;
  databaseName: string;
  createdAt: string;
  predictionIdsToBackfill: ObjectId[];
  alertsIndexToCreate: string | null;
};

/** Seule base pour laquelle l'option --allow-dev peut être utilisée. */
export const DEV_DATABASE_NAME = 'ai_soc_dev';

export type MigrationTargetOptions = {
  /** Option --allow-dev : autorise UNIQUEMENT la base ai_soc_dev, avec confirmation exacte. */
  allowDev?: boolean;
  /** Option --confirm-db : doit être strictement identique au nom de la base cible. */
  confirmDatabase?: string;
};

/** Valide une cible de migration. Lève une erreur au moindre doute (refus par défaut). */
export function assertMigrationTarget(
  uri: string,
  databaseName: string,
  options: MigrationTargetOptions = {},
): { host: string; databaseName: string; devTarget: boolean } {
  if (!databaseNamePattern.test(databaseName)) {
    throw new Error('Nom de base invalide ou ambigu : arrêt.');
  }
  if (options.confirmDatabase !== undefined && options.confirmDatabase !== databaseName) {
    throw new Error('La confirmation --confirm-db ne correspond pas exactement au nom de la base cible : arrêt.');
  }
  const mentionsDev = databaseName.toLowerCase().includes(DEV_DATABASE_NAME);
  if (options.allowDev) {
    if (databaseName !== DEV_DATABASE_NAME) {
      throw new Error('--allow-dev est strictement réservé à la base de développement (nom exact) : arrêt.');
    }
    if (options.confirmDatabase !== DEV_DATABASE_NAME) {
      throw new Error('--allow-dev exige --confirm-db avec le nom exact de la base de développement : arrêt.');
    }
  } else if (mentionsDev) {
    throw new Error('La base de développement est refusée sans --allow-dev et confirmation explicite de son nom exact.');
  }
  if (uri.includes(',')) throw new Error('URI MongoDB multi-hôte refusée : cible ambiguë.');
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('URI MongoDB illisible : arrêt.');
  }
  if (parsed.protocol !== 'mongodb:') throw new Error('Seules les URI mongodb:// locales sont acceptées.');
  if (!localHosts.has(parsed.hostname)) throw new Error('Seul un serveur MongoDB local (localhost) est accepté.');
  const uriDatabase = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (uriDatabase !== '') {
    throw new Error('L’URI ne doit pas contenir de nom de base : la base cible est fournie séparément, sans ambiguïté.');
  }
  if (uri.toLowerCase().includes(DEV_DATABASE_NAME)) throw new Error('URI faisant référence à la base de développement : arrêt.');
  // Mission MONGODB-05 : même politique que MONGODB_URI (options limitées, pas de proxy).
  parseMongoUri(uri);
  return { host: parsed.host, databaseName, devTarget: databaseName === DEV_DATABASE_NAME };
}

/** Analyse strictement en lecture seule (find, aggregate, countDocuments, indexes). */
export async function analyzeM21b(db: Db): Promise<M21bAnalysis> {
  const alerts = db.collection('alerts');
  const predictions = db.collection('predictions');
  const blockers: string[] = [];
  const warnings: string[] = [];
  const isObjectId = { $type: 'objectId' };
  const deletedFilter = { deletedAt: { $exists: true } };
  const activeFilter = { deletedAt: { $exists: false } };

  const [
    alertsTotal,
    alertsInvalidEventId,
    duplicateEventIds,
    duplicatePredictionIds,
    predictionsTotal,
    activeCount,
    deletedCount,
    activeWithoutKey,
    deletedWithoutKey,
    deletedInvalidEventId,
    keyMismatches,
    severalActive,
  ] = await Promise.all([
    alerts.countDocuments({}),
    alerts.countDocuments({ eventId: { $not: isObjectId } }),
    alerts.aggregate<{ n: number }>([
      { $match: { eventId: isObjectId } },
      { $group: { _id: '$eventId', n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ]).toArray(),
    alerts.aggregate([
      { $group: { _id: '$predictionId', n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ]).toArray(),
    predictions.countDocuments({}),
    predictions.countDocuments(activeFilter),
    predictions.countDocuments(deletedFilter),
    predictions.countDocuments({ ...activeFilter, idempotencyEventId: { $exists: false } }),
    predictions.countDocuments({ ...deletedFilter, idempotencyEventId: { $exists: false } }),
    predictions.countDocuments({ ...deletedFilter, idempotencyEventId: { $exists: false }, eventId: { $not: isObjectId } }),
    predictions.countDocuments({ idempotencyEventId: { $exists: true }, $expr: { $ne: ['$idempotencyEventId', '$eventId'] } }),
    predictions.aggregate([
      { $match: activeFilter },
      { $group: { _id: '$eventId', n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ]).toArray(),
  ]);

  const plan = await planBackfill(db);
  const indexes = {
    alertsEventUnique: await alertsEventIndexState(db),
    predictionsIdempotencyUnique: await predictionsIdempotencyIndexState(db),
  };

  if (duplicateEventIds.length > 0) {
    blockers.push(`${duplicateEventIds.length} eventId en doublon dans alerts : l’index unique ne peut pas être créé.`);
  }
  if (indexes.alertsEventUnique === 'conflicting') {
    blockers.push('Un index existant sur alerts.eventId ne correspond pas à la spécification attendue.');
  }
  if (indexes.predictionsIdempotencyUnique !== 'present') {
    blockers.push('L’index unique partiel predictions.idempotencyEventId est absent ou non conforme.');
  }
  if (keyMismatches > 0) {
    blockers.push(`${keyMismatches} prédiction(s) avec idempotencyEventId différent de eventId.`);
  }
  if (alertsInvalidEventId > 0) {
    warnings.push(`${alertsInvalidEventId} alerte(s) sans eventId ObjectId : exclues de l’index partiel.`);
  }
  if (deletedInvalidEventId > 0) {
    warnings.push(`${deletedInvalidEventId} prédiction(s) supprimée(s) sans eventId valide : non migrées.`);
  }
  if (activeWithoutKey > 0) {
    warnings.push(`${activeWithoutKey} prédiction(s) active(s) historique(s) sans idempotencyEventId : non couvertes par l’index.`);
  }
  if (severalActive.length > 0) {
    warnings.push(`${severalActive.length} événement(s) avec plusieurs prédictions actives.`);
  }
  if (duplicatePredictionIds.length > 0) {
    warnings.push(`${duplicatePredictionIds.length} predictionId en doublon dans alerts.`);
  }

  return {
    databaseName: db.databaseName,
    alerts: {
      total: alertsTotal,
      missingOrInvalidEventId: alertsInvalidEventId,
      duplicateEventIdGroups: duplicateEventIds.length,
      duplicateEventIdDocuments: duplicateEventIds.reduce((sum, group) => sum + group.n, 0),
      duplicatePredictionIdGroups: duplicatePredictionIds.length,
    },
    predictions: {
      total: predictionsTotal,
      active: activeCount,
      deleted: deletedCount,
      activeWithoutIdempotencyKey: activeWithoutKey,
      deletedWithoutIdempotencyKey: deletedWithoutKey,
      deletedWithInvalidEventId: deletedInvalidEventId,
      idempotencyKeyMismatches: keyMismatches,
      eventsWithSeveralActive: severalActive.length,
      backfillCandidates: plan.candidates.length,
      skippedAlreadyReserved: plan.skippedAlreadyReserved,
      skippedSeveralForSameEvent: plan.skippedSeveralForSameEvent,
    },
    indexes,
    blockers,
    warnings,
  };
}

/**
 * Simulation par défaut. En mode exécution, aucune écriture n'a lieu si un bloqueur existe,
 * et la sauvegarde (callback backup) est réalisée AVANT toute écriture.
 */
export async function runM21bMigration(
  db: Db,
  options: { execute: boolean; backup?: (snapshot: M21bBackupSnapshot) => Promise<void> },
): Promise<M21bReport> {
  const analysis = await analyzeM21b(db);
  const report: M21bReport = {
    ...analysis,
    mode: options.execute ? 'execution' : 'simulation',
    applied: { backfilledPredictions: 0, backfillConflicts: 0, alertsIndexCreated: false },
    verification: null,
  };
  if (!options.execute || analysis.blockers.length > 0) return report;
  if (!options.backup) throw new Error('Une sauvegarde préalable est obligatoire en mode exécution.');

  const plan = await planBackfill(db);
  await options.backup({
    format: M21B_BACKUP_FORMAT,
    databaseName: db.databaseName,
    createdAt: new Date().toISOString(),
    predictionIdsToBackfill: plan.candidates.map((candidate) => candidate._id),
    alertsIndexToCreate: analysis.indexes.alertsEventUnique === 'absent' ? ALERTS_EVENT_UNIQUE_INDEX_NAME : null,
  });

  const predictions = db.collection('predictions');
  for (const candidate of plan.candidates) {
    try {
      const result = await predictions.updateOne(
        { _id: candidate._id, deletedAt: { $exists: true }, idempotencyEventId: { $exists: false } },
        { $set: { idempotencyEventId: candidate.eventId } },
      );
      report.applied.backfilledPredictions += result.modifiedCount;
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      report.applied.backfillConflicts += 1;
    }
  }

  if (analysis.indexes.alertsEventUnique === 'absent') {
    await db.collection('alerts').createIndex(alertsEventUniqueIndex.key, alertsEventUniqueIndex.options);
    report.applied.alertsIndexCreated = true;
  }

  const after = await analyzeM21b(db);
  const details: string[] = [];
  if (after.indexes.alertsEventUnique !== 'present') details.push('Index alerts_eventId_unique absent après migration.');
  if (after.predictions.backfillCandidates !== 0) {
    details.push(`${after.predictions.backfillCandidates} prédiction(s) supprimée(s) restent sans idempotencyEventId.`);
  }
  if (after.alerts.duplicateEventIdGroups !== 0) details.push('Des doublons eventId subsistent dans alerts.');
  if (after.predictions.total !== analysis.predictions.total || after.alerts.total !== analysis.alerts.total) {
    details.push('Le nombre de documents a changé pendant la migration.');
  }
  report.verification = { ok: details.length === 0, details };
  return report;
}

async function planBackfill(db: Db): Promise<{
  candidates: Array<{ _id: ObjectId; eventId: ObjectId }>;
  skippedAlreadyReserved: number;
  skippedSeveralForSameEvent: number;
}> {
  const predictions = db.collection('predictions');
  const orphans = await predictions
    .find(
      { deletedAt: { $exists: true }, idempotencyEventId: { $exists: false }, eventId: { $type: 'objectId' } },
      { projection: { _id: 1, eventId: 1 }, sort: { deletedAt: -1, _id: -1 } },
    )
    .toArray() as Array<{ _id: ObjectId; eventId: ObjectId }>;

  const candidates: Array<{ _id: ObjectId; eventId: ObjectId }> = [];
  const seenEvents = new Set<string>();
  let skippedAlreadyReserved = 0;
  let skippedSeveralForSameEvent = 0;
  for (const orphan of orphans) {
    const key = orphan.eventId.toHexString();
    if (seenEvents.has(key)) {
      skippedSeveralForSameEvent += 1;
      continue;
    }
    seenEvents.add(key);
    const holder = await predictions.findOne({ idempotencyEventId: orphan.eventId }, { projection: { _id: 1 } });
    if (holder) {
      skippedAlreadyReserved += 1;
      continue;
    }
    candidates.push(orphan);
  }
  return { candidates, skippedAlreadyReserved, skippedSeveralForSameEvent };
}

async function listIndexesIfExists(db: Db, collection: string): Promise<Document[]> {
  const exists = await db.listCollections({ name: collection }, { nameOnly: true }).toArray();
  return exists.length === 0 ? [] : db.collection(collection).indexes();
}

export async function alertsEventIndexState(db: Db): Promise<IndexState> {
  const indexes = await listIndexesIfExists(db, 'alerts');
  const onEventId = indexes.filter((index) => sameKey(index.key, { eventId: 1 })
    || index.name === ALERTS_EVENT_UNIQUE_INDEX_NAME);
  if (onEventId.length === 0) return 'absent';
  const conforming = onEventId.length === 1
    && onEventId[0]!.name === ALERTS_EVENT_UNIQUE_INDEX_NAME
    && onEventId[0]!.unique === true
    && sameKey(onEventId[0]!.key, { eventId: 1 })
    && JSON.stringify(onEventId[0]!.partialFilterExpression) === JSON.stringify({ eventId: { $type: 'objectId' } });
  return conforming ? 'present' : 'conflicting';
}

async function predictionsIdempotencyIndexState(db: Db): Promise<IndexState> {
  const indexes = await listIndexesIfExists(db, 'predictions');
  const onKey = indexes.filter((index) => sameKey(index.key, { idempotencyEventId: 1 }));
  if (onKey.length === 0) return 'absent';
  return onKey.length === 1 && onKey[0]!.unique === true && onKey[0]!.partialFilterExpression !== undefined
    ? 'present'
    : 'conflicting';
}

function sameKey(actual: unknown, expected: Record<string, number>): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
