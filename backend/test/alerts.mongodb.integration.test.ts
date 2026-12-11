import { MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UserDocument } from '../src/db/users.js';
import { AlertsRepository } from '../src/modules/alerts/alerts.repository.js';
import type { TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';
import { createTemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;

function makeUser(role: UserDocument['role'], active = true): UserDocument {
  const suffix = new ObjectId().toHexString();
  return {
    _id: new ObjectId(),
    emailNormalized: `${role}-${suffix}@example.test`,
    displayName: `${role} ${suffix.slice(-4)}`,
    passwordHash: 'not-used-in-alerts-integration-tests',
    role,
    active,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

testSuite('cycle de vie persistant des alertes dans MongoDB', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let alerts: AlertsRepository;
  const predictionId = new ObjectId();
  const eventId = new ObjectId();
  const creator = makeUser('admin');
  const firstAnalyst = makeUser('analyst');
  const secondAnalyst = makeUser('analyst');
  const disabledAnalyst = makeUser('analyst', false);
  const viewer = makeUser('viewer');

  beforeAll(async () => {
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createTemporaryMongoDatabase(client, 'alerts');
    db = temporaryDatabase.db;
    await db.collection<UserDocument>('users').insertMany([
      creator,
      firstAnalyst,
      secondAnalyst,
      disabledAnalyst,
      viewer,
    ]);
    await db.collection('network_events').insertOne({ _id: eventId, immutable: 'event' });
    await db.collection('predictions').insertOne({
      _id: predictionId,
      eventId,
      immutable: 'prediction',
      result: { anomaly: true, score: 0.8, threshold: 0.5 },
    });
    alerts = new AlertsRepository(db);
    await alerts.ensureIndexes();
  }, 60_000);

  afterAll(async () => {
    if (client) {
      try {
        await temporaryDatabase?.cleanup();
      } finally {
        await client.close();
      }
    }
  });

  it('persiste les affectations, transitions, commentaires et historique sans modifier les références sources', async () => {
    expect(await alerts.isAssignableAnalyst(firstAnalyst._id)).toBe(true);
    expect(await alerts.isAssignableAnalyst(disabledAnalyst._id)).toBe(false);
    expect(await alerts.isAssignableAnalyst(viewer._id)).toBe(false);
    expect(await alerts.isAssignableAnalyst(creator._id)).toBe(false);
    const expectedAssignees = [firstAnalyst, secondAnalyst]
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map(({ _id }) => _id.toHexString());
    expect((await alerts.listAssignees()).map(({ id }) => id)).toEqual(expectedAssignees);

    const alert = await alerts.createFromPrediction({
      id: predictionId,
      eventId,
      triggeredBy: creator._id,
      triggeredByName: creator.displayName,
      anomaly: true,
      score: 0.8,
      threshold: 0.5,
      createdAt: new Date(),
    });
    expect(alert).not.toBeNull();
    const alertObjectId = new ObjectId(alert!.id);

    await expect(alerts.assign({
      id: alertObjectId,
      assignedTo: disabledAnalyst._id,
      changedBy: creator._id,
      changedByName: creator.displayName,
      actorRole: 'admin',
    })).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' });
    await alerts.assign({
      id: alertObjectId,
      assignedTo: firstAnalyst._id,
      changedBy: creator._id,
      changedByName: creator.displayName,
      actorRole: 'admin',
    });
    // Mission 24 (V-04) : un analyste ne réaffecte plus une alerte à un collègue ; la
    // réaffectation est faite par l'administrateur (avant : par firstAnalyst).
    await expect(alerts.assign({
      id: alertObjectId,
      assignedTo: secondAnalyst._id,
      changedBy: firstAnalyst._id,
      changedByName: firstAnalyst.displayName,
      actorRole: 'analyst',
    })).rejects.toMatchObject({ code: 'ASSIGNMENT_FORBIDDEN' });
    await alerts.assign({
      id: alertObjectId,
      assignedTo: secondAnalyst._id,
      changedBy: creator._id,
      changedByName: creator.displayName,
      actorRole: 'admin',
    });
    await alerts.updateStatus({
      id: alertObjectId,
      status: 'investigating',
      changedBy: secondAnalyst._id,
      changedByName: secondAnalyst.displayName,
      actorRole: 'analyst',
    });
    await alerts.addComment({
      id: alertObjectId,
      text: 'Analyse complémentaire.',
      authorId: secondAnalyst._id,
      authorName: secondAnalyst.displayName,
      actorRole: 'analyst',
    });
    await alerts.updateStatus({
      id: alertObjectId,
      status: 'resolved',
      changedBy: secondAnalyst._id,
      changedByName: secondAnalyst.displayName,
      actorRole: 'analyst',
    });
    await expect(alerts.addComment({
      id: alertObjectId,
      text: 'Ne doit pas être ajouté après résolution.',
      authorId: secondAnalyst._id,
      authorName: secondAnalyst.displayName,
      actorRole: 'analyst',
    })).rejects.toMatchObject({ code: 'ALERT_RESOLVED' });
    await expect(alerts.updateStatus({
      id: alertObjectId,
      status: 'open',
      changedBy: creator._id,
      changedByName: creator.displayName,
      actorRole: 'admin',
    })).rejects.toMatchObject({ code: 'ALERT_RESOLVED' });
    await alerts.reopen({
      id: alertObjectId,
      changedBy: creator._id,
      changedByName: creator.displayName,
      actorRole: 'admin',
    });

    const persisted = await db.collection('alerts').findOne({ _id: alertObjectId });
    const detail = await alerts.findById(alertObjectId);
    expect(persisted).toMatchObject({
      predictionId,
      eventId,
      status: 'investigating',
      assignedTo: secondAnalyst._id,
      assignedBy: creator._id,
    });
    expect(persisted?.assignedAt).toBeInstanceOf(Date);
    expect(detail?.history.map(({ action }) => action)).toEqual([
      'created',
      'assigned',
      'reassigned',
      'status_changed',
      'comment',
      'status_changed',
      'reopened',
    ]);
    expect(detail?.comments).toHaveLength(1);
    expect(detail?.comments[0]).toMatchObject({
      alertId: alert!.id,
      text: 'Analyse complémentaire.',
      authorId: secondAnalyst._id.toHexString(),
    });
    expect(await db.collection('network_events').findOne({ _id: eventId }))
      .toEqual({ _id: eventId, immutable: 'event' });
    expect(await db.collection('predictions').findOne({ _id: predictionId })).toMatchObject({
      _id: predictionId,
      eventId,
      immutable: 'prediction',
      result: { anomaly: true, score: 0.8, threshold: 0.5 },
    });
  });
});
