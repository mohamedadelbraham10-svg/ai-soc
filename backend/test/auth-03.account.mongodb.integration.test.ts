// Mission AUTH-03 — vrais dépôts et sessions connect-mongo, sur une base MongoDB isolée créée puis
// supprimée par la suite.
import { MongoClient, ObjectId, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository } from '../src/db/users.js';
import { AccountRequestRepository } from '../src/modules/auth/account.repository.js';
import { runAdminPasswordReset } from '../src/modules/auth/admin-password-reset.js';
import { OtpRepository } from '../src/modules/auth/otp.repository.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink } from '../src/shared/security-log.js';
import { CapturingAccountMailer } from './helpers/account-fakes.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';
import { CapturingMailer } from './helpers/otp-fakes.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-03-mongodb-password';
const newPassword = 'auth-03-mongodb-new-password';

testSuite('AUTH-03 — compte sur MongoDB isolée', () => {
  let client: MongoClient;
  let database: TemporaryMongoDatabase | undefined;
  let db: Db;
  let users: UserRepository;
  let otp: OtpRepository;
  let store: AccountRequestRepository;
  let codes: CapturingMailer;
  let mailer: CapturingAccountMailer;
  let app: ReturnType<typeof createApp>;
  let passwordHash: string;
  let restoreSink: () => void = () => undefined;

  beforeAll(async () => {
    restoreSink = setSecurityLogSink(() => undefined);
    client = new MongoClient(mongoUri!);
    await client.connect();
    database = await createIsolatedMongoDatabase(client, mongoUri!, 'auth03_account');
    db = database.db;
    users = new UserRepository(db);
    otp = new OtpRepository(db);
    store = new AccountRequestRepository(db);
    await Promise.all([users.ensureIndexes(), otp.ensureIndexes(), store.ensureIndexes()]);
    passwordHash = await hashPassword(password);
  });

  beforeEach(async () => {
    for (const name of ['users', 'auth_email_changes', 'auth_password_resets', 'auth_otp_limits', 'auth_challenges']) await db.collection(name).deleteMany({});
    for (const role of ['admin', 'analyst', 'viewer'] as const) {
      await users.create({ email: `${role}@auth03.test`, displayName: role, passwordHash, role });
    }
    codes = new CapturingMailer();
    mailer = new CapturingAccountMailer();
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: database!.databaseName, frontendOrigin: origin,
      sessionSecret: 'auth-03-mongodb-session-secret-long-enough', sessionStoreHmacKey: 'auth-03-mongodb-session-hmac-long-enough', isProduction: false,
      authOtp: { hmacKey: 'auth-03-mongodb-otp-hmac-key-long-enough', smtp: { host: '127.0.0.1', port: 9, security: 'none', from: 'noreply@ai-soc.test' } },
    };
    app = createApp({ db, mongoClient: client, users, imports: {} as ImportsRepository, config, otpMailer: codes, accountMailer: mailer });
  });

  afterAll(async () => {
    restoreSink();
    await database?.cleanup();
    await client?.close();
  });

  async function loggedIn(email: string, secret = password) {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email, password: secret }).expect(202);
    await agent.post('/api/v1/auth/login/otp').set(csrf).send({ code: codes.lastCode }).expect(200);
    return agent;
  }

  it('changement d’adresse complet ; les autres champs du compte sont inchangés', async () => {
    const before = (await users.findByEmail('analyst@auth03.test'))!;
    const other = await loggedIn('analyst@auth03.test');
    const agent = await loggedIn('analyst@auth03.test');
    await agent.post('/api/v1/auth/email').set(csrf).send({ currentPassword: password, newEmail: 'nouvelle@auth03.test' }).expect(202);
    const stored = await db.collection('auth_email_changes').findOne({});
    expect(JSON.stringify(stored)).not.toContain(mailer.lastCode);
    await agent.post('/api/v1/auth/email/confirm').set(csrf).send({ code: mailer.lastCode }).expect(204);
    await agent.get('/api/v1/auth/me').expect(200);
    await other.get('/api/v1/auth/me').expect(401);
    expect(await users.findByEmail('analyst@auth03.test')).toBeNull();
    expect(await users.findByEmail('nouvelle@auth03.test')).toMatchObject({
      _id: before._id, passwordHash: before.passwordHash, role: 'analyst', active: true, displayName: 'analyst', createdAt: before.createdAt,
    });
    expect(await db.collection('auth_email_changes').countDocuments()).toBe(0);
  });

  it('deux comptes demandent la même adresse : l’index unique n’en accepte qu’un', async () => {
    const [analyst, viewer] = await Promise.all([users.findByEmail('analyst@auth03.test'), users.findByEmail('viewer@auth03.test')]);
    const results = await Promise.all([users.updateEmail(analyst!, 'commune@auth03.test'), users.updateEmail(viewer!, 'commune@auth03.test')]);
    expect(results.filter((result) => result === 'email_taken')).toHaveLength(1);
    expect(await db.collection('users').countDocuments({ emailNormalized: 'commune@auth03.test' })).toBe(1);
  });

  it('refuse de modifier un compte changé ou désactivé depuis sa lecture', async () => {
    const stale = (await users.findByEmail('analyst@auth03.test'))!;
    await users.updatePassword(stale._id.toHexString(), await hashPassword(newPassword));
    expect(await users.updateEmail(stale, 'nouvelle@auth03.test')).toBe('stale');
    const viewer = (await users.findByEmail('viewer@auth03.test'))!;
    await users.setActive(viewer._id.toHexString(), false);
    expect(await users.updateEmail(viewer, 'nouvelle@auth03.test')).toBe('stale');
  });

  it('20 essais simultanés : 5 comptés au plus', async () => {
    const userId = new ObjectId();
    const now = new Date();
    await store.saveEmailChange({
      _id: userId, requestId: 'r1', newEmail: 'x@auth03.test', credentialTag: 't', codeHash: 'h', attempts: 0, expiresAt: new Date(now.getTime() + 60_000),
    });
    const attempts = await Promise.all(Array.from({ length: 20 }, () => store.registerEmailChangeAttempt(userId, now)));
    expect(attempts.filter(Boolean)).toHaveLength(5);
    expect(await store.findEmailChange(userId, now)).toBeNull();
    expect(await store.takeEmailChange(userId, 'autre', now)).toBe(false);
  });

  it('demandes simultanées d’un même compte : une seule reste active', async () => {
    const userId = new ObjectId();
    const expiresAt = new Date(Date.now() + 60_000);
    await Promise.all(Array.from({ length: 10 }, (_, index) => store.saveEmailChange({
      _id: userId, requestId: `r${index}`, newEmail: 'x@auth03.test', credentialTag: 't', codeHash: 'h', attempts: 0, expiresAt,
    })));
    expect(await db.collection('auth_email_changes').countDocuments()).toBe(1);
  });

  it('mot de passe oublié : jeton haché en base, usage unique même en parallèle', async () => {
    const agent = await loggedIn('analyst@auth03.test');
    await request(app).post('/api/v1/auth/password-reset').set(csrf).send({ email: 'analyst@auth03.test' }).expect(202);
    await vi.waitFor(() => expect(mailer.messages).toHaveLength(1));
    const token = mailer.lastToken;
    expect(JSON.stringify(await db.collection('auth_password_resets').find().toArray())).not.toContain(token);
    const statuses = (await Promise.all([newPassword, `${newPassword}-2`].map((secret) => request(app)
      .post('/api/v1/auth/password-reset/confirm').set(csrf).send({ token, newPassword: secret })))).map((response) => response.status).sort();
    expect(statuses).toEqual([204, 400]);
    await agent.get('/api/v1/auth/me').expect(401);
    expect(await db.collection('auth_password_resets').countDocuments()).toBe(0);
  });

  it('un jeton expiré n’est pas accepté, même avant le nettoyage par l’index TTL', async () => {
    const expiresAt = new Date(Date.now() + 1000);
    await store.savePasswordReset({ _id: 'empreinte', userId: new ObjectId(), credentialTag: 't', expiresAt });
    expect(await store.takePasswordReset('empreinte', expiresAt)).toBeNull();
    expect(await store.takePasswordReset('empreinte', new Date(expiresAt.getTime() - 1))).not.toBeNull();
  });

  it('commande locale : l’administrateur se reconnecte avec le nouveau mot de passe, code compris', async () => {
    const agent = await loggedIn('admin@auth03.test');
    const answers = ['admin@auth03.test', 'oui'];
    const outcome = await runAdminPasswordReset({ users, otp, osUser: 'testeur', host: 'poste-test' }, {
      ask: async () => answers.shift()!, askSecret: async () => newPassword, print: () => undefined,
    });
    expect(outcome).toBe('reset');
    await agent.get('/api/v1/auth/me').expect(401);
    await loggedIn('admin@auth03.test', newPassword);
    expect(await db.collection('auth_recovery_events').findOne({ outcome: 'password_reset' })).toMatchObject({ osUser: 'testeur' });
  });

  it('index TTL créés sur les deux collections', async () => {
    for (const name of ['auth_email_changes', 'auth_password_resets']) {
      expect(await db.collection(name).indexes()).toContainEqual(expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }));
    }
  });
});
