import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BSON, MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALERTS_EVENT_UNIQUE_INDEX_NAME,
  M21B_BACKUP_FORMAT,
  alertsEventIndexState,
  runM21bMigration,
  type M21bBackupSnapshot,
} from '../src/db/migrations/m21b-idempotency.js';
import { runM21bRollback } from '../src/db/migrations/m21b-rollback.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import { AnalysisReservationsRepository } from '../src/modules/analysis/analysis-reservations.repository.js';
import { PredictionsRepository } from '../src/modules/predictions/predictions.repository.js';
import {
  createIsolatedMongoDatabase,
  createIsolatedMongoDatabaseName,
  type TemporaryMongoDatabase,
} from './helpers/mongodb-test-database.js';

/**
 * Mission 21C : migration, retour arrière et scripts, sur de vraies bases MongoDB isolées
 * ai_soc_m21b_<suite>_t_<uuid> (URI locale obligatoire, suppression après preuve de propriété).
 * Aucune autre base n'est lue ni modifiée.
 */
const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const backendRoot = fileURLToPath(new URL('..', import.meta.url));
const tsxCli = path.join(backendRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const migrateScript = path.join(backendRoot, 'src', 'scripts', 'migrate-m21b-idempotency.ts');
const rollbackScript = path.join(backendRoot, 'src', 'scripts', 'rollback-m21b-idempotency.ts');

type Owned = { client: MongoClient; database: TemporaryMongoDatabase; db: Db };

async function openIsolated(suite: string): Promise<Owned> {
  const client = new MongoClient(mongoUri!, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  try {
    const database = await createIsolatedMongoDatabase(client, mongoUri!, suite);
    return { client, database, db: database.db };
  } catch (error) {
    await client.close();
    throw error;
  }
}

async function closeIsolated(owned: Owned | undefined): Promise<void> {
  if (!owned) return;
  try {
    await owned.database.cleanup();
  } finally {
    await owned.client.close();
  }
}

/** Empreinte des documents et index (hors marqueur de propriété). */
async function fingerprint(db: Db): Promise<string> {
  const hash = createHash('sha256');
  const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((collection) => collection.name)
    .filter((name) => name !== '__ai_soc_test_ownership')
    .sort();
  for (const name of collections) {
    hash.update(name);
    for (const document of await db.collection(name).find({}).sort({ _id: 1 }).toArray()) {
      hash.update(BSON.serialize(document));
    }
    hash.update(JSON.stringify((await db.collection(name).indexes()).map((index) => index.name).sort()));
  }
  return hash.digest('hex');
}

type Seed = { legacyDeleted: ObjectId[]; postM21bDeleted: ObjectId; active: ObjectId };

/** Jeu de données représentatif : 3 suppressions historiques sans clé, 1 suppression M21B, 1 active. */
async function seed(db: Db): Promise<Seed> {
  await new PredictionsRepository(db).ensureIndexes();
  await new AlertsRepository(db).ensureIndexes();
  await new AnalysisReservationsRepository(db).ensureIndexes();
  const base = {
    importId: new ObjectId(),
    model: 'isolation-forest-v1',
    modelVersion: 'v1',
    preprocessingVersion: 'ai-soc-flow-v1',
    result: { anomaly: true, score: 0.7, threshold: 0.15 },
    createdAt: new Date('2026-12-07T10:00:00.000Z'),
    triggeredBy: new ObjectId(),
  };
  const deletedAt = new Date('2026-12-07T11:00:00.000Z');
  const legacyDeleted = [new ObjectId(), new ObjectId(), new ObjectId()];
  const postM21bDeleted = new ObjectId();
  const active = new ObjectId();
  const events = Array.from({ length: 5 }, () => new ObjectId());
  await db.collection('predictions').insertMany([
    ...legacyDeleted.map((_id, index) => ({ ...base, _id, eventId: events[index]!, deletedAt, deletedBy: new ObjectId() })),
    { ...base, _id: postM21bDeleted, eventId: events[3]!, idempotencyEventId: events[3]!, deletedAt, deletedBy: new ObjectId() },
    { ...base, _id: active, eventId: events[4]!, idempotencyEventId: events[4]! },
  ]);
  await db.collection('alerts').insertMany(events.map((eventId, index) => ({
    predictionId: index < 3 ? legacyDeleted[index]! : index === 3 ? postM21bDeleted : active,
    eventId,
    status: 'open',
    createdAt: base.createdAt,
  })));
  return { legacyDeleted, postM21bDeleted, active };
}

async function migrate(db: Db): Promise<M21bBackupSnapshot> {
  const backups: M21bBackupSnapshot[] = [];
  const report = await runM21bMigration(db, { execute: true, backup: async (snapshot) => { backups.push(snapshot); } });
  expect(report.blockers).toEqual([]);
  expect(report.verification?.ok).toBe(true);
  expect(backups).toHaveLength(1);
  return backups[0]!;
}

function runScript(script: string, args: string[]): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCli, script, ...args], { cwd: backendRoot, env: { ...process.env } });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

