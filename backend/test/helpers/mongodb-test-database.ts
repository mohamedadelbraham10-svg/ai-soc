import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';

export type MongoTestSuite = 'alerts' | 'analysis_idempotency' | 'predictions';

interface OwnershipDocument {
  _id: 'owner';
  token: string;
}

export interface TemporaryMongoDatabase {
  databaseName: string;
  db: Db;
  cleanup(): Promise<void>;
}

export function createTemporaryMongoDatabaseName(suite: MongoTestSuite): string {
  return `ai_soc_${suite}_t_${randomUUID().replace(/-/g, '')}`;
}

export async function createTemporaryMongoDatabase(
  client: MongoClient,
  suite: MongoTestSuite,
): Promise<TemporaryMongoDatabase> {
  return createOwnedDatabase(client, createTemporaryMongoDatabaseName(suite), false);
}

/* ---------------------------------------------------------------------------
 * Bases isolées Mission 21B : nom ai_soc_m21b_<suite>_t_<uuid>, URI locale
 * obligatoire, propriété prouvée par un marqueur, suppression confirmée.
 * ------------------------------------------------------------------------- */

const isolatedNamePattern = /^ai_soc_m21b_[a-z0-9_]+_t_[a-f0-9]{32}$/;
const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function createIsolatedMongoDatabaseName(suite: string): string {
  if (!/^[a-z0-9_]+$/.test(suite)) throw new Error('Nom de suite de test invalide.');
  const name = `ai_soc_m21b_${suite}_t_${randomUUID().replace(/-/g, '')}`;
  assertIsolatedDatabaseName(name);
  return name;
}

export function assertIsolatedDatabaseName(name: string): void {
  if (name.length > 63 || name.toLowerCase().includes('ai_soc_dev') || !isolatedNamePattern.test(name)) {
    throw new Error(`Base de test refusée : ${name}`);
  }
}

/** Refuse toute URI non locale, multi-hôte, SRV, désignant une base, ou citant ai_soc_dev. */
export function assertLocalTestMongoUri(uri: string): void {
  if (uri.toLowerCase().includes('ai_soc_dev')) throw new Error('URI de test faisant référence à ai_soc_dev : refusée.');
  if (uri.includes(',')) throw new Error('URI de test multi-hôte : refusée.');
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('URI de test illisible : refusée.');
  }
  if (parsed.protocol !== 'mongodb:') throw new Error('Seules les URI mongodb:// locales sont acceptées pour les tests.');
  if (!localHosts.has(parsed.hostname)) throw new Error('Les tests MongoDB exigent un serveur local.');
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    throw new Error('L’URI de test ne doit désigner aucune base : la base isolée est générée par le test.');
  }
}

export async function createIsolatedMongoDatabase(
  client: MongoClient,
  uri: string,
  suite: string,
): Promise<TemporaryMongoDatabase> {
  assertLocalTestMongoUri(uri);
  return createOwnedDatabase(client, createIsolatedMongoDatabaseName(suite), true);
}

async function createOwnedDatabase(
  client: MongoClient,
  databaseName: string,
  isolated: boolean,
): Promise<TemporaryMongoDatabase> {
  const admin = client.db('admin').admin();
  const existingDatabases = await admin.listDatabases({
    nameOnly: true,
    filter: { name: databaseName },
  });
  if (existingDatabases.databases.some((database) => database.name === databaseName)) {
    throw new Error(`La base temporaire MongoDB ${databaseName} existe déjà et ne sera pas modifiée.`);
  }

  const db = client.db(databaseName);
  const existingCollections = await db.listCollections({}, { nameOnly: true }).toArray();
  if (existingCollections.length > 0) {
    throw new Error(`La base temporaire MongoDB ${databaseName} n'est pas vide et ne sera pas modifiée.`);
  }

  const ownershipToken = randomUUID();
  await db.collection<OwnershipDocument>('__ai_soc_test_ownership').insertOne({
    _id: 'owner',
    token: ownershipToken,
  });

  return {
    databaseName,
    db,
    cleanup: async () => {
      const owner = await db.collection<OwnershipDocument>('__ai_soc_test_ownership').findOne({ _id: 'owner' });
      if (owner?.token !== ownershipToken) {
        throw new Error(`La base temporaire MongoDB ${databaseName} n'appartient plus à cette suite.`);
      }
      if (isolated) assertIsolatedDatabaseName(db.databaseName);
      await db.dropDatabase();
      if (isolated) {
        const remaining = await admin.listDatabases({ nameOnly: true, filter: { name: databaseName } });
        if (remaining.databases.some((database) => database.name === databaseName)) {
          throw new Error(`La base temporaire MongoDB ${databaseName} existe encore après suppression.`);
        }
      }
    },
  };
}
