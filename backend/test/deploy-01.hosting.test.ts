// Mission DEPLOY-01 — mode hébergé (Render + MongoDB Atlas + Vercel), activé seulement par
// AI_SOC_HOSTING=render. Sans cette variable, les règles locales restent inchangées (voir
// mongodb-05.security.test.ts et m24c.auth-proxy.test.ts). Aucune base, aucun réseau.
import session from 'express-session';
import request from 'supertest';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { readConfig, type AppConfig } from '../src/config/env.js';
import { parseMongoUri } from '../src/config/mongodb-uri.js';
import type { UserDocument, UserStore } from '../src/db/users.js';
import { BREVO_SEND_URL, BrevoMailer } from '../src/modules/auth/brevo.mailer.js';
import { DEFAULT_LOGIN_FAILURES_PER_IP } from '../src/modules/auth/auth.routes.js';
import { hashPassword } from '../src/modules/auth/passwords.js';
import type { ImportsRepository } from '../src/modules/imports/imports.repository.js';

const atlasUser = 'compte-atlas';
const atlasSecret = 'secret-atlas-a-cacher';
const atlas = `mongodb+srv://${atlasUser}:${atlasSecret}@cluster0.abcde.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
const brevoKey = 'xkeysib-cle-de-test-brevo-assez-longue';

const hosted = {
  NODE_ENV: 'production',
  SESSION_SECRET: 's'.repeat(40),
  SESSION_STORE_HMAC_KEY: 'k'.repeat(40),
  MONGODB_URI: atlas,
  MONGODB_DB: 'ai_soc_prod',
  FRONTEND_ORIGIN: 'https://ai-soc.vercel.app',
  AI_SOC_HOSTING: 'render',
  AI_SOC_TRUST_PROXY_HOPS: '2',
  AI_SOC_ML_SHARED_SECRET: 'm'.repeat(40),
  AI_SOC_AUTH_OTP: 'required',
  AI_SOC_OTP_HMAC_KEY: 'o'.repeat(40),
  AI_SOC_MAIL_TRANSPORT: 'brevo',
  AI_SOC_BREVO_API_KEY: brevoKey,
  AI_SOC_SMTP_FROM: 'expediteur@example.com',
};

function messageOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('Une erreur était attendue.');
}

describe('DEPLOY-01 — configuration du mode hébergé', () => {
  it('configuration Render complète : Atlas, écoute 0.0.0.0, deux proxys de confiance, Brevo', () => {
    const config = readConfig(hosted);
    expect(config.hosting).toBe('render');
    expect(config.listenHost).toBe('0.0.0.0');
    expect(config.trustProxy).toBe(2);
    expect(config.mongoUri).toBe(atlas);
    expect(config.mlApiBaseUrl).toBe('http://127.0.0.1:8000');
    expect(config.authOtp).toEqual({ hmacKey: 'o'.repeat(40), brevo: { apiKey: brevoKey, from: 'expediteur@example.com' } });
  });

  it('sans le mode hébergé, rien ne change : écoute locale, Atlas et nombre de proxys refusés', () => {
    const local = readConfig({ SESSION_SECRET: 's'.repeat(40), SESSION_STORE_HMAC_KEY: 'k'.repeat(40) });
    expect(local.listenHost).toBeUndefined();
    expect(local.hosting).toBeUndefined();
    const { AI_SOC_HOSTING: _hosting, ...withoutHosting } = hosted;
    expect(() => readConfig(withoutHosting)).toThrow('MONGODB_URI');
    expect(() => readConfig({ ...withoutHosting, MONGODB_URI: 'mongodb://127.0.0.1:27017' })).toThrow('AI_SOC_TRUST_PROXY_HOPS');
  });

  it.each([
    ['hors production', { NODE_ENV: 'development' }],
    ['sans nombre de proxys', { AI_SOC_TRUST_PROXY_HOPS: undefined }],
    ['avec un proxy local', { AI_SOC_TRUST_PROXY: 'loopback' }],
    ['nombre de proxys hors bornes', { AI_SOC_TRUST_PROXY_HOPS: '6' }],
    ['service ML distant', { AI_SOC_ML_API_URL: 'https://ml.example.com' }],
    ['sans secret ML', { AI_SOC_ML_SHARED_SECRET: undefined }],
    ['sans double authentification', { AI_SOC_AUTH_OTP: undefined }],
  ])('refusé %s', (_label, override) => {
    expect(() => readConfig({ ...hosted, ...override })).toThrow('Configuration invalide');
  });
});

describe('DEPLOY-01 — MONGODB_URI en mode hébergé (Atlas uniquement)', () => {
  it.each([
    ['schéma non SRV', `mongodb://${atlasUser}:${atlasSecret}@db.example.test:27017`],
    ['sans identifiants', 'mongodb+srv://cluster0.abcde.mongodb.net/'],
    ['TLS désactivé', `mongodb+srv://${atlasUser}:${atlasSecret}@cluster0.abcde.mongodb.net/?tls=false`],
    ['certificat non vérifié', `mongodb+srv://${atlasUser}:${atlasSecret}@cluster0.abcde.mongodb.net/?tlsInsecure=true`],
    ['proxy', `mongodb+srv://${atlasUser}:${atlasSecret}@cluster0.abcde.mongodb.net/?proxyHost=evil.example`],
    ['nom de base dans l’adresse', `mongodb+srv://${atlasUser}:${atlasSecret}@cluster0.abcde.mongodb.net/ai_soc`],
    ['hôte local', `mongodb+srv://${atlasUser}:${atlasSecret}@localhost`],
    ['vide', '  '],
  ])('refusée (%s), sans recopier les identifiants', (_label, uri) => {
    const message = messageOf(() => parseMongoUri(uri, { allowAtlas: true }));
    expect(message).toContain('MONGODB_URI invalide');
    expect(message).not.toContain(atlasUser);
    expect(message).not.toContain(atlasSecret);
  });

  it('absente : refusée (aucun repli sur un serveur local)', () => {
    expect(() => parseMongoUri(undefined, { allowAtlas: true })).toThrow('obligatoire en mode hébergé');
  });
});

