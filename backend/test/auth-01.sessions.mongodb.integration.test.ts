// Mission AUTH-01 — parcours complet avec les vrais dépôts (comptes, OTP, sessions connect-mongo)
// et la récupération locale, sur une base MongoDB isolée créée puis supprimée par la suite.
import { MongoClient, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository, type UserRole } from '../src/db/users.js';
import { getDummyPasswordHash } from '../src/modules/auth/auth.routes.js';
import { runRecovery } from '../src/modules/auth/otp.recovery.js';
import { OtpRepository } from '../src/modules/auth/otp.repository.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';
import { CapturingMailer, wrongCode } from './helpers/otp-fakes.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-01-mongodb-password';
const hmacKey = 'auth-01-mongodb-otp-hmac-key-long-enough';
const loginPath = '/api/v1/auth/login';
const otpPath = '/api/v1/auth/login/otp';

testSuite('AUTH-01 — parcours complet et récupération sur MongoDB isolée', () => {
  let client: MongoClient;
  let database: TemporaryMongoDatabase | undefined;
  let db: Db;
  let users: UserRepository;
  let otp: OtpRepository;
  let mailer: CapturingMailer;
  let logs: SecurityLogEntry[] = [];
  let restoreSink: () => void = () => undefined;

  function configFor(databaseName: string, otpEnabled: boolean): AppConfig {
    return {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: databaseName, frontendOrigin: origin,
      sessionSecret: 'auth-01-mongodb-session-secret-long-enough', sessionStoreHmacKey: 'auth-01-mongodb-session-hmac-long-enough', isProduction: false,
      ...(otpEnabled ? { authOtp: { hmacKey, smtp: { host: '127.0.0.1', port: 9, security: 'none' as const, from: 'noreply@ai-soc.test' } } } : {}),
    };
  }

  const buildApp = (otpEnabled = true) => createApp({
    db, mongoClient: client, users, imports: {} as ImportsRepository, config: configFor(database!.databaseName, otpEnabled), otpMailer: mailer,
  });
  const credentials = (role: UserRole) => ({ email: `${role}@auth01.test`, password });
  const cookiePair = (response: request.Response) => response.headers['set-cookie']![0]!.split(';')[0]!;

  /** Exécute la récupération avec des réponses simulées ; renvoie le résultat et l'affichage. */
  async function recover(answers: { email: string; password?: string; confirm?: string }) {
    const lines: string[] = [];
    const replies = [answers.email, answers.confirm ?? 'oui'];
    const outcome = await runRecovery(
      { users, otp, hmacKey, dummyPasswordHash: getDummyPasswordHash, osUser: 'testeur', host: 'poste-test' },
      { ask: async () => replies.shift() ?? '', askSecret: async () => answers.password ?? password, print: (line) => { lines.push(line); } },
    );
    const output = lines.join('\n');
    return { outcome, output, code: /: (\d{6})$/m.exec(output)?.[1] };
  }

  beforeAll(async () => {
    restoreSink = setSecurityLogSink((entry) => { logs.push(entry); });
    client = new MongoClient(mongoUri!);
    await client.connect();
    database = await createIsolatedMongoDatabase(client, mongoUri!, 'auth01_flow');
    db = database.db;
    users = new UserRepository(db);
    otp = new OtpRepository(db);
    await users.ensureIndexes();
    const passwordHash = await hashPassword(password);
    for (const role of ['admin', 'analyst', 'viewer'] as const) {
      await users.create({ email: `${role}@auth01.test`, displayName: role, passwordHash, role });
    }
  }, 60_000);

  beforeEach(async () => {
    mailer = new CapturingMailer();
    logs = [];
    for (const name of ['auth_challenges', 'auth_otp_limits', 'auth_recovery_events', 'sessions']) await db.collection(name).deleteMany({});
  });

  afterAll(async () => {
    restoreSink();
    try {
      await database?.cleanup();
    } finally {
      await client?.close();
    }
  });

  it('désactivée : aucune collection OTP n’est créée', async () => {
    const separate = await createIsolatedMongoDatabase(client, mongoUri!, 'auth01_off');
    try {
      const store = new UserRepository(separate.db);
      await store.create({ email: 'admin@auth01.test', displayName: 'admin', passwordHash: await hashPassword(password), role: 'admin' });
      const app = createApp({ db: separate.db, mongoClient: client, users: store, imports: {} as ImportsRepository, config: configFor(separate.databaseName, false) });
      await request(app).post(loginPath).set(csrf).send(credentials('admin')).expect(200);
      const names = (await separate.db.listCollections({}, { nameOnly: true }).toArray()).map((collection) => collection.name);
      expect(names.filter((name) => name.startsWith('auth_'))).toEqual([]);
    } finally {
      await separate.cleanup();
    }
  });

  it.each(['admin', 'analyst', 'viewer'] as const)('%s : parcours complet ; aucun code en clair en base', async (role) => {
    const agent = request.agent(buildApp());
    await agent.post(loginPath).set(csrf).send(credentials(role)).expect(202);
    const challenge = (await db.collection('auth_challenges').findOne({}))!;
    expect(Object.keys(challenge)).not.toContain('code');
    expect(Object.values(challenge)).not.toContain(mailer.lastCode);
    await agent.get('/api/v1/auth/me').expect(401);
    await agent.post(otpPath).set(csrf).send({ code: mailer.lastCode }).expect(200);
    await agent.get('/api/v1/auth/me').expect(200);
    expect(await db.collection('auth_challenges').countDocuments()).toBe(0);
    // La réussite ne compte pas comme un échec.
    expect((await db.collection('auth_otp_limits').findOne({}))!.failures).toEqual([]);
  });

  it('attaque simultanée : pas plus de 5 essais par connexion, et jamais 2 sessions pour un code', async () => {
    const app = buildApp();
    const cookie = cookiePair(await request(app).post(loginPath).set(csrf).send(credentials('admin')).expect(202));
    const results = await Promise.all(Array.from({ length: 15 }, (_, index) => request(app).post(otpPath).set(csrf).set('Cookie', cookie)
      .send({ code: wrongCode(mailer.lastCode, index + 1) })));
    expect(new Set(results.map((result) => result.status))).toEqual(new Set([401]));
    expect((await db.collection('auth_otp_limits').findOne({}))!.failures).toHaveLength(5);
    await request(app).post(otpPath).set(csrf).set('Cookie', cookie).send({ code: mailer.lastCode }).expect(401);

    const secondCookie = cookiePair(await request(app).post(loginPath).set(csrf).send(credentials('viewer')).expect(202));
    const doubles = await Promise.all([1, 2, 3, 4].map(() => request(app).post(otpPath).set(csrf).set('Cookie', secondCookie).send({ code: mailer.lastCode })));
    expect(doubles.map((result) => result.status).sort()).toEqual([200, 401, 401, 401]);
  });

  it('activation : les sessions existantes sont invalidées, sans migration', async () => {
    const cookie = cookiePair(await request(buildApp(false)).post(loginPath).set(csrf).send(credentials('admin')).expect(200));
    await request(buildApp(false)).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
    await request(buildApp()).get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
    // Revenir en arrière ne ressuscite pas la session.
    await request(buildApp(false)).get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
  });

  it('récupération : SMTP en panne, l’administrateur termine sa connexion avec le code du terminal', async () => {
    mailer.failure = Object.assign(new Error('panne'), { code: 'ECONNREFUSED' });
    const agent = request.agent(buildApp());
    const login = await agent.post(loginPath).set(csrf).send(credentials('admin')).expect(202);
    expect(login.body.delivery).toBe('failed');

    const { outcome, code } = await recover({ email: 'ADMIN@auth01.test' });
    expect(outcome).toBe('issued');
    // Le code seul, dans un autre navigateur, ne donne rien.
    await request(buildApp()).post(otpPath).set(csrf).send({ code }).expect(401);
    const verified = await agent.post(otpPath).set(csrf).send({ code }).expect(200);
    expect(verified.body.user.role).toBe('admin');
    expect(logs.find((entry) => entry.event === 'auth.login.success')).toMatchObject({ scope: 'recovery_code' });

    const events = await db.collection('auth_recovery_events').find().toArray();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: 'issued', osUser: 'testeur', host: 'poste-test' });
    expect([...events, ...logs].flatMap((entry) => Object.values(entry).map(String))).not.toContain(code);
    // Usage unique.
    await agent.post(otpPath).set(csrf).send({ code }).expect(401);
  });

  it('récupération : débloque un compte administrateur bloqué par un tiers', async () => {
    const app = buildApp();
    const admin = (await users.findByEmail('admin@auth01.test'))!;
    for (let index = 0; index < 10; index += 1) await otp.reserveFailure(admin._id, new Date());
    await request(app).post(loginPath).set(csrf).send(credentials('admin')).expect(429);
    expect((await recover({ email: 'admin@auth01.test' })).outcome).toBe('refused_no_pending_login');
    const agent = request.agent(app);
    await agent.post(loginPath).set(csrf).send(credentials('admin')).expect(202);
    const { code } = await recover({ email: 'admin@auth01.test' });
    await agent.post(otpPath).set(csrf).send({ code }).expect(200);
  });

  it('récupération refusée : mauvais mot de passe, non-administrateur, compte inconnu ou désactivé', async () => {
    const app = buildApp();
    for (const role of ['admin', 'analyst'] as const) await request(app).post(loginPath).set(csrf).send(credentials(role)).expect(202);
    const admin = (await users.findByEmail('admin@auth01.test'))!;
    const attempts = [
      await recover({ email: 'admin@auth01.test', password: 'mauvais-mot-de-passe' }),
      await recover({ email: 'analyst@auth01.test' }),
      await recover({ email: 'inconnu@auth01.test' }),
    ];
    await db.collection('users').updateOne({ _id: admin._id }, { $set: { active: false } });
    attempts.push(await recover({ email: 'admin@auth01.test' }));
    await db.collection('users').updateOne({ _id: admin._id }, { $set: { active: true } });
    for (const attempt of attempts) {
      expect(attempt.outcome).toBe('refused_credentials');
      expect(attempt.output).toBe(attempts[0]!.output);
      expect(attempt.code).toBeUndefined();
    }
    const reasons = (await db.collection('auth_recovery_events').find().sort({ _id: 1 }).toArray()).map((event) => event.reason as string);
    expect(reasons).toEqual(['invalid_password', 'not_admin', 'unknown_account', 'inactive_account']);
    expect(await db.collection('auth_challenges').countDocuments({ codeSource: 'recovery' })).toBe(0);
  });

  it('récupération non confirmée : aucun code', async () => {
    await request(buildApp()).post(loginPath).set(csrf).send(credentials('admin')).expect(202);
    const result = await recover({ email: 'admin@auth01.test', confirm: 'non' });
    expect(result.outcome).toBe('refused_not_confirmed');
    expect(result.code).toBeUndefined();
    expect(await db.collection('auth_challenges').countDocuments({ codeSource: 'recovery' })).toBe(0);
  });
});
