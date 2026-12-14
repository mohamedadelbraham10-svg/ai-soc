/**
 * Script EXPLICITE de retour arrière de la migration M21B. Jamais appelé au démarrage du backend.
 *
 * Usage (simulation par défaut, aucune écriture) :
 *   npx tsx src/scripts/rollback-m21b-idempotency.ts --uri mongodb://127.0.0.1:27017 --db <base_cible> --backup-file <sauvegarde_m21b.json>
 *
 * Exécution (écritures) : ajouter --execute.
 *
 * Base de développement : refusée par défaut ; acceptée uniquement avec --allow-dev ET
 * --confirm-db <nom exact>, après autorisation écrite.
 *
 * Le fichier de sauvegarde doit être celui écrit par la migration sur CETTE base :
 * format, champs, nom de base, identifiants et nom d'index sont validés strictement.
 */
import { lstat, readFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { assertMigrationTarget } from '../db/migrations/m21b-idempotency.js';
import {
  M21B_BACKUP_MAX_BYTES,
  parseM21bBackup,
  runM21bRollback,
  type M21bRollbackReport,
} from '../db/migrations/m21b-rollback.js';
import { describeFatalError } from '../shared/fatal-error.js';
import { logLine, parseM21bArguments } from './m21b-cli.js';

function printReport(report: M21bRollbackReport): void {
  logLine(`Mode : ${report.mode}`);
  logLine(`Index alerts_eventId_unique : ${report.alertsIndex} | action prévue : ${report.indexAction}`);
  logLine(`Prédictions listées : ${report.predictions.listed} | à restaurer : ${report.predictions.toRestore}`
    + ` | déjà restaurées : ${report.predictions.alreadyRestored} | introuvables : ${report.predictions.missing}`
    + ` | non supprimées : ${report.predictions.notDeleted} | clé incohérente : ${report.predictions.keyMismatch}`);
  logLine(`Totaux : ${report.totals.alerts} alerte(s), ${report.totals.predictions} prédiction(s)`);
  for (const warning of report.warnings) logLine(`Avertissement : ${warning}`);
  for (const blocker of report.blockers) logLine(`BLOQUEUR : ${blocker}`);
  if (report.mode === 'execution') {
    logLine(`Appliqué : ${report.applied.restoredPredictions} prédiction(s) restaurée(s),`
      + ` index supprimé : ${report.applied.alertsIndexDropped ? 'oui' : 'non'}`);
    if (report.verification) {
      logLine(`Vérification : ${report.verification.ok ? 'OK' : 'ÉCHEC'}`);
      for (const detail of report.verification.details) logLine(`  - ${detail}`);
    }
  }
}

async function main(): Promise<number> {
  const args = parseM21bArguments(process.argv.slice(2), { backupFileAlwaysRequired: true });
  const target = assertMigrationTarget(args.uri, args.db, {
    allowDev: args.allowDev,
    ...(args.confirmDatabase !== undefined ? { confirmDatabase: args.confirmDatabase } : {}),
  });

  // Lecture et validation complètes de la sauvegarde AVANT toute connexion.
  const stats = await lstat(args.backupFile!).catch(() => {
    throw new Error('Fichier de sauvegarde introuvable : arrêt.');
  });
  if (!stats.isFile()) throw new Error('Le fichier de sauvegarde n’est pas un fichier ordinaire : arrêt.');
  if (stats.size > M21B_BACKUP_MAX_BYTES) throw new Error('Fichier de sauvegarde trop volumineux : arrêt.');
  const backup = parseM21bBackup(await readFile(args.backupFile!, 'utf8'), target.databaseName);
  logLine(`Sauvegarde validée : ${backup.predictionIdsToBackfill.length} prédiction(s) listée(s),`
    + ` index créé par la migration : ${backup.alertsIndexToCreate ? 'oui' : 'non'}.`);
  logLine(`Cible : serveur ${target.host}, base ${target.databaseName}${target.devTarget ? ' (base de développement, --allow-dev confirmé)' : ''}`);

  const client = new MongoClient(args.uri, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  try {
    const existing = await client.db('admin').admin().listDatabases({ nameOnly: true, filter: { name: args.db } });
    if (!existing.databases.some((database) => database.name === args.db)) {
      throw new Error('La base cible n’existe pas : arrêt.');
    }
    const db = client.db(args.db);
    if (db.databaseName !== args.db) throw new Error('Base effective différente de la base demandée : arrêt.');

    const report = await runM21bRollback(db, backup, { execute: args.execute, log: logLine });
    printReport(report);
    if (report.blockers.length > 0) return 2;
    if (report.verification && !report.verification.ok) return 3;
    return 0;
  } finally {
    await client.close();
  }
}

main().then((code) => {
  process.exitCode = code;
}).catch((error: unknown) => {
  logLine(`ERREUR : ${describeFatalError(error, 'échec du retour arrière.')}`);
  process.exitCode = 1;
});
