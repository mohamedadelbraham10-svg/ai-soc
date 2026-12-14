// Mission AUTH-01 — dépôt OTP sur une base MongoDB isolée (créée puis supprimée par la suite).
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ObjectId } from 'mongodb';
import { OtpRepository } from '../src/modules/auth/otp.repository.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';
import { at, makeChallenge, otpStoreContract } from './helpers/otp-store-contract.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;

testSuite('AUTH-01 — dépôt OTP sur MongoDB isolée', () => {
  let client: MongoClient;
  let database: TemporaryMongoDatabase | undefined;
  let repository: OtpRepository;

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    database = await createIsolatedMongoDatabase(client, mongoUri!, 'auth01_otp');
    repository = new OtpRepository(database.db);
    await repository.ensureIndexes();
  }, 60_000);

  afterAll(async () => {
    try {
      await database?.cleanup();
    } finally {
      await client?.close();
    }
  });

  otpStoreContract(() => repository);

  it('crée les index de nettoyage automatique, de façon répétable', async () => {
    await repository.ensureIndexes();
    const challenges = await database!.db.collection('auth_challenges').indexes();
    const limits = await database!.db.collection('auth_otp_limits').indexes();
    expect(challenges).toContainEqual(expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }));
    expect(limits).toContainEqual(expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }));
    expect(challenges).toHaveLength(3);
  });

  it('récupération : vise le défi le plus récent du bon compte, avec un nouveau quota d’essais', async () => {
    const userId = new ObjectId();
    const older = makeChallenge({ userId });
    const newer = makeChallenge({ userId, createdAt: at(10), attempts: 4 });
    await repository.createChallenge(older);
    await repository.createChallenge(newer);
    await repository.createChallenge(makeChallenge({ createdAt: at(20) }));
    expect(await repository.countActiveForUser(userId, at(30))).toBe(2);
    expect((await repository.findLatestForUser(userId, 'tag', at(30)))?._id).toBe(newer._id);
    expect(await repository.findLatestForUser(userId, 'autre-mot-de-passe', at(30))).toBeNull();
    expect(await repository.installRecoveryCode(newer._id, 'ff', at(30))).toBe(true);
    expect(await repository.findActive(newer._id, at(30))).toMatchObject({ codeHash: 'ff', codeSource: 'recovery', attempts: 0 });
    expect(await repository.consume(newer._id, 'aa', at(31))).toBe(false);
    expect(await repository.consume(newer._id, 'ff', at(31))).toBe(true);
    expect(await repository.installRecoveryCode(newer._id, 'ee', at(32))).toBe(false);
  });
});
