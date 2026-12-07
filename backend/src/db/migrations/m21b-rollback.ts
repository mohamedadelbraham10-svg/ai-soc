import { BSON, ObjectId, type Db } from 'mongodb';
import {
  ALERTS_EVENT_UNIQUE_INDEX_NAME,
  M21B_BACKUP_FORMAT,
  alertsEventIndexState,
  type IndexState,
  type M21bBackupSnapshot,
} from './m21b-idempotency.js';

/**
 * Retour arrière de la migration M21B, à partir du fichier de sauvegarde écrit par la migration.
 *
 * Il n'annule QUE les écritures de la migration :
 * 1. retire idempotencyEventId des prédictions listées dans predictionIdsToBackfill,
 *    uniquement si elles sont toujours supprimées et que la clé vaut encore eventId ;
 * 2. supprime l'index alerts_eventId_unique, uniquement si la migration l'a créé
 *    (alertsIndexToCreate renseigné) et s'il est toujours exactement conforme.
 *
 * Simulation par défaut. Aucune écriture si un bloqueur est détecté. Idempotent.
 * Jamais appelé au démarrage du backend.
 */

export const M21B_BACKUP_MAX_BYTES = 5 * 1024 * 1024;
export const M21B_BACKUP_MAX_PREDICTIONS = 100_000;

const backupKeys = ['alertsIndexToCreate', 'createdAt', 'databaseName', 'format', 'predictionIdsToBackfill'];

/** Lit et valide strictement un fichier de sauvegarde M21B. Lève une erreur au moindre écart. */
export function parseM21bBackup(text: string, expectedDatabaseName: string): M21bBackupSnapshot {
  if (Buffer.byteLength(text, 'utf8') > M21B_BACKUP_MAX_BYTES) {
    throw new Error('Fichier de sauvegarde trop volumineux : refusé.');
  }
  let raw: unknown;
  try {
    raw = BSON.EJSON.parse(text, { relaxed: false });
  } catch {
    throw new Error('Fichier de sauvegarde illisible (EJSON invalide) : refusé.');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Fichier de sauvegarde invalide : objet attendu.');
  }
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (JSON.stringify(keys) !== JSON.stringify(backupKeys)) {
    throw new Error('Fichier de sauvegarde invalide : champs inattendus ou manquants.');
  }
  if (record.format !== M21B_BACKUP_FORMAT) {
    throw new Error('Fichier de sauvegarde invalide : format inconnu.');
  }
  if (typeof record.databaseName !== 'string' || record.databaseName !== expectedDatabaseName) {
    throw new Error('La sauvegarde concerne une autre base que la base cible : refusée.');
  }
  if (typeof record.createdAt !== 'string' || Number.isNaN(Date.parse(record.createdAt))
    || new Date(record.createdAt).toISOString() !== record.createdAt) {
    throw new Error('Fichier de sauvegarde invalide : date de création invalide.');
  }
  if (record.alertsIndexToCreate !== null && record.alertsIndexToCreate !== ALERTS_EVENT_UNIQUE_INDEX_NAME) {
    throw new Error('Fichier de sauvegarde invalide : nom d’index inattendu.');
  }
  const ids = record.predictionIdsToBackfill;
  if (!Array.isArray(ids) || ids.length > M21B_BACKUP_MAX_PREDICTIONS) {
    throw new Error('Fichier de sauvegarde invalide : liste de prédictions invalide.');
  }
  const seen = new Set<string>();
  for (const id of ids) {
    if (!(id instanceof ObjectId)) throw new Error('Fichier de sauvegarde invalide : identifiant non ObjectId.');
    const hex = id.toHexString();
    if (seen.has(hex)) throw new Error('Fichier de sauvegarde invalide : identifiant en double.');
    seen.add(hex);
  }
  return {
    format: M21B_BACKUP_FORMAT,
    databaseName: record.databaseName,
    createdAt: record.createdAt,
    predictionIdsToBackfill: ids as ObjectId[],
    alertsIndexToCreate: record.alertsIndexToCreate as M21bBackupSnapshot['alertsIndexToCreate'],
  };
}

export type M21bRollbackIndexAction = 'drop' | 'already-absent' | 'keep-preexisting';

export type M21bRollbackAnalysis = {
  databaseName: string;
  alertsIndex: IndexState;
  indexAction: M21bRollbackIndexAction;
  predictions: {
    listed: number;
    toRestore: number;
    alreadyRestored: number;
    missing: number;
    notDeleted: number;
    keyMismatch: number;
  };
  totals: { alerts: number; predictions: number };
  blockers: string[];
  warnings: string[];
};

export type M21bRollbackReport = M21bRollbackAnalysis & {
  mode: 'simulation' | 'execution';
  applied: { restoredPredictions: number; alertsIndexDropped: boolean };
  verification: { ok: boolean; details: string[] } | null;
};

