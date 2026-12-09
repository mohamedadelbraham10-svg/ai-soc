// Mission 24C — Lot 2 (M24A-05) : mots de passe et sessions avec le vrai dépôt des comptes et le
// vrai magasin de sessions MongoDB (connect-mongo). Exécutée seulement avec AI_SOC_MONGODB_TEST_URI,
// sur une base ai_soc_m21b_m24c_lot2_t_<uuid> créée puis supprimée par le harnais audité (URI
// locale, base vide à la création, marqueur de propriété). Aucune autre base n'est touchée.
import request from 'supertest';
import { MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository, type UserDocument } from '../src/db/users.js';
import { hashPassword, verifyPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink } from '../src/shared/security-log.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const frontendOrigin = 'http://localhost:5173';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };
const initialPassword = 'm24c-lot2-mongodb-password';
const changedPassword = 'm24c-lot2-mongodb-changed-password';
const resetPassword = 'm24c-lot2-mongodb-reset-password';

testSuite('Mission 24C — Lot 2 : mots de passe et sessions sur MongoDB isolée', () => {
  let client: MongoClient;
  let db: Db;
  let temporaryDatabase: TemporaryMongoDatabase | undefined;
  let repository: UserRepository;
  let admin: UserDocument;
  let analyst: UserDocument;
  let viewer: UserDocument;
  let restoreSink: () => void = () => undefined;

  function buildApp(sessionAbsoluteMaxAgeMs?: number) {
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: temporaryDatabase!.databaseName, frontendOrigin,
      sessionSecret: 'm24c-lot2-mongodb-session-secret-long-enough',
      sessionStoreHmacKey: 'm24c-lot2-mongodb-session-hmac-key-long-enough', isProduction: false,
    };
    // Magasin de sessions réel : connect-mongo, collection « sessions » de la base temporaire.
    return createApp({
      db, mongoClient: client, users: repository, imports: {} as ImportsRepository, config,
      ...(sessionAbsoluteMaxAgeMs ? { sessionAbsoluteMaxAgeMs } : {}),
    });
  }

  async function loggedIn(app: ReturnType<typeof createApp>, email: string, password: string) {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email, password }).expect(200);
    return agent;
  }

  /** connect-mongo écrit les sessions de façon asynchrone après la réponse : on attend l'état voulu. */
  async function sessionCount(expected: number): Promise<number> {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const count = await db.collection('sessions').countDocuments();
      if (count === expected) return count;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return db.collection('sessions').countDocuments();
  }

  beforeAll(async () => {
    restoreSink = setSecurityLogSink(() => undefined);
    client = new MongoClient(mongoUri!);
    await client.connect();
    temporaryDatabase = await createIsolatedMongoDatabase(client, mongoUri!, 'm24c_lot2');
    db = temporaryDatabase.db;
    repository = new UserRepository(db);
    await repository.ensureIndexes();
    const passwordHash = await hashPassword(initialPassword);
    admin = await repository.create({ email: 'admin@m24c-lot2.test', displayName: 'Admin', passwordHash, role: 'admin' });
    analyst = await repository.create({ email: 'analyst@m24c-lot2.test', displayName: 'Analyste', passwordHash, role: 'analyst' });
    viewer = await repository.create({ email: 'viewer@m24c-lot2.test', displayName: 'Lecteur', passwordHash, role: 'viewer' });
  }, 60_000);

  afterAll(async () => {
    restoreSink();
    if (!client) return;
    try {
      await temporaryDatabase?.cleanup();
    } finally {
      await client.close();
    }
  });

  it('updatePassword : comparaison-échange sur le hachage attendu, compte inconnu ou identifiant invalide refusés', async () => {
    const original = (await repository.findById(viewer._id.toHexString()))!.passwordHash;
    const candidate = await hashPassword('m24c-lot2-candidate-password');

    expect(await repository.updatePassword(viewer._id.toHexString(), candidate, 'hachage-perime')).toBe(false);
    expect((await repository.findById(viewer._id.toHexString()))!.passwordHash).toBe(original);
    expect(await repository.updatePassword('64a100000000000000000099', candidate)).toBe(false);
    expect(await repository.updatePassword('pas-un-identifiant', candidate)).toBe(false);

    expect(await repository.updatePassword(viewer._id.toHexString(), candidate, original)).toBe(true);
    expect(await verifyPassword((await repository.findById(viewer._id.toHexString()))!.passwordHash, 'm24c-lot2-candidate-password')).toBe(true);
    // Remise dans l'état initial pour les autres tests.
    expect(await repository.updatePassword(viewer._id.toHexString(), original)).toBe(true);
  });

  it('changement de mot de passe : les autres sessions (magasin MongoDB) sont refusées puis supprimées', async () => {
    await db.collection('sessions').deleteMany({});
    const app = buildApp();
    const current = await loggedIn(app, 'analyst@m24c-lot2.test', initialPassword);
    const other = await loggedIn(app, 'analyst@m24c-lot2.test', initialPassword);
    expect(await sessionCount(2)).toBe(2);

    await current.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword: changedPassword }).expect(204);
    expect((await current.get('/api/v1/auth/me')).status).toBe(200);
    expect((await other.get('/api/v1/auth/me')).status).toBe(401);
    // La session courante (régénérée) reste ; l'autre est supprimée du magasin à son premier refus.
    expect(await sessionCount(1)).toBe(1);

    const stored = await db.collection('users').findOne({ _id: analyst._id });
    expect(stored?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(stored!.passwordHash as string, changedPassword)).toBe(true);
  });

  it('réinitialisation par un administrateur : toutes les sessions du compte visé sont refusées', async () => {
    const app = buildApp();
    const adminAgent = await loggedIn(app, 'admin@m24c-lot2.test', initialPassword);
    const target1 = await loggedIn(app, 'viewer@m24c-lot2.test', initialPassword);
    const target2 = await loggedIn(app, 'viewer@m24c-lot2.test', initialPassword);

    await adminAgent.put(`/api/v1/admin/users/${viewer._id.toHexString()}/password`).set(csrf).send({ password: resetPassword }).expect(204);
    expect((await target1.get('/api/v1/auth/me')).status).toBe(401);
    expect((await target2.get('/api/v1/auth/me')).status).toBe(401);
    expect((await adminAgent.get('/api/v1/auth/me')).status).toBe(200);
    await loggedIn(app, 'viewer@m24c-lot2.test', resetPassword);
    expect((await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'viewer@m24c-lot2.test', password: initialPassword })).status).toBe(401);
  });

  it('durée absolue : la session MongoDB authentifiée est refusée et supprimée malgré l’activité', async () => {
    await db.collection('sessions').deleteMany({});
    const app = buildApp(1_000);
    const agent = await loggedIn(app, 'admin@m24c-lot2.test', initialPassword);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    await sessionCount(1);
    const authenticatedIds = (await db.collection('sessions').find({}).toArray()).map((document) => document._id);
    expect(authenticatedIds).toHaveLength(1);
    for (let step = 0; step < 6; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await agent.get('/api/v1/auth/me');
    }
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    // La session authentifiée a disparu du magasin. Il peut rester une session anonyme vide (sans
    // userId), créée par la régénération et soumise à l'expiration normale de 30 minutes.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await db.collection('sessions').countDocuments({ _id: { $in: authenticatedIds } })).toBe(0);
    const remaining = await db.collection('sessions').find({}).toArray();
    expect(remaining.length).toBeLessThanOrEqual(1);
    for (const document of remaining) expect(JSON.stringify(document)).not.toContain('userId');
  });

  it('aucun mot de passe en clair ni hachage dans le magasin de sessions', async () => {
    const app = buildApp();
    await loggedIn(app, 'admin@m24c-lot2.test', initialPassword);
    expect(await sessionCount(1)).toBeGreaterThanOrEqual(1);
    const dump = JSON.stringify(await db.collection('sessions').find({}).toArray());
    expect(dump).toContain('credentialTag');
    for (const secret of [initialPassword, changedPassword, resetPassword, '$argon2', admin.passwordHash]) {
      expect(dump).not.toContain(secret);
    }
  });
});
