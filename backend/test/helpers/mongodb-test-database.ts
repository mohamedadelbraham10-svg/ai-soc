import { randomUUID } from 'node:crypto';
import type { Db, MongoClient } from 'mongodb';

export type MongoTestSuite = 'analysis_idempotency' | 'predictions';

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
  const databaseName = createTemporaryMongoDatabaseName(suite);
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
      await db.dropDatabase();
    },
  };
}