/** Analyse strictement en lecture seule (find, countDocuments, indexes). */
export async function analyzeM21bRollback(db: Db, backup: M21bBackupSnapshot): Promise<M21bRollbackAnalysis> {
  if (backup.databaseName !== db.databaseName) {
    throw new Error('La sauvegarde concerne une autre base que la base connectée : arrêt.');
  }
  const blockers: string[] = [];
  const warnings: string[] = [];
  const alertsIndex = await alertsEventIndexState(db);

  let indexAction: M21bRollbackIndexAction;
  if (backup.alertsIndexToCreate === null) {
    indexAction = 'keep-preexisting';
    if (alertsIndex !== 'present') {
      warnings.push('L’index alerts_eventId_unique existait avant la migration mais n’est plus conforme : il n’est pas modifié.');
    }
  } else if (alertsIndex === 'present') {
    indexAction = 'drop';
  } else if (alertsIndex === 'absent') {
    indexAction = 'already-absent';
  } else {
    indexAction = 'already-absent';
    blockers.push('Un index inattendu existe sur alerts.eventId : il ne correspond pas à celui créé par la migration et ne sera pas supprimé.');
  }

  const listed = backup.predictionIdsToBackfill;
  const documents = listed.length === 0 ? [] : await db.collection('predictions')
    .find({ _id: { $in: listed } }, { projection: { _id: 1, eventId: 1, idempotencyEventId: 1, deletedAt: 1 } })
    .toArray();
  let toRestore = 0;
  let alreadyRestored = 0;
  let notDeleted = 0;
  let keyMismatch = 0;
  for (const document of documents) {
    if (!(document.deletedAt instanceof Date)) {
      notDeleted += 1;
    } else if (document.idempotencyEventId === undefined) {
      alreadyRestored += 1;
    } else if (document.idempotencyEventId instanceof ObjectId && document.eventId instanceof ObjectId
      && document.idempotencyEventId.equals(document.eventId)) {
      toRestore += 1;
    } else {
      keyMismatch += 1;
    }
  }
  const missing = listed.length - documents.length;
  if (notDeleted > 0) blockers.push(`${notDeleted} prédiction(s) listée(s) ne sont plus supprimées : état inattendu.`);
  if (keyMismatch > 0) blockers.push(`${keyMismatch} prédiction(s) listée(s) ont un idempotencyEventId différent de eventId.`);
  if (missing > 0) warnings.push(`${missing} prédiction(s) listée(s) introuvable(s) : ignorée(s).`);

  const [alertsTotal, predictionsTotal] = await Promise.all([
    db.collection('alerts').countDocuments({}),
    db.collection('predictions').countDocuments({}),
  ]);

  return {
    databaseName: db.databaseName,
    alertsIndex,
    indexAction,
    predictions: { listed: listed.length, toRestore, alreadyRestored, missing, notDeleted, keyMismatch },
    totals: { alerts: alertsTotal, predictions: predictionsTotal },
    blockers,
    warnings,
  };
}

/** Simulation par défaut ; en exécution, aucune écriture si un bloqueur existe. */
export async function runM21bRollback(
  db: Db,
  backup: M21bBackupSnapshot,
  options: { execute: boolean; log?: (message: string) => void },
): Promise<M21bRollbackReport> {
  const log = options.log ?? (() => undefined);
  const analysis = await analyzeM21bRollback(db, backup);
  const report: M21bRollbackReport = {
    ...analysis,
    mode: options.execute ? 'execution' : 'simulation',
    applied: { restoredPredictions: 0, alertsIndexDropped: false },
    verification: null,
  };
  if (!options.execute) {
    log('Simulation : aucune écriture.');
    return report;
  }
  if (analysis.blockers.length > 0) {
    log('Bloqueur détecté : aucune écriture.');
    return report;
  }

  const predictions = db.collection('predictions');
  for (const id of backup.predictionIdsToBackfill) {
    const result = await predictions.updateOne(
      {
        _id: id,
        deletedAt: { $exists: true },
        idempotencyEventId: { $exists: true },
        $expr: { $eq: ['$idempotencyEventId', '$eventId'] },
      },
      { $unset: { idempotencyEventId: '' } },
    );
    report.applied.restoredPredictions += result.modifiedCount;
  }
  log(`idempotencyEventId retiré sur ${report.applied.restoredPredictions} prédiction(s).`);

  if (analysis.indexAction === 'drop') {
    // Revérification immédiate : on ne supprime que l'index exactement conforme créé par la migration.
    const stateBeforeDrop = await alertsEventIndexState(db);
    if (stateBeforeDrop === 'present') {
      await db.collection('alerts').dropIndex(ALERTS_EVENT_UNIQUE_INDEX_NAME);
      report.applied.alertsIndexDropped = true;
      log('Index alerts_eventId_unique supprimé.');
    } else {
      log(`Index alerts_eventId_unique non supprimé (état : ${stateBeforeDrop}).`);
    }
  } else {
    log(`Index alerts_eventId_unique non modifié (${analysis.indexAction}).`);
  }

  const after = await analyzeM21bRollback(db, backup);
  const details: string[] = [];
  if (after.predictions.toRestore !== 0) details.push(`${after.predictions.toRestore} prédiction(s) conservent idempotencyEventId.`);
  if (backup.alertsIndexToCreate !== null && after.alertsIndex !== 'absent') {
    details.push('L’index alerts_eventId_unique est toujours présent.');
  }
  if (after.totals.alerts !== analysis.totals.alerts || after.totals.predictions !== analysis.totals.predictions) {
    details.push('Le nombre de documents a changé pendant le retour arrière.');
  }
  report.verification = { ok: details.length === 0, details };
  log(`Vérification : ${report.verification.ok ? 'OK' : 'ÉCHEC'}.`);
  return report;
}
