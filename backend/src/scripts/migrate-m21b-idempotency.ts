/**
 * Script EXPLICITE de migration M21B. Jamais appelé au démarrage du backend.
 *
 * Usage (simulation par défaut, aucune écriture) :
 *   npx tsx src/scripts/migrate-m21b-idempotency.ts --uri mongodb://127.0.0.1:27017 --db <base_cible>
 *
 * Exécution (écritures) : ajouter --execute --backup-file <chemin_nouveau_fichier.json>
 *
 * Base de développement : refusée par défaut. Elle n'est acceptée qu'avec --allow-dev ET
 * --confirm-db <nom exact>, et uniquement après autorisation écrite (procédure Mission 21D).
 *
 * Protections : URI locale mono-hôte sans nom de base, base cible fournie séparément,
 * base inexistante refusée, sauvegarde préalable obligatoire et jamais écrasée,
 * aucun identifiant affiché dans le journal.
 */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { BSON, MongoClient } from 'mongodb';
import {
  assertMigrationTarget,
  runM21bMigration,
  type M21bReport,
} from '../db/migrations/m21b-idempotency.js';
import { describeFatalError } from '../shared/fatal-error.js';
import { logLine, parseM21bArguments } from './m21b-cli.js';

function printReport(report: M21bReport): void {
  logLine(`Mode : ${report.mode}`);
  logLine(`Alertes : ${report.alerts.total} | eventId manquant/invalide : ${report.alerts.missingOrInvalidEventId}`
    + ` | groupes eventId en doublon : ${report.alerts.duplicateEventIdGroups}`
    + ` | groupes predictionId en doublon : ${report.alerts.duplicatePredictionIdGroups}`);
  logLine(`Prédictions : ${report.predictions.total} | actives : ${report.predictions.active}`
    + ` | supprimées : ${report.predictions.deleted}`
    + ` | supprimées sans idempotencyEventId : ${report.predictions.deletedWithoutIdempotencyKey}`
    + ` | à migrer : ${report.predictions.backfillCandidates}`
    + ` | déjà réservées : ${report.predictions.skippedAlreadyReserved}`
    + ` | idempotencyEventId incohérents : ${report.predictions.idempotencyKeyMismatches}`);
  logLine(`Index alerts_eventId_unique : ${report.indexes.alertsEventUnique}`
    + ` | index predictions.idempotencyEventId : ${report.indexes.predictionsIdempotencyUnique}`);
  for (const warning of report.warnings) logLine(`Avertissement : ${warning}`);
  for (const blocker of report.blockers) logLine(`BLOQUEUR : ${blocker}`);
  if (report.mode === 'execution') {
    logLine(`Appliqué : ${report.applied.backfilledPredictions} prédiction(s) migrée(s),`
      + ` ${report.applied.backfillConflicts} conflit(s), index créé : ${report.applied.alertsIndexCreated ? 'oui' : 'non'}`);
    if (report.verification) {
      logLine(`Vérification : ${report.verification.ok ? 'OK' : 'ÉCHEC'}`);
      for (const detail of report.verification.details) logLine(`  - ${detail}`);
    }
  }
}

async function main(): Promise<number> {
  const args = parseM21bArguments(process.argv.slice(2), { backupFileAlwaysRequired: false });
  const target = assertMigrationTarget(args.uri, args.db, {
    allowDev: args.allowDev,
    ...(args.confirmDatabase !== undefined ? { confirmDatabase: args.confirmDatabase } : {}),
  });
  if (args.backupFile && existsSync(args.backupFile)) {
    throw new Error('Le fichier de sauvegarde existe déjà : il ne sera pas écrasé.');
  }
  logLine(`Cible : serveur ${target.host}, base ${target.databaseName}${target.devTarget ? ' (base de développement, --allow-dev confirmé)' : ''}`);

  const client = new MongoClient(args.uri, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  try {
    const existing = await client.db('admin').admin().listDatabases({ nameOnly: true, filter: { name: args.db } });
    if (!existing.databases.some((database) => database.name === args.db)) {
      throw new Error('La base cible n’existe pas : arrêt (aucune base n’est créée par la migration).');
    }
    const db = client.db(args.db);
    if (db.databaseName !== args.db) throw new Error('Base effective différente de la base demandée : arrêt.');

    const report = await runM21bMigration(db, {
      execute: args.execute,
      backup: async (snapshot) => {
        await writeFile(args.backupFile!, BSON.EJSON.stringify(snapshot, undefined, 2, { relaxed: false }), { flag: 'wx' });
        logLine('Sauvegarde préalable écrite.');
      },
    });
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
  logLine(`ERREUR : ${describeFatalError(error, 'échec de la migration.')}`);
  process.exitCode = 1;
});