describe('DEPLOY-01 — Brevo', () => {
  it('hors production, exige l’accord explicite AI_SOC_SMTP_ALLOW_REMOTE=true', () => {
    const dev = {
      SESSION_SECRET: 's'.repeat(40), SESSION_STORE_HMAC_KEY: 'k'.repeat(40), AI_SOC_AUTH_OTP: 'required',
      AI_SOC_OTP_HMAC_KEY: 'o'.repeat(40), AI_SOC_MAIL_TRANSPORT: 'brevo', AI_SOC_BREVO_API_KEY: brevoKey,
      AI_SOC_SMTP_FROM: 'expediteur@example.com',
    };
    expect(() => readConfig(dev)).toThrow('AI_SOC_SMTP_ALLOW_REMOTE=true');
    expect(readConfig({ ...dev, AI_SOC_SMTP_ALLOW_REMOTE: 'true' }).authOtp?.brevo?.from).toBe('expediteur@example.com');
  });

  it.each([
    ['clé absente', { AI_SOC_BREVO_API_KEY: undefined }, 'AI_SOC_BREVO_API_KEY'],
    ['clé trop courte', { AI_SOC_BREVO_API_KEY: 'court' }, 'AI_SOC_BREVO_API_KEY'],
    ['expéditeur invalide', { AI_SOC_SMTP_FROM: 'pas-une-adresse' }, 'AI_SOC_SMTP_FROM'],
    ['clé HMAC réutilisée', { AI_SOC_OTP_HMAC_KEY: 's'.repeat(40) }, 'différente des autres secrets'],
  ])('refusé : %s, sans recopier la clé', (_label, override, expected) => {
    const message = messageOf(() => readConfig({ ...hosted, ...override }));
    expect(message).toContain(expected);
    expect(message).not.toContain(brevoKey);
  });

  it('envoie le message par l’API HTTPS, la clé dans l’en-tête et jamais dans le corps', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 201 }));
    await new BrevoMailer({ apiKey: brevoKey, from: 'expediteur@example.com' }, fetchMock).sendCode({
      to: 'analyste@example.com', code: '123456', validityMinutes: 10,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(BREVO_SEND_URL);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['api-key']).toBe(brevoKey);
    const body = JSON.parse(String(init.body));
    expect(body.sender).toEqual({ email: 'expediteur@example.com' });
    expect(body.to).toEqual([{ email: 'analyste@example.com' }]);
    expect(body.subject).not.toContain('123456');
    expect(body.textContent).toContain('123456');
    expect(String(init.body)).not.toContain(brevoKey);
  });

  it('un refus de Brevo est une erreur qui ne recopie ni la réponse ni la clé', async () => {
    const fetchMock = vi.fn(async () => new Response('{"message":"analyste@example.com refusé"}', { status: 401 }));
    const mailer = new BrevoMailer({ apiKey: brevoKey, from: 'expediteur@example.com' }, fetchMock);
    const error = await mailer.sendMail('analyste@example.com', { subject: 'Objet', text: 'Texte' }).catch((caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toBe('Envoi Brevo refusé (HTTP 401).');
  });
});

