import { createHmac } from 'node:crypto';
import MongoStore from 'connect-mongo';
import session from 'express-session';
import type { Store } from 'express-session';
import type { RequestHandler } from 'express';
import type { AppConfig } from '../config/env.js';
import type { MongoClient } from 'mongodb';
import { logSecurityEvent, requestContext } from '../shared/security-log.js';

/**
 * Mission 24C (M24A-05) : durée maximale absolue d'une session authentifiée. L'expiration après
 * 30 minutes d'inactivité (cookie « rolling ») est conservée ; cette borne s'y ajoute, pour qu'une
 * session volée et sollicitée en continu ne reste pas valide indéfiniment.
 */
export const SESSION_ABSOLUTE_MAX_AGE_MS = 8 * 60 * 60 * 1000;

export function createSessionMiddleware(
  client: MongoClient | undefined,
  config: AppConfig,
  maxAgeMs = 30 * 60 * 1000,
  storeOverride?: Store,
) {
  let store = storeOverride;
  if (!store) {
    if (!client) throw new Error('Un client MongoDB est requis pour les sessions persistantes.');
    store = createMongoSessionStore(client, config, maxAgeMs);
  }

  return session({
    name: 'ai-soc.sid',
    secret: config.sessionSecret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: maxAgeMs,
    },
  });
}

export function createMongoSessionStore(client: MongoClient, config: AppConfig, maxAgeMs: number) {
  return MongoStore.create({
    client,
    dbName: config.mongoDb,
    collectionName: 'sessions',
    ttl: Math.ceil(maxAgeMs / 1000),
    autoRemove: 'native',
    transformId: (sessionId) => hashSessionStoreId(sessionId, config.sessionStoreHmacKey),
  });
}

export function hashSessionStoreId(sessionId: string, key: string): string {
  return createHmac('sha256', key).update(sessionId).digest('hex');
}

/**
 * Mission 24C (M24A-05) : refuse une session authentifiée trop ancienne, ou créée avant ce
 * correctif (sans date d'authentification ni empreinte du mot de passe). La session est
 * régénérée vide (l'ancienne est supprimée du magasin) : les routes protégées répondent ensuite
 * 401, et une nouvelle connexion reste possible avec le même cookie.
 *
 * Mission AUTH-01 : avec `requireSecondFactor`, une session ouverte sans code e-mail (donc avant
 * l'activation de la double authentification) est refusée de la même façon. Toutes les sessions
 * existantes sont ainsi invalidées à l'activation, sans migration de la base.
 */
export function enforceSessionLifetime(
  absoluteMaxAgeMs = SESSION_ABSOLUTE_MAX_AGE_MS,
  requireSecondFactor = false,
): RequestHandler {
  return (req, _res, next) => {
    const userId = req.session?.userId;
    if (!userId) {
      next();
      return;
    }
    const { authenticatedAt, credentialTag, secondFactorAt } = req.session;
    const legacy = typeof authenticatedAt !== 'number' || typeof credentialTag !== 'string';
    const secondFactorMissing = requireSecondFactor && typeof secondFactorAt !== 'number';
    if (!legacy && !secondFactorMissing && Date.now() - authenticatedAt < absoluteMaxAgeMs) {
      next();
      return;
    }
    logSecurityEvent('auth.session.expired', {
      level: 'info',
      ...requestContext(req),
      userId,
      reason: legacy ? 'legacy_session' : secondFactorMissing ? 'second_factor_missing' : 'absolute_lifetime',
    });
    req.session.regenerate((error) => next(error));
  };
}
