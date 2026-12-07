import { describe, expect, it } from 'vitest';
import { assertMigrationTarget } from '../src/db/migrations/m21b-idempotency.js';
import {
  assertIsolatedDatabaseName,
  assertLocalTestMongoUri,
  createIsolatedMongoDatabaseName,
} from './helpers/mongodb-test-database.js';

describe('garde-fous de la migration M21B', () => {
  it('accepte uniquement une URI locale mono-hôte sans base et un nom de base explicite', () => {
    expect(assertMigrationTarget('mongodb://127.0.0.1:27017', 'ai_soc_m21b_migration_t_0123'))
      .toEqual({ host: '127.0.0.1:27017', databaseName: 'ai_soc_m21b_migration_t_0123', devTarget: false });
    expect(() => assertMigrationTarget('mongodb://localhost:27017/', 'base_test')).not.toThrow();
  });

  it.each([
    ['mongodb://127.0.0.1:27017', 'ai_soc_dev'],
    ['mongodb://127.0.0.1:27017', 'AI_SOC_DEV'],
    ['mongodb://127.0.0.1:27017', 'copie_ai_soc_dev_2'],
    ['mongodb://127.0.0.1:27017/ai_soc_dev', 'base_test'],
    ['mongodb://127.0.0.1:27017/autre_base', 'base_test'],
    ['mongodb://127.0.0.1:27017?authSource=ai_soc_dev', 'base_test'],
    ['mongodb://db.example.org:27017', 'base_test'],
    ['mongodb://127.0.0.1:27017,127.0.0.1:27018', 'base_test'],
    ['mongodb+srv://cluster.example.org', 'base_test'],
    ['pas-une-uri', 'base_test'],
    ['mongodb://127.0.0.1:27017', 'base test'],
    ['mongodb://127.0.0.1:27017', ''],
  ])('refuse la cible ambiguë ou interdite %s / %s', (uri, databaseName) => {
    expect(() => assertMigrationTarget(uri, databaseName)).toThrow();
  });
});

describe('garde-fous des bases de test isolées M21B', () => {
  it('génère des noms ai_soc_m21b_<suite>_t_<uuid> distincts', () => {
    const first = createIsolatedMongoDatabaseName('alerts');
    const second = createIsolatedMongoDatabaseName('alerts');
    expect(first).toMatch(/^ai_soc_m21b_alerts_t_[a-f0-9]{32}$/);
    expect(first).not.toBe(second);
    expect(() => createIsolatedMongoDatabaseName('Alerts!')).toThrow();
    expect(() => createIsolatedMongoDatabaseName('nom_de_suite_beaucoup_trop_long')).toThrow();
  });

  it.each(['ai_soc_dev', 'ai_soc_m21b_ai_soc_dev_t_0123456789abcdef0123456789abcdef', 'ai_soc_test_mission18', 'ai_soc_predictions_t_0123'])(
    'refuse de considérer %s comme base isolée',
    (name) => {
      expect(() => assertIsolatedDatabaseName(name)).toThrow();
    },
  );

  it.each([
    'mongodb://10.0.0.5:27017',
    'mongodb://127.0.0.1:27017/ai_soc_test_mission18',
    'mongodb://127.0.0.1:27017/ai_soc_dev',
    'mongodb://127.0.0.1:27017?authSource=ai_soc_dev',
    'mongodb://127.0.0.1:27017,127.0.0.1:27018',
    'mongodb+srv://cluster.example.org',
  ])('refuse l’URI de test %s', (uri) => {
    expect(() => assertLocalTestMongoUri(uri)).toThrow();
  });

  it('accepte une URI locale sans base', () => {
    expect(() => assertLocalTestMongoUri('mongodb://127.0.0.1:27017')).not.toThrow();
    expect(() => assertLocalTestMongoUri('mongodb://localhost:27017/')).not.toThrow();
  });
});