async function databaseExists(client: MongoClient, name: string): Promise<boolean> {
  const result = await client.db('admin').admin().listDatabases({ nameOnly: true, filter: { name } });
  return result.databases.some((database) => database.name === name);
}

testSuite('M21C — migration et retour arrière (bibliothèque, MongoDB réel)', () => {
  let owned: Owned | undefined;
  let data: Seed;
  let beforeMigration: string;
  let backup: M21bBackupSnapshot;

  beforeAll(async () => {
    owned = await openIsolated('rollback');
    data = await seed(owned.db);
    beforeMigration = await fingerprint(owned.db);
  }, 60_000);

  afterAll(async () => {
    await closeIsolated(owned);
  });

  it('migration normale : clé remise sur les 3 suppressions historiques, index créé, sauvegarde conforme', async () => {
    backup = await migrate(owned!.db);
    expect(backup.format).toBe(M21B_BACKUP_FORMAT);
    expect(backup.alertsIndexToCreate).toBe(ALERTS_EVENT_UNIQUE_INDEX_NAME);
    expect(backup.predictionIdsToBackfill.map((id) => id.toHexString()).sort())
      .toEqual(data.legacyDeleted.map((id) => id.toHexString()).sort());
    expect(await alertsEventIndexState(owned!.db)).toBe('present');
    expect(await owned!.db.collection('predictions').countDocuments({ idempotencyEventId: { $exists: true } })).toBe(5);
  });

  it('migration répétée : aucune modification', async () => {
    const before = await fingerprint(owned!.db);
    const report = await runM21bMigration(owned!.db, { execute: true, backup: async () => undefined });
    expect(report.applied).toEqual({ backfilledPredictions: 0, backfillConflicts: 0, alertsIndexCreated: false });
    expect(report.verification?.ok).toBe(true);
    expect(await fingerprint(owned!.db)).toBe(before);
  });

  it('retour arrière en simulation : aucune écriture, plan exact', async () => {
    const before = await fingerprint(owned!.db);
    const logs: string[] = [];
    const report = await runM21bRollback(owned!.db, backup, { execute: false, log: (line) => logs.push(line) });
    expect(report.mode).toBe('simulation');
    expect(report.indexAction).toBe('drop');
    expect(report.predictions).toEqual({ listed: 3, toRestore: 3, alreadyRestored: 0, missing: 0, notDeleted: 0, keyMismatch: 0 });
    expect(report.applied).toEqual({ restoredPredictions: 0, alertsIndexDropped: false });
    expect(report.blockers).toEqual([]);
    expect(logs).toContain('Simulation : aucune écriture.');
    expect(await fingerprint(owned!.db)).toBe(before);
  });

  it('retour arrière : état strictement identique à celui d’avant la migration', async () => {
    const logs: string[] = [];
    const report = await runM21bRollback(owned!.db, backup, { execute: true, log: (line) => logs.push(line) });
    expect(report.applied).toEqual({ restoredPredictions: 3, alertsIndexDropped: true });
    expect(report.verification).toEqual({ ok: true, details: [] });
    expect(logs.some((line) => line.includes('supprimé'))).toBe(true);
    expect(await alertsEventIndexState(owned!.db)).toBe('absent');
    // La suppression postérieure à M21B et la prédiction active conservent leur clé.
    const kept = await owned!.db.collection('predictions')
      .find({ _id: { $in: [data.postM21bDeleted, data.active] }, idempotencyEventId: { $exists: true } }).toArray();
    expect(kept).toHaveLength(2);
    expect(await fingerprint(owned!.db)).toBe(beforeMigration);
  });

  it('retour arrière répété : idempotent, aucune écriture', async () => {
    const before = await fingerprint(owned!.db);
    const report = await runM21bRollback(owned!.db, backup, { execute: true });
    expect(report.indexAction).toBe('already-absent');
    expect(report.predictions).toMatchObject({ toRestore: 0, alreadyRestored: 3 });
    expect(report.applied).toEqual({ restoredPredictions: 0, alertsIndexDropped: false });
    expect(report.verification?.ok).toBe(true);
    expect(await fingerprint(owned!.db)).toBe(before);
  });

  it('une nouvelle migration après retour arrière redonne le même résultat', async () => {
    const again = await migrate(owned!.db);
    expect(again.predictionIdsToBackfill).toHaveLength(3);
    expect(await alertsEventIndexState(owned!.db)).toBe('present');
  });
});

