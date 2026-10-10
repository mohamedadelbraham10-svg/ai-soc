import { createHmac } from 'node:crypto';
import MongoStore from 'connect-mongo';
import session from 'express-session';
import type { Store } from 'express-session';
import type { AppConfig } from '../config/env.js';
import type { MongoClient } from 'mongodb';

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
