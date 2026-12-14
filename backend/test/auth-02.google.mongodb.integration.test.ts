// Mission AUTH-02 — liaisons Google sur une base MongoDB isolée créée puis supprimée par la suite.
import { MongoClient, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository, type UserDocument } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink } from '../src/shared/security-log.js';
import { FakeGoogle } from './helpers/fake-google.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-02-mongodb-password';

testSuite('AUTH-02 — comptes Google sur MongoDB isolée', () => {
  const google = new FakeGoogle();
  let client: MongoClient;
  let database: TemporaryMongoDatabase | undefined;
  let db: Db;
  let users: UserRepository;
  let app: ReturnType<typeof createApp>;
  let passwordHash: string;
  let restoreSink: () => void = () => undefined;

  beforeAll(async () => {
    restoreSink = setSecurityLogSink(() => undefined);
    await google.start();
    client = new MongoClient(mongoUri!);
    await client.connect();
    database = await createIsolatedMongoDatabase(client, mongoUri!, 'auth02_google');
    db = database.db;
    users = new UserRepository(db);
    await users.ensureIndexes();
    await users.ensureGoogleIndex();
    passwordHash = await hashPassword(password);
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: database.databaseName, frontendOrigin: origin, isProduction: false,
      sessionSecret: 'auth-02-mongodb-session-secret-long-enough', sessionStoreHmacKey: 'auth-02-mongodb-session-hmac-long-enough', google: google.config(),
    };
    app = createApp({ db, mongoClient: client, users, imports: {} as ImportsRepository, config });
  });
  beforeEach(async () => {
    await db.collection('users').deleteMany({});
    for (const role of ['admin', 'analyst'] as const) await users.create({ email: `${role}@auth02.test`, displayName: role, passwordHash, role });
  });
  afterAll(async () => {
    restoreSink();
    await google.stop();
    await database?.cleanup();
    await client?.close();
  });

  const find = async (role: string): Promise<UserDocument> => (await users.findByEmail(`${role}@auth02.test`))!;
  const link = (subject = 'sujet-1') => ({ subject, linkedAt: new Date() });

  it('liaison puis connexion complètes, avec de vraies sessions', async () => {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@auth02.test', password }).expect(200);
    const linking = await agent.post('/api/v1/auth/google/link').set(csrf).send({ currentPassword: password }).expect(200);
    const linked = await agent.get(google.approve(linking.body.url).slice(origin.length)).expect(303);
    expect(linked.headers.location).toBe(`${origin}/account/google?google=linked`);

    const visitor = request.agent(app);
    const start = await visitor.post('/api/v1/auth/google/start').set(csrf).expect(200);
    const back = await visitor.get(google.approve(start.body.url).slice(origin.length)).expect(303);
    expect(back.headers.location).toBe(`${origin}/`);
    expect((await visitor.get('/api/v1/auth/me').expect(200)).body.user.email).toBe('analyst@auth02.test');
    const stored = JSON.stringify(await db.collection('sessions').find().toArray());
    expect(stored).not.toContain('codeVerifier');
  });

  it('deux comptes lient le même compte Google en même temps : un seul réussit', async () => {
    const results = await Promise.all([users.linkGoogle(await find('admin'), link()), users.linkGoogle(await find('analyst'), link())]);
    expect(results.sort()).toEqual(['linked', 'taken']);
    expect(await db.collection('users').countDocuments({ 'googleLink.subject': 'sujet-1' })).toBe(1);
  });

  it('plusieurs comptes sans liaison coexistent ; une liaison existante n’est pas remplacée', async () => {
    expect(await db.collection('users').countDocuments({ googleLink: { $exists: false } })).toBe(2);
    expect(await users.linkGoogle(await find('admin'), link())).toBe('linked');
    expect(await users.linkGoogle(await find('admin'), link('sujet-2'))).toBe('stale');
    expect((await users.findByGoogleSubject('sujet-1'))?.role).toBe('admin');
    expect(await users.findByGoogleSubject('sujet-2')).toBeNull();
  });

  it('refuse de lier un compte modifié ou désactivé depuis sa lecture', async () => {
    const stale = await find('analyst');
    await users.setActive(stale._id.toHexString(), false);
    expect(await users.linkGoogle(stale, link())).toBe('stale');
  });

  it('tout changement de mot de passe retire la liaison', async () => {
    const user = await find('analyst');
    await users.linkGoogle(user, link());
    expect(await users.updatePassword(user._id.toHexString(), passwordHash)).toBe(true);
    expect(await users.findByGoogleSubject('sujet-1')).toBeNull();
    expect((await find('analyst')).googleLink).toBeUndefined();
  });

  it('retrait : sessions invalidées, sans effet s’il n’y a pas de liaison', async () => {
    const user = await find('analyst');
    expect(await users.unlinkGoogle(user._id.toHexString())).toBeNull();
    await users.linkGoogle(user, link());
    const updated = await users.unlinkGoogle(user._id.toHexString());
    expect(updated).toMatchObject({ sessionEpoch: expect.any(String), role: 'analyst' });
    expect(updated).not.toHaveProperty('googleLink');
  });
});