testSuite('M21C — retour arrière face à un état inattendu (MongoDB réel)', () => {
  let owned: Owned | undefined;
  let data: Seed;

  beforeAll(async () => {
    owned = await openIsolated('rbstate');
    data = await seed(owned.db);
  }, 60_000);

  afterAll(async () => {
    await closeIsolated(owned);
  });

  it('index inattendu sur alerts.eventId : bloqueur, rien n’est supprimé ni modifié', async () => {
    const backup: M21bBackupSnapshot = {
      format: M21B_BACKUP_FORMAT,
      databaseName: owned!.db.databaseName,
      createdAt: new Date().toISOString(),
      predictionIdsToBackfill: data.legacyDeleted,
      alertsIndexToCreate: ALERTS_EVENT_UNIQUE_INDEX_NAME,
    };
    // Index au nom attendu mais NON unique : il n'a pas été créé par la migration.
    await owned!.db.collection('alerts').createIndex({ eventId: 1 }, { name: ALERTS_EVENT_UNIQUE_INDEX_NAME });
    await owned!.db.collection('predictions').updateMany(
      { _id: { $in: data.legacyDeleted } },
      [{ $set: { idempotencyEventId: '$eventId' } }],
    );
    const before = await fingerprint(owned!.db);
    const report = await runM21bRollback(owned!.db, backup, { execute: true });
    expect(report.alertsIndex).toBe('conflicting');
    expect(report.blockers.join(' ')).toContain('index inattendu');
    expect(report.applied).toEqual({ restoredPredictions: 0, alertsIndexDropped: false });
    expect(report.verification).toBeNull();
    expect(await fingerprint(owned!.db)).toBe(before);
    expect((await owned!.db.collection('alerts').indexes()).some((index) => index.name === ALERTS_EVENT_UNIQUE_INDEX_NAME))
      .toBe(true);
    await owned!.db.collection('alerts').dropIndex(ALERTS_EVENT_UNIQUE_INDEX_NAME);
  });

  it('index préexistant à la migration (alertsIndexToCreate = null) : jamais supprimé', async () => {
    await owned!.db.collection('alerts').createIndex(
      { eventId: 1 },
      { name: ALERTS_EVENT_UNIQUE_INDEX_NAME, unique: true, partialFilterExpression: { eventId: { $type: 'objectId' } } },
    );
    const backup: M21bBackupSnapshot = {
      format: M21B_BACKUP_FORMAT,
      databaseName: owned!.db.databaseName,
      createdAt: new Date().toISOString(),
      predictionIdsToBackfill: [],
      alertsIndexToCreate: null,
    };
    const report = await runM21bRollback(owned!.db, backup, { execute: true });
    expect(report.indexAction).toBe('keep-preexisting');
    expect(report.applied.alertsIndexDropped).toBe(false);
    expect(await alertsEventIndexState(owned!.db)).toBe('present');
    await owned!.db.collection('alerts').dropIndex(ALERTS_EVENT_UNIQUE_INDEX_NAME);
  });

  it('prédiction listée réactivée ou clé incohérente : bloqueur, aucune écriture', async () => {
    const predictions = owned!.db.collection('predictions');
    await predictions.updateOne({ _id: data.legacyDeleted[0] }, { $unset: { deletedAt: '' } });
    await predictions.updateOne({ _id: data.legacyDeleted[1] }, { $set: { idempotencyEventId: new ObjectId() } });
    const backup: M21bBackupSnapshot = {
      format: M21B_BACKUP_FORMAT,
      databaseName: owned!.db.databaseName,
      createdAt: new Date().toISOString(),
      predictionIdsToBackfill: [...data.legacyDeleted, new ObjectId()],
      alertsIndexToCreate: null,
    };
    const before = await fingerprint(owned!.db);
    const report = await runM21bRollback(owned!.db, backup, { execute: true });
    expect(report.predictions).toMatchObject({ listed: 4, notDeleted: 1, keyMismatch: 1, toRestore: 1, missing: 1 });
    expect(report.blockers).toHaveLength(2);
    expect(report.applied.restoredPredictions).toBe(0);
    expect(await fingerprint(owned!.db)).toBe(before);
  });

  it('sauvegarde d’une autre base : refusée', async () => {
    const backup: M21bBackupSnapshot = {
      format: M21B_BACKUP_FORMAT,
      databaseName: 'ai_soc_autre_base',
      createdAt: new Date().toISOString(),
      predictionIdsToBackfill: [],
      alertsIndexToCreate: null,
    };
    await expect(runM21bRollback(owned!.db, backup, { execute: true })).rejects.toThrow('autre base');
  });
});