describe('DEPLOY-01 — derrière Vercel puis Render (deux proxys de confiance)', () => {
  const password = 'deploy-01-password';
  const frontendOrigin = 'https://ai-soc.vercel.app';
  const csrf = { Origin: frontendOrigin, 'X-CSRF-Guard': '1' };

  async function buildHostedApp() {
    const user: UserDocument = {
      _id: new ObjectId(), emailNormalized: 'admin@deploy01.test', displayName: 'admin',
      passwordHash: await hashPassword(password), role: 'admin', active: true, createdAt: new Date(), updatedAt: new Date(),
    };
    const users: UserStore = {
      ensureIndexes: vi.fn(async () => undefined),
      findByEmail: vi.fn(async (email: string) => (email.trim().toLowerCase() === user.emailNormalized ? user : null)),
      findById: vi.fn(async (id: string) => (id === user._id.toHexString() ? user : null)),
      create: vi.fn(async () => { throw new Error('not used'); }),
      touchLastLogin: vi.fn(async () => undefined),
      count: vi.fn(async () => 1),
      countAdmins: vi.fn(async () => 1),
    };
    const config: AppConfig = {
      nodeEnv: 'production', port: 10000, mongoUri: atlas, mongoDb: 'ai_soc_test', frontendOrigin,
      sessionSecret: 'deploy-01-session-secret-long-enough', sessionStoreHmacKey: 'deploy-01-session-hmac-key-long-enough',
      isProduction: true, trustProxy: 2, listenHost: '0.0.0.0', hosting: 'render',
    };
    return createApp({
      db: { command: vi.fn(async () => ({ ok: 1 })) } as unknown as Db,
      imports: {} as ImportsRepository, users, sessionStore: new session.MemoryStore(), config,
    });
  }

  const login = (app: Awaited<ReturnType<typeof buildHostedApp>>, email: string, pass: string, forwardedFor: string) => request(app)
    .post('/api/v1/auth/login')
    .set({ ...csrf, 'X-Forwarded-For': forwardedFor, 'X-Forwarded-Proto': 'https' })
    .send({ email, password: pass });

  it('HTTPS reconnu par X-Forwarded-Proto : cookie de session Secure, HttpOnly, SameSite=Lax', async () => {
    const app = await buildHostedApp();
    const response = await login(app, 'admin@deploy01.test', password, '198.51.100.7, 203.0.113.1');
    expect(response.status).toBe(200);
    const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
  });

  it('les échecs d’un client (adresse avant le proxy Vercel) ne bloquent que ce client', async () => {
    const app = await buildHostedApp();
    const vercel = '203.0.113.1';
    for (let attempt = 0; attempt < DEFAULT_LOGIN_FAILURES_PER_IP; attempt += 1) {
      expect((await login(app, `inconnu-${attempt}@deploy01.test`, 'mauvais', `198.51.100.1, ${vercel}`)).status).toBe(401);
    }
    expect((await login(app, 'admin@deploy01.test', password, `198.51.100.1, ${vercel}`)).status).toBe(429);
    expect((await login(app, 'admin@deploy01.test', password, `198.51.100.2, ${vercel}`)).status).toBe(200);
  });
});
