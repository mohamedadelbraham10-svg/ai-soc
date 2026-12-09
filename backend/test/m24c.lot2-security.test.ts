// Mission 24C — Lot 2 (M24A-04, M24A-05, M24A-08) : cache, sessions et mots de passe, journal de
// sécurité. Application réelle (createApp), magasin de sessions en mémoire, comptes en mémoire.
// Aucune base de données.
import session from 'express-session';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import type { PublicUser, UserDocument, UserRole, UserStore } from '../src/db/users.js';
import { toPublicUser } from '../src/db/users.js';
import { createApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import { hashPassword, verifyPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';
import type { PredictionsStore } from '../src/modules/predictions/predictions.types.js';
import {
  formatSecurityLogLine,
  logSecurityEvent,
  setSecurityLogSink,
  type SecurityLogEntry,
} from '../src/shared/security-log.js';

const frontendOrigin = 'http://localhost:5173';
const initialPassword = 'mission-24c-lot2-password';
const newPassword = 'mission-24c-lot2-new-password';
const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

let initialHash: string;
let usersById: Map<string, UserDocument>;
let users: UserStore;
let logEntries: SecurityLogEntry[];
let restoreSink: (() => void) | undefined;

beforeAll(async () => {
  initialHash = await hashPassword(initialPassword);
});

beforeEach(() => {
  usersById = new Map();
  for (const [name, role] of [['admin', 'admin'], ['admin2', 'admin'], ['analyst', 'analyst'], ['viewer', 'viewer']] as const) {
    makeUser(name, role);
  }
  const byEmail = (email: string) => [...usersById.values()].find((user) => user.emailNormalized === email.trim().toLowerCase()) ?? null;
  users = {
    ensureIndexes: vi.fn(async () => undefined),
    findByEmail: vi.fn(async (email: string) => byEmail(email)),
    // Copie, comme MongoDB : une lecture n'est pas modifiée par les écritures suivantes.
    findById: vi.fn(async (id: string) => { const user = usersById.get(id); return user ? { ...user } : null; }),
    create: vi.fn(async () => { throw new Error('not used'); }),
    touchLastLogin: vi.fn(async () => undefined),
    count: vi.fn(async () => usersById.size),
    countAdmins: vi.fn(async () => 2),
    listUsers: vi.fn(async (): Promise<PublicUser[]> => [...usersById.values()].map(toPublicUser)),
    updateRole: vi.fn(async (id: string, role: UserRole) => {
      const user = usersById.get(id);
      if (!user) return null;
      user.role = role;
      return toPublicUser(user);
    }),
    setActive: vi.fn(async (id: string, active: boolean) => {
      const user = usersById.get(id);
      if (!user) return null;
      user.active = active;
      return toPublicUser(user);
    }),
    updatePassword: vi.fn(async (id: string, passwordHash: string, expectedCurrentHash?: string) => {
      const user = usersById.get(id);
      if (!user || (expectedCurrentHash !== undefined && user.passwordHash !== expectedCurrentHash)) return false;
      user.passwordHash = passwordHash;
      user.updatedAt = new Date();
      return true;
    }),
  };
  logEntries = [];
  restoreSink = setSecurityLogSink((entry) => logEntries.push(entry));
});

afterEach(() => {
  restoreSink?.();
});

function makeUser(name: string, role: UserRole): UserDocument {
  const user: UserDocument = {
    _id: new ObjectId(),
    emailNormalized: `${name}@m24c-lot2.test`,
    displayName: name,
    passwordHash: initialHash,
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  usersById.set(user._id.toHexString(), user);
  return user;
}

function userNamed(name: string): UserDocument {
  return [...usersById.values()].find((user) => user.displayName === name)!;
}

function buildApp(options: { absoluteMaxAgeMs?: number; predictions?: PredictionsStore } = {}) {
  const config: AppConfig = {
    nodeEnv: 'test',
    port: 3000,
    mongoUri: 'mongodb://127.0.0.1:27017',
    mongoDb: 'ai_soc_test',
    frontendOrigin,
    sessionSecret: 'mission-24c-lot2-session-secret-long-enough',
    sessionStoreHmacKey: 'mission-24c-lot2-session-hmac-key-long-enough',
    isProduction: false,
    trustProxy: false,
  };
  const sessionStore = new session.MemoryStore();
  const app = createApp({
    db: { command: vi.fn(async () => ({ ok: 1 })) } as unknown as Db,
    imports: {} as ImportsRepository,
    ...(options.predictions ? { predictions: options.predictions } : {}),
    users,
    sessionStore,
    config,
    ...(options.absoluteMaxAgeMs ? { sessionAbsoluteMaxAgeMs: options.absoluteMaxAgeMs } : {}),
  });
  return { app, sessionStore };
}

async function loggedInAgent(app: ReturnType<typeof createApp>, name: string, pass = initialPassword) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set(csrf).send({ email: `${name}@m24c-lot2.test`, password: pass }).expect(200);
  return agent;
}

function sessionIdFromAgentCookie(response: request.Response): string {
  const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
  const signed = decodeURIComponent(cookie.slice('ai-soc.sid='.length));
  return signed.slice(2, signed.lastIndexOf('.'));
}

function events(name: string): SecurityLogEntry[] {
  return logEntries.filter((entry) => entry.event === name);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------
describe('M24A-04 — aucune réponse de l’API n’est mise en cache', () => {
  it('réponses authentifiées : Cache-Control no-store (et Pragma no-cache)', async () => {
    const { app } = buildApp();
    const admin = await loggedInAgent(app, 'admin');
    for (const path of ['/api/v1/auth/me', '/api/v1/admin/users', '/api/v1/admin/status']) {
      const response = await admin.get(path);
      expect(response.status, path).toBe(200);
      expect(response.headers['cache-control'], path).toBe('no-store');
      expect(response.headers.pragma, path).toBe('no-cache');
    }
  });

  it('réponses d’erreur et routes publiques de l’API : no-store également', async () => {
    const { app } = buildApp();
    const responses = [
      await request(app).get('/api/v1/events'), // 401
      await request(app).get('/api/v1/n-existe-pas'), // 404
      await request(app).post('/api/v1/auth/login').send({}), // 403 CSRF
      await request(app).get('/api/v1/health'),
    ];
    expect(responses.map((response) => response.status)).toEqual([401, 404, 403, 200]);
    for (const response of responses) expect(response.headers['cache-control']).toBe('no-store');
  });
});

// ---------------------------------------------------------------------------------------------
describe('M24A-05 — durée maximale absolue de session', () => {
  it('une session sollicitée en continu expire quand même à la durée absolue, puis une reconnexion fonctionne', async () => {
    const { app } = buildApp({ absoluteMaxAgeMs: 1_200 });
    const agent = await loggedInAgent(app, 'viewer');
    const statuses: number[] = [];
    const started = Date.now();
    while (Date.now() - started < 2_000) {
      statuses.push((await agent.get('/api/v1/auth/me')).status);
      await wait(250);
    }
    // Avant la durée absolue : 200 ; ensuite : 401, malgré l'activité continue.
    expect(statuses[0]).toBe(200);
    expect(statuses.filter((status) => status === 200).length).toBeGreaterThanOrEqual(3);
    expect(statuses.at(-1)).toBe(401);
    expect(statuses.indexOf(401)).toBeGreaterThan(statuses.lastIndexOf(200));
    expect(events('auth.session.expired')).toHaveLength(1);
    expect(events('auth.session.expired')[0]).toMatchObject({ reason: 'absolute_lifetime', userId: userNamed('viewer')._id.toHexString() });

    await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'viewer@m24c-lot2.test', password: initialPassword }).expect(200);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
  });

  it('une session sans date d’authentification (antérieure au correctif) est refusée', async () => {
    const { app, sessionStore } = buildApp();
    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').set(csrf).send({ email: 'viewer@m24c-lot2.test', password: initialPassword });
    const sid = sessionIdFromAgentCookie(login);
    const stored = await new Promise<session.SessionData>((resolve, reject) => {
      sessionStore.get(sid, (error, data) => (error || !data ? reject(error ?? new Error('absente')) : resolve(data)));
    });
    const legacy = { cookie: stored.cookie, userId: stored.userId } as session.SessionData;
    await new Promise<void>((resolve, reject) => sessionStore.set(sid, legacy, (error) => (error ? reject(error) : resolve())));

    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    expect(events('auth.session.expired')[0]).toMatchObject({ reason: 'legacy_session' });
  });
});

describe('M24A-05 — changement de mot de passe par l’utilisateur', () => {
  it('exige l’ancien mot de passe, invalide les autres sessions et garde la session courante', async () => {
    const { app } = buildApp();
    const current = await loggedInAgent(app, 'analyst');
    const otherDevice = await loggedInAgent(app, 'analyst');

    const wrong = await current.post('/api/v1/auth/password').set(csrf).send({ currentPassword: 'pas-le-bon-mot-de-passe', newPassword });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
    expect((await current.get('/api/v1/auth/me')).status).toBe(200);

    const changed = await current.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword });
    expect(changed.status).toBe(204);
    expect(changed.headers['set-cookie']?.[0]).toMatch(/^ai-soc\.sid=/); // session régénérée

    expect((await current.get('/api/v1/auth/me')).status).toBe(200);
    expect((await otherDevice.get('/api/v1/auth/me')).status).toBe(401);
    expect(await verifyPassword(userNamed('analyst').passwordHash, newPassword)).toBe(true);
    expect(userNamed('analyst').passwordHash).toMatch(/^\$argon2id\$/);

    const fresh = request(app);
    expect((await fresh.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@m24c-lot2.test', password: initialPassword })).status).toBe(401);
    expect((await fresh.post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@m24c-lot2.test', password: newPassword })).status).toBe(200);
  });

  it('refuse un nouveau mot de passe trop court, trop long ou identique à l’actuel', async () => {
    const { app } = buildApp();
    const agent = await loggedInAgent(app, 'viewer');
    const tooShort = await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword: 'court-11car' });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error.code).toBe('VALIDATION_ERROR');
    const tooLong = await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword: 'x'.repeat(129) });
    expect(tooLong.status).toBe(400);
    const same = await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword: initialPassword });
    expect(same.status).toBe(400);
    expect(same.body.error.code).toBe('PASSWORD_REUSED');
    const extraField = await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword, role: 'admin' });
    expect(extraField.status).toBe(400);
    expect(userNamed('viewer').passwordHash).toBe(initialHash);
  });

  it('exige une session et la protection CSRF', async () => {
    const { app } = buildApp();
    expect((await request(app).post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword })).status).toBe(401);
    const agent = await loggedInAgent(app, 'viewer');
    const noGuard = await agent.post('/api/v1/auth/password').set({ Origin: frontendOrigin }).send({ currentPassword: initialPassword, newPassword });
    expect(noGuard.status).toBe(403);
    expect(userNamed('viewer').passwordHash).toBe(initialHash);
  });

  it('limite les essais de l’ancien mot de passe (5 échecs par compte), même avec le bon ensuite', async () => {
    const { app } = buildApp();
    const agent = await loggedInAgent(app, 'viewer');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: `faux-${attempt}`, newPassword })).status).toBe(400);
    }
    const blocked = await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('PASSWORD_RATE_LIMITED');
    expect(userNamed('viewer').passwordHash).toBe(initialHash);
    // Un autre compte n'est pas concerné.
    const other = await loggedInAgent(app, 'analyst');
    expect((await other.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword })).status).toBe(204);
  });
});

