// Mission AUTH-04 — inscription avec Google, à travers l'application complète et une base MongoDB
// isolée, créée puis supprimée par la suite.
import { MongoClient, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { MAX_PENDING_SIGNUPS, UserRepository } from '../src/db/users.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { FakeGoogle } from './helpers/fake-google.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-04-mongodb-password';
const pendingPage = `${origin}/login?google=pending`;
const refusedPage = `${origin}/login?google=refused`;

testSuite('AUTH-04 — inscription avec Google', () => {
  const google = new FakeGoogle();
  let client: MongoClient;
  let database: TemporaryMongoDatabase | undefined;
  let db: Db;
  let users: UserRepository;
  let config: AppConfig;
  let app: ReturnType<typeof createApp>;
  let passwordHash: string;
  let logs: SecurityLogEntry[] = [];
  let restoreSink: () => void = () => undefined;

  beforeAll(async () => {
    restoreSink = setSecurityLogSink((entry) => logs.push(entry));
    await google.start();
    client = new MongoClient(mongoUri!);
    await client.connect();
    database = await createIsolatedMongoDatabase(client, mongoUri!, 'auth04_signup');
    db = database.db;
    users = new UserRepository(db);
    await users.ensureIndexes();
    await users.ensureGoogleIndex();
    passwordHash = await hashPassword(password);
    config = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: database.databaseName, frontendOrigin: origin, isProduction: false,
      sessionSecret: 'auth-04-mongodb-session-secret-long-enough', sessionStoreHmacKey: 'auth-04-mongodb-session-hmac-long-enough', google: google.config(),
    };
  });
  beforeEach(async () => {
    await db.collection('users').deleteMany({});
    for (const role of ['admin', 'analyst'] as const) await users.create({ email: `${role}@auth04.test`, displayName: role, passwordHash, role });
    Object.assign(google, { subject: 'sujet-nouveau', email: 'Nouvelle.Personne@gmail.test', claims: {} });
    logs = [];
    app = createApp({ db, mongoClient: client, users, imports: {} as ImportsRepository, config });
  });
  afterAll(async () => {
    restoreSink();
    await google.stop();
    await database?.cleanup();
    await client?.close();
  });

  type Agent = ReturnType<typeof request.agent>;
  const count = () => db.collection('users').countDocuments();
  const signedUp = () => users.findByGoogleSubject('sujet-nouveau');
  const events = (name: string) => logs.filter((entry) => entry.event === name);

  async function viaGoogle(agent: Agent = request.agent(app)) {
    const start = await agent.post('/api/v1/auth/google/start').set(csrf).expect(200);
    const back = await agent.get(google.approve(start.body.url).slice(origin.length)).expect(303);
    return { agent, location: back.headers.location as string };
  }
  async function loggedIn(role: 'admin' | 'analyst') {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email: `${role}@auth04.test`, password }).expect(200);
    return agent;
  }
  const decide = async (active: boolean) => (await loggedIn('admin'))
    .patch(`/api/v1/admin/users/${(await signedUp())!._id.toHexString()}`).set(csrf).send({ active }).expect(200);

  it('compte inconnu : demande créée, en consultation, inactive, sans session', async () => {
    const { agent, location } = await viaGoogle();
    expect(location).toBe(pendingPage);
    await agent.get('/api/v1/auth/me').expect(401);
    await agent.get('/api/v1/alerts').expect(401);
    expect(await signedUp()).toMatchObject({
      emailNormalized: 'nouvelle.personne@gmail.test', displayName: 'nouvelle.personne', role: 'viewer', active: false, pendingApproval: true,
    });
    expect(events('auth.google.signup_requested')).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toMatch(/gmail|sujet-nouveau/);
  });

  it('nouvel essai avant la décision : même message, aucun doublon', async () => {
    await viaGoogle();
    const { agent, location } = await viaGoogle();
    expect(location).toBe(pendingPage);
    await agent.get('/api/v1/auth/me').expect(401);
    expect(await count()).toBe(3);
  });

  it('deux retours simultanés du même compte Google : une seule demande', async () => {
    const results = await Promise.all([viaGoogle(), viaGoogle()]);
    expect(results.map((result) => result.location)).toEqual([pendingPage, pendingPage]);
    expect(await count()).toBe(3);
  });

  it('acceptée : visible de l’administrateur, puis connexion directe en consultation seule', async () => {
    await viaGoogle();
    const admin = await loggedIn('admin');
    const listed = (await admin.get('/api/v1/admin/users').expect(200)).body.users as Array<Record<string, unknown>>;
    expect(listed.filter((user) => user.pendingApproval)).toMatchObject([{ email: 'nouvelle.personne@gmail.test', active: false }]);
    expect(JSON.stringify(listed)).not.toMatch(/sujet-nouveau|passwordHash/);

    const reviewed = await decide(true);
    expect(reviewed.body.user).toMatchObject({ active: true, role: 'viewer' });
    expect(reviewed.body.user).not.toHaveProperty('pendingApproval');
    expect(events('admin.user.signup_reviewed')).toMatchObject([{ active: true, role: 'viewer' }]);

    const { agent, location } = await viaGoogle();
    expect(location).toBe(`${origin}/`);
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user).toMatchObject({ role: 'viewer' });
    await agent.get('/api/v1/admin/users').expect(403);
  });

  it('refusée : aucun accès, et un nouvel essai ne recrée pas de demande', async () => {
    await viaGoogle();
    await decide(false);
    expect(events('admin.user.signup_reviewed')).toMatchObject([{ active: false }]);
    const { agent, location } = await viaGoogle();
    expect(location).toBe(refusedPage);
    await agent.get('/api/v1/auth/me').expect(401);
    expect(await signedUp()).not.toHaveProperty('pendingApproval');
    expect(await count()).toBe(3);
  });

  it('un compte non administrateur ne peut pas accepter une inscription', async () => {
    await viaGoogle();
    const id = (await signedUp())!._id.toHexString();
    await (await loggedIn('analyst')).patch(`/api/v1/admin/users/${id}`).set(csrf).send({ active: true }).expect(403);
    expect((await signedUp())!.active).toBe(false);
  });

  it('adresse d’un compte existant : ni liaison, ni accès, ni création, même en changeant la casse', async () => {
    google.email = 'ADMIN@auth04.test';
    const { agent, location } = await viaGoogle();
    expect(location).toBe(refusedPage);
    await agent.get('/api/v1/auth/me').expect(401);
    expect(await count()).toBe(2);
    expect(await users.findByEmail('admin@auth04.test')).not.toHaveProperty('googleLink');
  });

  it.each([
    ['non vérifiée', { email_verified: false }],
    ['sans indication de vérification', { email_verified: undefined }],
    ['absente', { email: undefined }],
    ['invalide', { email: 'pas-une-adresse' }],
  ])('adresse Google %s : aucune demande', async (_label, claims) => {
    google.claims = claims;
    expect((await viaGoogle()).location).toBe(refusedPage);
    expect(await count()).toBe(2);
  });

  it('demande en attente : connexion par mot de passe impossible', async () => {
    await viaGoogle();
    for (const guess of [password, 'sujet-nouveau']) {
      await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'nouvelle.personne@gmail.test', password: guess }).expect(401);
    }
  });

  it('plafond de demandes en attente : refus expliqué, rien n’est créé', async () => {
    await db.collection('users').insertMany(Array.from({ length: MAX_PENDING_SIGNUPS }, (_, index) => ({
      emailNormalized: `attente-${index}@auth04.test`, role: 'viewer', active: false, pendingApproval: true,
    })));
    expect((await viaGoogle()).location).toBe(`${origin}/login?google=signup_full`);
    expect(await count()).toBe(2 + MAX_PENDING_SIGNUPS);
  });

  async function linkFromSession() {
    const agent = await loggedIn('analyst');
    const start = await agent.post('/api/v1/auth/google/link').set(csrf).send({ currentPassword: password }).expect(200);
    return (await agent.get(google.approve(start.body.url).slice(origin.length)).expect(303)).headers.location as string;
  }

  it('bouton cliqué avant la liaison : la demande en attente laisse place à la liaison', async () => {
    await viaGoogle();
    expect(await linkFromSession()).toBe(`${origin}/account/google?google=linked`);
    expect((await signedUp())?.emailNormalized).toBe('analyst@auth04.test');
    expect(await count()).toBe(2);
  });

  it.each([true, false])('compte déjà traité (accepté : %s) : jamais supprimé par une liaison', async (accepted) => {
    await viaGoogle();
    await decide(accepted);
    expect(await linkFromSession()).toBe(`${origin}/account/google?google=taken`);
    expect((await signedUp())?.emailNormalized).toBe('nouvelle.personne@gmail.test');
    expect(await count()).toBe(3);
  });
});
