import { describe, expect, it, vi } from 'vitest';
import type { Db, MongoClient } from 'mongodb';
import {
  createTemporaryMongoDatabase,
  createTemporaryMongoDatabaseName,
} from './helpers/mongodb-test-database.js';

function makeMongoClient(options: {
  existingDatabase?: boolean;
  existingCollections?: string[];
} = {}) {
  let ownership: { _id: 'owner'; token: string } | null = null;
  const listDatabases = vi.fn(async (filterOptions: { filter: { name: string } }) => ({
    databases: options.existingDatabase ? [{ name: filterOptions.filter.name }] : [],
  }));
  const toArray = vi.fn(async () => (options.existingCollections ?? []).map((name) => ({ name })));
  const insertOne = vi.fn(async (document: { _id: 'owner'; token: string }) => {
    ownership = document;
  });
  const findOne = vi.fn(async () => ownership);
  const dropDatabase = vi.fn(async () => true);
  const adminDatabase = { admin: () => ({ listDatabases }) };
  const testDatabase = {
    listCollections: vi.fn(() => ({ toArray })),
    collection: vi.fn(() => ({ insertOne, findOne })),
    dropDatabase,
  };
  const client = {
    db: vi.fn((name: string) => (name === 'admin' ? adminDatabase : testDatabase)),
  } as unknown as MongoClient;

  return {
    client,
    dropDatabase,
    findOne,
    insertOne,
    listDatabases,
    testDatabase,
    setOwnershipToken(token: string) {
      ownership = { _id: 'owner', token };
    },
  };
}

describe('protection des bases temporaires MongoDB', () => {
  it('génère des noms uniques et distincts entre suites', () => {
    const analysisName = createTemporaryMongoDatabaseName('analysis_idempotency');
    const secondAnalysisName = createTemporaryMongoDatabaseName('analysis_idempotency');
    const predictionsName = createTemporaryMongoDatabaseName('predictions');

    expect(analysisName).toMatch(/^ai_soc_analysis_idempotency_t_[a-f0-9]{32}$/);
    expect(secondAnalysisName).toMatch(/^ai_soc_analysis_idempotency_t_[a-f0-9]{32}$/);
    expect(predictionsName).toMatch(/^ai_soc_predictions_t_[a-f0-9]{32}$/);
    expect(new Set([analysisName, secondAnalysisName, predictionsName]).size).toBe(3);
  });

  it('refuse une base déjà existante sans tenter de la modifier', async () => {
    const mongo = makeMongoClient({ existingDatabase: true });

    await expect(createTemporaryMongoDatabase(mongo.client, 'predictions'))
      .rejects.toThrow('existe déjà');

    expect(mongo.insertOne).not.toHaveBeenCalled();
    expect(mongo.dropDatabase).not.toHaveBeenCalled();
  });

  it('refuse une base non vide et ne crée pas de marqueur de propriété', async () => {
    const mongo = makeMongoClient({ existingCollections: ['network_events'] });

    await expect(createTemporaryMongoDatabase(mongo.client, 'predictions'))
      .rejects.toThrow("n'est pas vide");

    expect(mongo.insertOne).not.toHaveBeenCalled();
    expect(mongo.dropDatabase).not.toHaveBeenCalled();
  });

  it('ne supprime pas une base si son marqueur prouve qu’elle n’appartient plus à la suite', async () => {
    const mongo = makeMongoClient();
    const temporaryDatabase = await createTemporaryMongoDatabase(mongo.client, 'predictions');
    mongo.setOwnershipToken('different-owner');

    await expect(temporaryDatabase.cleanup()).rejects.toThrow("n'appartient plus");

    expect(mongo.dropDatabase).not.toHaveBeenCalled();
  });

  it('supprime uniquement une base dont le marqueur de propriété est intact', async () => {
    const mongo = makeMongoClient();
    const temporaryDatabase = await createTemporaryMongoDatabase(mongo.client, 'predictions');

    await temporaryDatabase.cleanup();

    expect(mongo.dropDatabase).toHaveBeenCalledOnce();
    expect(mongo.client.db).toHaveBeenCalledWith(temporaryDatabase.databaseName);
  });
});