describe('M24A-05 — réinitialisation par un administrateur', () => {
  it('remplace le mot de passe et ferme toutes les sessions du compte visé', async () => {
    const { app } = buildApp();
    const admin = await loggedInAgent(app, 'admin');
    const analystSession = await loggedInAgent(app, 'analyst');
    const target = userNamed('analyst')._id.toHexString();

    const reset = await admin.put(`/api/v1/admin/users/${target}/password`).set(csrf).send({ password: newPassword });
    expect(reset.status).toBe(204);
    expect((await analystSession.get('/api/v1/auth/me')).status).toBe(401);
    expect((await admin.get('/api/v1/auth/me')).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@m24c-lot2.test', password: newPassword })).status).toBe(200);
  });

  it('refuse les non-administrateurs, sa propre réinitialisation, un compte inconnu et un mot de passe invalide', async () => {
    const { app } = buildApp();
    const admin = await loggedInAgent(app, 'admin');
    const analyst = await loggedInAgent(app, 'analyst');
    const viewerId = userNamed('viewer')._id.toHexString();

    expect((await analyst.put(`/api/v1/admin/users/${viewerId}/password`).set(csrf).send({ password: newPassword })).status).toBe(403);
    const self = await admin.put(`/api/v1/admin/users/${userNamed('admin')._id.toHexString()}/password`).set(csrf).send({ password: newPassword });
    expect(self.status).toBe(409);
    expect(self.body.error.code).toBe('SELF_PASSWORD_RESET');
    const unknown = await admin.put(`/api/v1/admin/users/${new ObjectId().toHexString()}/password`).set(csrf).send({ password: newPassword });
    expect(unknown.status).toBe(404);
    expect((await admin.put('/api/v1/admin/users/pas-un-id/password').set(csrf).send({ password: newPassword })).status).toBe(400);
    expect((await admin.put(`/api/v1/admin/users/${viewerId}/password`).set(csrf).send({ password: 'trop-court' })).status).toBe(400);
    expect((await admin.put(`/api/v1/admin/users/${viewerId}/password`).set(csrf).send({ password: newPassword, role: 'admin' })).status).toBe(400);
    expect(userNamed('viewer').passwordHash).toBe(initialHash);
    expect(userNamed('admin').passwordHash).toBe(initialHash);
  });

  it('l’ancienne route PATCH refuse toujours un champ password', async () => {
    const { app } = buildApp();
    const admin = await loggedInAgent(app, 'admin');
    const response = await admin.patch(`/api/v1/admin/users/${userNamed('viewer')._id.toHexString()}`).set(csrf).send({ password: newPassword });
    expect(response.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe('M24A-08 — journal de sécurité', () => {
  it('connexions : succès, échecs (avec motif côté serveur seulement), blocage et déconnexion', async () => {
    const { app } = buildApp();
    const viewerId = userNamed('viewer')._id.toHexString();
    const unknown = await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'inconnu@m24c-lot2.test', password: 'mauvais' });
    const badPassword = await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'Viewer@M24C-lot2.test', password: 'mauvais' });
    // La réponse au client reste identique quel que soit le motif.
    expect(unknown.body).toEqual(badPassword.body);

    expect(events('auth.login.failure').map((entry) => entry.reason)).toEqual(['unknown_account', 'invalid_password']);
    expect(events('auth.login.failure')[1]).toMatchObject({ email: 'viewer@m24c-lot2.test', userId: viewerId, ip: expect.any(String), level: 'warn' });

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'viewer@m24c-lot2.test', password: 'mauvais' });
    }
    expect((await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'viewer@m24c-lot2.test', password: 'mauvais' })).status).toBe(429);
    expect(events('auth.login.rate_limited')[0]).toMatchObject({ scope: 'account', email: 'viewer@m24c-lot2.test' });

    const agent = await loggedInAgent(app, 'analyst');
    expect(events('auth.login.success')[0]).toMatchObject({ userId: userNamed('analyst')._id.toHexString(), level: 'info' });
    await agent.post('/api/v1/auth/logout').set(csrf).expect(204);
    expect(events('auth.logout')[0]).toMatchObject({ userId: userNamed('analyst')._id.toHexString() });
  });

  it('actions d’administration : auteur, cible, valeurs avant et après', async () => {
    const { app } = buildApp();
    const admin = await loggedInAgent(app, 'admin');
    const adminId = userNamed('admin')._id.toHexString();
    const target = userNamed('analyst')._id.toHexString();

    await admin.patch(`/api/v1/admin/users/${target}`).set(csrf).send({ role: 'viewer' }).expect(200);
    await admin.patch(`/api/v1/admin/users/${target}`).set(csrf).send({ active: false }).expect(200);
    await admin.put(`/api/v1/admin/users/${target}/password`).set(csrf).send({ password: newPassword }).expect(204);

    expect(events('admin.user.role_changed')[0]).toMatchObject({ actorId: adminId, targetId: target, previousRole: 'analyst', role: 'viewer' });
    expect(events('admin.user.active_changed')[0]).toMatchObject({ actorId: adminId, targetId: target, previousActive: true, active: false });
    expect(events('admin.user.password_reset')[0]).toMatchObject({ actorId: adminId, targetId: target });
  });

  it('refus d’accès : rôle insuffisant et CSRF', async () => {
    const { app } = buildApp();
    const viewer = await loggedInAgent(app, 'viewer');
    await viewer.get('/api/v1/admin/users').expect(403);
    await request(app).post('/api/v1/auth/logout').set({ Origin: 'https://evil.example' }).expect(403);

    expect(events('access.forbidden')[0]).toMatchObject({ userId: userNamed('viewer')._id.toHexString(), role: 'viewer', method: 'GET', path: '/api/v1/admin/users' });
    expect(events('access.csrf_rejected')[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/logout' });
  });

  it('mots de passe : changement réussi, échec, et session révoquée ensuite', async () => {
    const { app } = buildApp();
    const current = await loggedInAgent(app, 'analyst');
    const other = await loggedInAgent(app, 'analyst');
    const analystId = userNamed('analyst')._id.toHexString();
    await current.post('/api/v1/auth/password').set(csrf).send({ currentPassword: 'faux-mot-de-passe', newPassword }).expect(400);
    await current.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword }).expect(204);
    await other.get('/api/v1/auth/me').expect(401);

    expect(events('auth.password.change_failed')[0]).toMatchObject({ userId: analystId, reason: 'invalid_current_password' });
    expect(events('auth.password.changed')[0]).toMatchObject({ userId: analystId });
    expect(events('auth.session.revoked')[0]).toMatchObject({ userId: analystId, reason: 'credentials_changed' });
  });

  it('suppression d’une prédiction : auteur et identifiant journalisés', async () => {
    const predictionId = new ObjectId();
    const predictions = {
      softDelete: vi.fn(async (id: ObjectId) => (id.equals(predictionId) ? { id: id.toHexString() } : null)),
    } as unknown as PredictionsStore;
    const { app } = buildApp({ predictions });
    const admin = await loggedInAgent(app, 'admin');
    await admin.delete(`/api/v1/predictions/${predictionId.toHexString()}`).set(csrf).expect(200);
    expect(events('predictions.deleted')[0]).toMatchObject({ actorId: userNamed('admin')._id.toHexString(), targetId: predictionId.toHexString() });
  });

  it('ne contient jamais de mot de passe, d’empreinte, de cookie ni d’identifiant de session', async () => {
    const { app } = buildApp();
    const agent = await loggedInAgent(app, 'analyst');
    await request(app).post('/api/v1/auth/login').set(csrf).send({ email: 'analyst@m24c-lot2.test', password: 'secret-tente-par-attaquant' });
    await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: 'autre-secret-tente', newPassword }).expect(400);
    await agent.post('/api/v1/auth/password').set(csrf).send({ currentPassword: initialPassword, newPassword }).expect(204);
    const admin = await loggedInAgent(app, 'admin');
    await admin.put(`/api/v1/admin/users/${userNamed('viewer')._id.toHexString()}/password`).set(csrf).send({ password: 'mot-de-passe-reinitialise' }).expect(204);

    const serialized = logEntries.map(formatSecurityLogLine).join('\n');
    expect(logEntries.length).toBeGreaterThanOrEqual(6);
    for (const forbidden of [initialPassword, newPassword, 'secret-tente-par-attaquant', 'autre-secret-tente', 'mot-de-passe-reinitialise', '$argon2', 'ai-soc.sid', 'cookie', 'password":']) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('format : une ligne JSON par événement, caractères de contrôle neutralisés, longueur bornée', () => {
    const line = formatSecurityLogLine({
      timestamp: '2026-12-08T10:00:00.000Z',
      level: 'warn',
      event: 'access.forbidden',
      path: '/api/v1/x\n{"event":"faux"}\u001b[31m',
      email: 'a'.repeat(1_000),
    });
    expect(line).not.toContain('\n');
    expect(line).not.toContain('\u001b');
    const parsed = JSON.parse(line) as Record<string, string>;
    expect(parsed.type).toBe('ai_soc_security');
    expect(parsed.event).toBe('access.forbidden');
    // eslint-disable-next-line no-control-regex -- vérifie l'absence de caractères de contrôle.
    expect(parsed.path).not.toMatch(/[\u0000-\u001f]/);
    expect(parsed.email.length).toBeLessThanOrEqual(256);
  });

  it('sortie par défaut : console.warn ou console.info, sans exception si la sortie échoue', () => {
    restoreSink?.();
    restoreSink = undefined;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    logSecurityEvent('auth.login.failure', { level: 'warn', reason: 'invalid_password' });
    logSecurityEvent('auth.logout', { level: 'info' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ type: 'ai_soc_security', event: 'auth.login.failure' });
    warn.mockImplementation(() => { throw new Error('sortie indisponible'); });
    expect(() => logSecurityEvent('auth.login.failure', { level: 'warn' })).not.toThrow();
    warn.mockRestore();
    info.mockRestore();
  });
});