testSuite('M21C — scripts migration et retour arrière (processus réels, MongoDB réel)', () => {
  let owned: Owned | undefined;
  let workDir: string;
  let dbName: string;
  let beforeMigration: string;

  beforeAll(async () => {
    owned = await openIsolated('rbcli');
    dbName = owned.db.databaseName;
    await seed(owned.db);
    beforeMigration = await fingerprint(owned.db);
    workDir = await mkdtemp(path.join(tmpdir(), 'ai-soc-m21c-'));
  }, 60_000);

  afterAll(async () => {
    try {
      if (workDir && path.basename(workDir).startsWith('ai-soc-m21c-')) await rm(workDir, { recursive: true, force: true });
    } finally {
      await closeIsolated(owned);
    }
  });

  const base = () => ['--uri', mongoUri!, '--db', dbName];

  it('refuse une URI distante, un nom invalide, une base inexistante et --allow-dev hors base de développement', async () => {
    const before = await fingerprint(owned!.db);
    const missingName = createIsolatedMongoDatabaseName('rbcli');
    const refusals = await Promise.all([
      runScript(migrateScript, ['--uri', 'mongodb://db.example.org:27017', '--db', dbName]),
      runScript(migrateScript, ['--uri', `${mongoUri!.replace(/\/$/, '')}/${dbName}`, '--db', dbName]),
      runScript(migrateScript, ['--uri', mongoUri!, '--db', 'base invalide']),
      runScript(migrateScript, ['--uri', mongoUri!, '--db', missingName]),
      runScript(migrateScript, [...base(), '--allow-dev', '--confirm-db', dbName]),
      runScript(migrateScript, [...base(), '--confirm-db', 'autre_base']),
      runScript(rollbackScript, ['--uri', 'mongodb://db.example.org:27017', '--db', dbName, '--backup-file', 'x.json']),
    ]);
    for (const refusal of refusals) {
      expect(refusal.code).toBe(1);
      expect(refusal.output).toContain('ERREUR');
    }
    expect(await databaseExists(owned!.client, missingName)).toBe(false);
    expect(await fingerprint(owned!.db)).toBe(before);
  }, 60_000);

  it('migration en simulation : aucune écriture', async () => {
    const result = await runScript(migrateScript, base());
    expect(result.code).toBe(0);
    expect(result.output).toContain('Mode : simulation');
    expect(result.output).toContain('à migrer : 3');
    expect(await fingerprint(owned!.db)).toBe(beforeMigration);
  }, 30_000);

  it('migration, retour arrière et répétitions via les scripts', async () => {
    const backupFile = path.join(workDir, 'backup.json');
    const migration = await runScript(migrateScript, [...base(), '--execute', '--backup-file', backupFile]);
    expect(migration.code).toBe(0);
    expect(migration.output).toContain('Vérification : OK');
    expect(migration.output).toMatch(/\[\d{4}-\d{2}-\d{2}T[^\]]+\] /);
    const afterMigration = await fingerprint(owned!.db);
    expect(afterMigration).not.toBe(beforeMigration);
    expect(JSON.parse(await readFile(backupFile, 'utf8'))).toMatchObject({ format: M21B_BACKUP_FORMAT, databaseName: dbName });

    const repeatedMigration = await runScript(migrateScript, [...base(), '--execute', '--backup-file', path.join(workDir, 'backup2.json')]);
    expect(repeatedMigration.code).toBe(0);
    expect(repeatedMigration.output).toContain('0 prédiction(s) migrée(s)');
    expect(await fingerprint(owned!.db)).toBe(afterMigration);

    const simulation = await runScript(rollbackScript, [...base(), '--backup-file', backupFile]);
    expect(simulation.code).toBe(0);
    expect(simulation.output).toContain('Simulation : aucune écriture.');
    expect(await fingerprint(owned!.db)).toBe(afterMigration);

    const rollback = await runScript(rollbackScript, [...base(), '--backup-file', backupFile, '--execute']);
    expect(rollback.code).toBe(0);
    expect(rollback.output).toContain('3 prédiction(s) restaurée(s)');
    expect(rollback.output).toContain('Vérification : OK');
    expect(await fingerprint(owned!.db)).toBe(beforeMigration);

    const repeatedRollback = await runScript(rollbackScript, [...base(), '--backup-file', backupFile, '--execute']);
    expect(repeatedRollback.code).toBe(0);
    expect(repeatedRollback.output).toContain('0 prédiction(s) restaurée(s)');
    expect(await fingerprint(owned!.db)).toBe(beforeMigration);
  }, 90_000);

  it('refuse un fichier de sauvegarde invalide, absent, d’une autre base ou un dossier, sans écrire', async () => {
    const before = await fingerprint(owned!.db);
    const garbage = path.join(workDir, 'garbage.json');
    await writeFile(garbage, '{ pas du json', 'utf8');
    const otherDatabase = path.join(workDir, 'other.json');
    await writeFile(otherDatabase, BSON.EJSON.stringify({
      format: M21B_BACKUP_FORMAT,
      databaseName: `ai_soc_autre_${randomUUID().replace(/-/g, '')}`,
      createdAt: new Date().toISOString(),
      predictionIdsToBackfill: [],
      alertsIndexToCreate: ALERTS_EVENT_UNIQUE_INDEX_NAME,
    }), 'utf8');
    const results = await Promise.all([
      runScript(rollbackScript, [...base(), '--backup-file', garbage, '--execute']),
      runScript(rollbackScript, [...base(), '--backup-file', otherDatabase, '--execute']),
      runScript(rollbackScript, [...base(), '--backup-file', path.join(workDir, 'absent.json'), '--execute']),
      runScript(rollbackScript, [...base(), '--backup-file', workDir, '--execute']),
      runScript(rollbackScript, [...base(), '--execute']),
      runScript(migrateScript, [...base(), '--execute', '--backup-file', garbage]),
    ]);
    for (const result of results) {
      expect(result.code).toBe(1);
      expect(result.output).toContain('ERREUR');
    }
    expect(await fingerprint(owned!.db)).toBe(before);
  }, 60_000);
});
