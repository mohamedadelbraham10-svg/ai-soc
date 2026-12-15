// Mission AUTH-06 — compte créé avec Google : premier mot de passe, retrait de Google bloqué sans lui.
// Application complète, faux serveur Google local et base MongoDB isolée, supprimée à la fin.
import { MongoClient, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { UserRepository } from '../src/db/users.js';
import { FIRST_PASSWORD_WINDOW_MS } from '../src/modules/auth/auth.routes.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { FakeGoogle } from './helpers/fake-google.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const adminPassword = 'auth-06-admin-password';
const chosen = 'premier-mot-de-passe-06';
const email = 'nouvelle@gmail.test';

testSuite('AUTH-06 — compte créé avec Google, sans mot de passe', () => {
  const google = new FakeGoogle();
  let client: MongoClient;
  let database: TemporaryMongoDatabase | undefined;
  let db: Db;
  let users: UserRepository;
  let app: ReturnType<typeof createApp>;
  let logs: SecurityLogEntry[] = [];
  let restoreSink: () => void = () => undefined;

  beforeAll(async () => {
    restoreSink = setSecurityLogSink((entry) => logs.push(entry));
    await google.start();
    client = new MongoClient(mongoUri!);
    await client.connect();
    database = await createIsolatedMongoDatabase(client, mongoUri!, 'auth06_nopw');
    db = database.db;
    users = new UserRepository(db);
    await users.ensureIndexes();
    await users.ensureGoogleIndex();
    const config: AppConfig = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: database.databaseName, frontendOrigin: origin, isProduction: false,
      sessionSecret: 'auth-06-mongodb-session-secret-long-enough', sessionStoreHmacKey: 'auth-06-mongodb-session-hmac-long-enough', google: google.config(),
    };
    app = createApp({ db, mongoClient: client, users, imports: {} as ImportsRepository, config });
  });
  beforeEach(async () => {
    await db.collection('users').deleteMany({});
    await db.collection('sessions').deleteMany({});
    await users.create({ email: 'admin@auth06.test', displayName: 'admin', passwordHash: await hashPassword(adminPassword), role: 'admin' });
    Object.assign(google, { subject: 'sujet-06', email, claims: {} });
    logs = [];
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    restoreSink();
    await google.stop();
    await database?.cleanup();
    await client?.close();
  });

  type Agent = ReturnType<typeof request.agent>;
  const stored = () => users.findByEmail(email);
  async function viaGoogle(agent: Agent = request.agent(app)) {
    const start = await agent.post('/api/v1/auth/google/start').set(csrf).expect(200);
    return { agent, location: (await agent.get(google.approve(start.body.url).slice(origin.length)).expect(303)).headers.location as string };
  }
  /** Inscription Google acceptée par l'administrateur, puis session ouverte avec Google. */
  async function acceptedAndLoggedIn(): Promise<Agent> {
    await viaGoogle();
    const admin = request.agent(app);
    await admin.post('/api/v1/auth/login').set(csrf).send({ email: 'admin@auth06.test', password: adminPassword }).expect(200);
    await admin.patch(`/api/v1/admin/users/${(await stored())!._id.toHexString()}`).set(csrf).send({ active: true }).expect(200);
    const { agent, location } = await viaGoogle();
    expect(location).toBe(`${origin}/`);
    return agent;
  }
  const passwordLogin = (secret: string) => request.agent(app).post('/api/v1/auth/login').set(csrf).send({ email, password: secret });

  it('signalé comme sans mot de passe ; le retrait de Google est refusé', async () => {
    const agent = await acceptedAndLoggedIn();
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user).toMatchObject({ passwordless: true });
    expect((await agent.delete('/api/v1/auth/google/link').set(csrf).expect(409)).body.error.code).toBe('PASSWORD_REQUIRED');
    expect((await stored())!.googleLink?.subject).toBe('sujet-06');
  });

  it('premier mot de passe : connexion possible des deux façons, liaison conservée, retrait ensuite permis', async () => {
    const agent = await acceptedAndLoggedIn();
    await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen }).expect(204);
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user).not.toHaveProperty('passwordless');
    expect(await stored()).toMatchObject({ googleLink: { subject: 'sujet-06' } });
    expect(await stored()).not.toHaveProperty('passwordless');
    expect(logs.filter((entry) => entry.event === 'auth.password.first_set')).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(chosen);

    await passwordLogin(chosen).expect(200);
    expect((await viaGoogle()).location).toBe(`${origin}/`);
    await agent.delete('/api/v1/auth/google/link').set(csrf).expect(204);
    await passwordLogin(chosen).expect(200);
  });

  it('une seule fois : ensuite le mot de passe actuel est exigé', async () => {
    const agent = await acceptedAndLoggedIn();
    await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen }).expect(204);
    expect((await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: 'un-autre-mot-de-passe' }).expect(409)).body.error.code)
      .toBe('PASSWORD_ALREADY_SET');
    await passwordLogin(chosen).expect(200);
  });

  it('les autres sessions sont fermées, la session courante reste ouverte', async () => {
    const agent = await acceptedAndLoggedIn();
    const { agent: other } = await viaGoogle();
    await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen }).expect(204);
    await agent.get('/api/v1/auth/me').expect(200);
    await other.get('/api/v1/auth/me').expect(401);
  });

  it(`connexion de plus de ${FIRST_PASSWORD_WINDOW_MS / 60_000} minutes : reconnexion exigée`, async () => {
    const agent = await acceptedAndLoggedIn();
    const later = Date.now() + FIRST_PASSWORD_WINDOW_MS + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect((await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen }).expect(403)).body.error.code)
      .toBe('RECENT_LOGIN_REQUIRED');
    vi.restoreAllMocks();
    expect(await stored()).toMatchObject({ passwordless: true });
  });

  it('compte avec mot de passe : route refusée ; demande non acceptée : aucune session', async () => {
    const admin = request.agent(app);
    await admin.post('/api/v1/auth/login').set(csrf).send({ email: 'admin@auth06.test', password: adminPassword }).expect(200);
    expect((await admin.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen }).expect(409)).body.error.code).toBe('PASSWORD_ALREADY_SET');
    await request(app).post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen }).expect(401);
    const { agent } = await viaGoogle();
    await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen }).expect(401);
  });

  it('corps strict, garde CSRF, mot de passe trop court', async () => {
    const agent = await acceptedAndLoggedIn();
    await agent.post('/api/v1/auth/password/first').send({ newPassword: chosen }).expect(403);
    await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: 'court' }).expect(400);
    await agent.post('/api/v1/auth/password/first').set(csrf).send({ newPassword: chosen, role: 'admin' }).expect(400);
    expect(await stored()).toMatchObject({ passwordless: true, role: 'viewer' });
  });

  it('réinitialisation par un administrateur : le compte n’est plus « sans mot de passe »', async () => {
    await acceptedAndLoggedIn();
    const id = (await stored())!._id.toHexString();
    expect(await users.updatePassword(id, await hashPassword(chosen))).toBe(true);
    expect(await stored()).not.toHaveProperty('passwordless');
    await passwordLogin(chosen).expect(200);
  });
});
