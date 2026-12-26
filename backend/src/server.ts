import 'dotenv/config';
import { createServer, type RequestListener } from 'node:http';
import { MongoClient } from 'mongodb';
import { createApp } from './app.js';
import { readConfig, type AppConfig } from './config/env.js';
import { UserRepository } from './db/users.js';
import { AccountRequestRepository } from './modules/auth/account.repository.js';
import { OtpRepository } from './modules/auth/otp.repository.js';
import { ImportsRepository } from './modules/imports/imports.repository.js';
import { PredictionsRepository } from './modules/predictions/predictions.repository.js';
import { AlertsRepository } from './modules/alerts/alerts.repository.js';
import { AnalysisReservationsRepository } from './modules/analysis/analysis-reservations.repository.js';
import { describeFatalError } from './shared/fatal-error.js';
import { listen } from './shared/listen.js';

/** Réponse donnée entre l'ouverture du port et la fin de la préparation de la base. */
const starting: RequestListener = (_req, res) => {
  res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '1' });
  res.end(JSON.stringify({ error: { code: 'STARTING', message: 'Le serveur démarre.' } }));
};

async function start(): Promise<void> {
  const config = readConfig();
  // Le port est réservé avant tout accès à la base : un second serveur lancé par erreur s'arrête
  // sans toucher aux imports en cours du premier (recoverInterruptedImports).
  let handler = starting;
  const server = createServer((req, res) => handler(req, res));
  await listen(server, config.port, config.listenHost);
  const mongoClient = new MongoClient(config.mongoUri);
  try {
    handler = await prepareApp(mongoClient, config);
  } catch (error) {
    // Sans cette fermeture, le port ouvert garderait le processus en vie.
    server.close();
    server.closeAllConnections();
    await mongoClient.close();
    throw error;
  }
  console.info(`AI-SOC API démarrée sur http://${config.listenHost ?? '127.0.0.1'}:${config.port}`);

  const shutdown = async () => {
    server.close(async () => {
      await mongoClient.close();
      process.exit(0);
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

async function prepareApp(mongoClient: MongoClient, config: AppConfig): Promise<RequestListener> {
  await mongoClient.connect();
  const db = mongoClient.db(config.mongoDb);
  const users = new UserRepository(db);
  await users.ensureIndexes();
  if (config.google) await users.ensureGoogleIndex();
  const imports = new ImportsRepository(db);
  await imports.ensureIndexes();
  await imports.recoverInterruptedImports();
  const predictions = new PredictionsRepository(db);
  await predictions.ensureIndexes();
  const analysisReservations = new AnalysisReservationsRepository(db);
  await analysisReservations.ensureIndexes();
  const alerts = new AlertsRepository(db);
  await alerts.ensureIndexes();
  // Missions AUTH-01 et AUTH-03 : collections créées seulement si la double authentification est activée.
  if (config.authOtp) {
    await new OtpRepository(db).ensureIndexes();
    await new AccountRequestRepository(db).ensureIndexes();
  }

  return createApp({
    db,
    mongoClient,
    users,
    imports,
    predictions,
    analysisReservations,
    alerts,
    config,
  });
}

start().catch((error: unknown) => {
  console.error(describeFatalError(error, 'Échec du démarrage.'));
  process.exitCode = 1;
});
