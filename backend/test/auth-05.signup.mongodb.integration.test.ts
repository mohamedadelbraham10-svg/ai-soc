// Mission AUTH-05 — inscription avec nom, adresse et mot de passe, à travers l'application complète
// et une base MongoDB isolée, créée puis supprimée par la suite.
import { MongoClient, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { MAX_PENDING_SIGNUPS, UserRepository } from '../src/db/users.js';
import { SIGNUPS_PER_IP } from '../src/modules/auth/auth.routes.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import { setSecurityLogSink, type SecurityLogEntry } from '../src/shared/security-log.js';
import { createIsolatedMongoDatabase, type TemporaryMongoDatabase } from './helpers/mongodb-test-database.js';

const mongoUri = process.env.AI_SOC_MONGODB_TEST_URI;
const testSuite = mongoUri ? describe : describe.skip;
const origin = 'http://localhost:5173';
const csrf = { Origin: origin, 'X-CSRF-Guard': '1' };
const password = 'auth-05-admin-password';
const chosen = 'mot-de-passe-choisi-05';
const form = { displayName: '  Nouvelle Personne ', email: 'Nouvelle@Example.test', password: chosen };

testSuite('AUTH-05 — inscription avec mot de passe', () => {
  let client: MongoClient;
  let database: TemporaryMongoDatabase | undefined;
  let db: Db;
  let users: UserRepository;
  let config: AppConfig;
  let app: ReturnType<typeof createApp>;
  let logs: SecurityLogEntry[] = [];
  let restoreSink: () => void = () => undefined;

  beforeAll(async () => {
    restoreSink = setSecurityLogSink((entry) => logs.push(entry));
    client = new MongoClient(mongoUri!);
    await client.connect();
    database = await createIsolatedMongoDatabase(client, mongoUri!, 'auth05_signup');
    db = database.db;
    users = new UserRepository(db);
    await users.ensureIndexes();
    config = {
      nodeEnv: 'test', port: 3000, mongoUri: mongoUri!, mongoDb: database.databaseName, frontendOrigin: origin, isProduction: false,
      sessionSecret: 'auth-05-mongodb-session-secret-long-enough', sessionStoreHmacKey: 'auth-05-mongodb-session-hmac-long-enough',
    };
  });
  beforeEach(async () => {
    await db.collection('users').deleteMany({});
    await users.create({ email: 'admin@auth05.test', displayName: 'admin', passwordHash: await hashPassword(password), role: 'admin' });
    logs = [];
    // Nouvelle application à chaque test : le plafond par adresse IP repart de zéro.
    app = createApp({ db, mongoClient: client, users, imports: {} as ImportsRepository, config });
  });
  afterAll(async () => {
    restoreSink();
    await database?.cleanup();
    await client?.close();
  });

  const signup = (body: object = form) => request(app).post('/api/v1/auth/signup').set(csrf).send(body);
  const login = (email: string, secret: string) => request.agent(app).post('/api/v1/auth/login').set(csrf).send({ email, password: secret });
  const requested = () => users.findByEmail('nouvelle@example.test');
  const count = () => db.collection('users').countDocuments();
  async function decide(active: boolean) {
    const admin = request.agent(app);
    await admin.post('/api/v1/auth/login').set(csrf).send({ email: 'admin@auth05.test', password }).expect(200);
    await admin.patch(`/api/v1/admin/users/${(await requested())!._id.toHexString()}`).set(csrf).send({ active }).expect(200);
  }

  it('demande créée : inactive, en consultation, mot de passe haché, sans session', async () => {
    const response = await signup().expect(202);
    expect(response.body).toEqual({ status: 'pending' });
    expect(response.headers['set-cookie']).toBeUndefined();
    const user = await requested();
    expect(user).toMatchObject({ displayName: 'Nouvelle Personne', role: 'viewer', active: false, pendingApproval: true });
    expect(user).not.toHaveProperty('googleLink');
    expect(user!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify(await db.collection('users').find().toArray())).not.toContain(chosen);
    expect(JSON.stringify(logs)).not.toMatch(new RegExp(`${chosen}|nouvelle@example`, 'i'));
    expect(logs.map((entry) => entry.event)).toEqual(['auth.signup.requested']);
  });

  it('connexion avant la décision : message d’attente avec le bon mot de passe seulement', async () => {
    await signup().expect(202);
    const pending = await login('nouvelle@example.test', chosen).expect(403);
    expect(pending.body.error.code).toBe('SIGNUP_PENDING');
    expect(pending.headers['set-cookie']).toBeUndefined();
    expect((await login('nouvelle@example.test', 'mauvais-mot-de-passe').expect(401)).body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('acceptée : connexion en consultation seule, sans accès à l’administration', async () => {
    await signup().expect(202);
    await decide(true);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'nouvelle@example.test', password: chosen }).expect(200);
    expect((await agent.get('/api/v1/auth/me').expect(200)).body.user).toMatchObject({ role: 'viewer', displayName: 'Nouvelle Personne' });
    await agent.get('/api/v1/admin/users').expect(403);
  });

  it('refusée : même refus qu’un compte inconnu', async () => {
    await signup().expect(202);
    await decide(false);
    expect((await login('nouvelle@example.test', chosen).expect(401)).body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('adresse déjà utilisée : même réponse, aucun compte créé ni modifié', async () => {
    const before = await users.findByEmail('admin@auth05.test');
    const response = await signup({ ...form, email: 'ADMIN@auth05.test' }).expect(202);
    expect(response.body).toEqual({ status: 'pending' });
    expect(await count()).toBe(1);
    expect(await users.findByEmail('admin@auth05.test')).toEqual(before);
    expect(logs.map((entry) => [entry.event, entry.reason])).toEqual([['auth.signup.ignored', 'email_taken']]);
    await login('admin@auth05.test', chosen).expect(401);
  });

  it('une seconde demande pour la même adresse ne remplace pas la première', async () => {
    await signup().expect(202);
    await signup({ ...form, password: 'autre-mot-de-passe-05' }).expect(202);
    expect(await count()).toBe(2);
    expect((await login('nouvelle@example.test', chosen).expect(403)).body.error.code).toBe('SIGNUP_PENDING');
  });

  it.each([
    ['mot de passe trop court', { password: 'court' }],
    ['nom vide', { displayName: '   ' }],
    ['adresse invalide', { email: 'pas-une-adresse' }],
    ['rôle imposé', { role: 'admin' }],
    ['compte actif imposé', { active: true }],
  ])('refusée : %s', async (_label, change) => {
    expect((await signup({ ...form, ...change }).expect(400)).body.error.code).toBe('VALIDATION_ERROR');
    expect(await count()).toBe(1);
  });

  it('garde CSRF : refusée sans en-tête', async () => {
    await request(app).post('/api/v1/auth/signup').send(form).expect(403);
    expect(await count()).toBe(1);
  });

  it(`plafond par adresse IP : ${SIGNUPS_PER_IP} demandes par heure`, async () => {
    for (let index = 0; index < SIGNUPS_PER_IP; index += 1) await signup({ ...form, email: `personne-${index}@example.test` }).expect(202);
    expect((await signup({ ...form, email: 'une-de-trop@example.test' }).expect(429)).body.error.code).toBe('SIGNUP_RATE_LIMITED');
    expect(await count()).toBe(1 + SIGNUPS_PER_IP);
  });

  it('plafond de demandes en attente : refus expliqué, rien n’est créé', async () => {
    await db.collection('users').insertMany(Array.from({ length: MAX_PENDING_SIGNUPS }, (_, index) => ({
      emailNormalized: `attente-${index}@auth05.test`, role: 'viewer', active: false, pendingApproval: true,
    })));
    expect((await signup().expect(503)).body.error.code).toBe('SIGNUP_FULL');
    expect(await requested()).toBeNull();
  });
});
