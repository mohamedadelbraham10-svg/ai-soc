import { BSON, ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import {
  M21B_BACKUP_FORMAT,
  assertMigrationTarget,
  type M21bBackupSnapshot,
} from '../src/db/migrations/m21b-idempotency.js';
import { M21B_BACKUP_MAX_BYTES, parseM21bBackup } from '../src/db/migrations/m21b-rollback.js';
import { parseM21bArguments } from '../src/scripts/m21b-cli.js';

/**
 * Mission 21C : tests purs (aucune connexion MongoDB) des garde-fous de l'option --allow-dev,
 * de la validation du fichier de sauvegarde et de l'analyse des arguments.
 */
const localUri = 'mongodb://127.0.0.1:27017';
const target = 'ai_soc_m21c_cible';

function validBackup(overrides: Partial<Record<keyof M21bBackupSnapshot, unknown>> = {}): Record<string, unknown> {
  return {
    format: M21B_BACKUP_FORMAT,
    databaseName: target,
    createdAt: '2026-12-07T10:00:00.000Z',
    predictionIdsToBackfill: [new ObjectId(), new ObjectId()],
    alertsIndexToCreate: 'alerts_eventId_unique',
    ...overrides,
  };
}

function serialize(value: unknown): string {
  return BSON.EJSON.stringify(value, undefined, 2, { relaxed: false });
}

describe('M21C — option --allow-dev (garde pur, aucune connexion)', () => {
  it('refuse la base de développement sans --allow-dev, même avec confirmation', () => {
    expect(() => assertMigrationTarget(localUri, 'ai_soc_dev')).toThrow();
    expect(() => assertMigrationTarget(localUri, 'ai_soc_dev', { confirmDatabase: 'ai_soc_dev' })).toThrow();
  });

  it.each([
    [undefined, 'sans confirmation'],
    ['AI_SOC_DEV', 'confirmation de casse différente'],
    ['ai_soc_dev ', 'confirmation avec espace'],
    ['ai_soc_de', 'confirmation tronquée'],
    ['ai_soc_test_mission18', 'autre base en confirmation'],
  ])('refuse --allow-dev avec une confirmation invalide (%s : %s)', (confirmDatabase: string | undefined, _label: string) => {
    expect(() => assertMigrationTarget(localUri, 'ai_soc_dev', {
      allowDev: true,
      ...(confirmDatabase !== undefined ? { confirmDatabase } : {}),
    })).toThrow();
  });

  it.each(['AI_SOC_DEV', 'ai_soc_dev_copie', 'copie_ai_soc_dev', 'ai_soc_test_mission18', target])(
    'limite --allow-dev au nom exact de la base de développement (refus pour %s)',
    (databaseName) => {
      expect(() => assertMigrationTarget(localUri, databaseName, { allowDev: true, confirmDatabase: databaseName }))
        .toThrow();
    },
  );

  it('accepte la base de développement uniquement avec --allow-dev et le nom exact confirmé (validation pure)', () => {
    expect(assertMigrationTarget(localUri, 'ai_soc_dev', { allowDev: true, confirmDatabase: 'ai_soc_dev' }))
      .toEqual({ host: '127.0.0.1:27017', databaseName: 'ai_soc_dev', devTarget: true });
  });

  it.each([
    'mongodb://db.example.org:27017',
    'mongodb://127.0.0.1:27017/ai_soc_dev',
    'mongodb://127.0.0.1:27017?authSource=ai_soc_dev',
    'mongodb://127.0.0.1:27017,127.0.0.1:27018',
    'mongodb+srv://cluster.example.org',
  ])('--allow-dev ne lève aucune protection d’URI (%s refusée)', (uri) => {
    expect(() => assertMigrationTarget(uri, 'ai_soc_dev', { allowDev: true, confirmDatabase: 'ai_soc_dev' })).toThrow();
  });

  it('refuse une confirmation qui ne correspond pas à une base ordinaire', () => {
    expect(() => assertMigrationTarget(localUri, target, { confirmDatabase: 'autre_base' })).toThrow();
    expect(assertMigrationTarget(localUri, target, { confirmDatabase: target }).devTarget).toBe(false);
  });
});

describe('M21C — validation du fichier de sauvegarde', () => {
  it('accepte une sauvegarde conforme et restitue des ObjectId', () => {
    const ids = [new ObjectId(), new ObjectId()];
    const parsed = parseM21bBackup(serialize(validBackup({ predictionIdsToBackfill: ids })), target);
    expect(parsed.predictionIdsToBackfill.map((id) => id.toHexString())).toEqual(ids.map((id) => id.toHexString()));
    expect(parsed.predictionIdsToBackfill[0]).toBeInstanceOf(ObjectId);
    expect(parsed.alertsIndexToCreate).toBe('alerts_eventId_unique');
    expect(parseM21bBackup(serialize(validBackup({ alertsIndexToCreate: null, predictionIdsToBackfill: [] })), target))
      .toMatchObject({ alertsIndexToCreate: null, predictionIdsToBackfill: [] });
  });

  it.each([
    ['fichier vide', ''],
    ['JSON invalide', '{ "format": '],
    ['tableau', '[]'],
    ['null', 'null'],
    ['champ manquant', serialize({ ...validBackup(), createdAt: undefined })],
    ['champ en trop', serialize({ ...validBackup(), extra: 1 })],
    ['format inconnu', serialize(validBackup({ format: 'autre-format' }))],
    ['autre base', serialize(validBackup({ databaseName: 'ai_soc_dev' }))],
    ['date invalide', serialize(validBackup({ createdAt: 'hier' }))],
    ['date non ISO', serialize(validBackup({ createdAt: '2026-12-07' }))],
    ['index inattendu', serialize(validBackup({ alertsIndexToCreate: 'predictionId_1' }))],
    ['identifiant texte', serialize(validBackup({ predictionIdsToBackfill: ['0123456789abcdef01234567'] }))],
    ['identifiant en double', (() => {
      const id = new ObjectId();
      return serialize(validBackup({ predictionIdsToBackfill: [id, new ObjectId(id.toHexString())] }));
    })()],
    ['liste absente', serialize(validBackup({ predictionIdsToBackfill: { $oid: new ObjectId().toHexString() } }))],
  ])('refuse un fichier invalide (%s)', (_label, text) => {
    expect(() => parseM21bBackup(text, target)).toThrow();
  });

  it('refuse un fichier trop volumineux', () => {
    expect(() => parseM21bBackup(' '.repeat(M21B_BACKUP_MAX_BYTES + 1), target)).toThrow('volumineux');
  });
});

describe('M21C — arguments des scripts', () => {
  it('lit les options sans ambiguïté', () => {
    expect(parseM21bArguments(['--uri', localUri, '--db', target], { backupFileAlwaysRequired: false }))
      .toEqual({ uri: localUri, db: target, execute: false, allowDev: false });
    expect(parseM21bArguments(
      ['--uri', localUri, '--db', target, '--backup-file', 'f.json', '--execute'],
      { backupFileAlwaysRequired: true },
    )).toMatchObject({ execute: true, backupFile: 'f.json' });
  });

  it.each([
    [['--uri', localUri]],
    [['--uri', localUri, '--db', target, '--execute']],
    [['--uri', localUri, '--db', target, '--inconnu']],
    [['--uri', localUri, '--db', target, '--db', 'autre']],
    [['--uri', localUri, '--db', target, '--allow-dev', '--allow-dev']],
    [['--uri', localUri, '--db', '--execute']],
  ])('refuse des arguments invalides %j', (argv) => {
    expect(() => parseM21bArguments(argv, { backupFileAlwaysRequired: false })).toThrow();
  });

  it('exige le fichier de sauvegarde pour le retour arrière, même en simulation', () => {
    expect(() => parseM21bArguments(['--uri', localUri, '--db', target], { backupFileAlwaysRequired: true })).toThrow();
  });
});
