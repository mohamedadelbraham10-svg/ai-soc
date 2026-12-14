import 'dotenv/config';
import { MongoClient } from 'mongodb';
import { createApp } from './app.js';
import { readConfig } from './config/env.js';
import { UserRepository } from './db/users.js';
import { AccountRequestRepository } from './modules/auth/account.repository.js';
import { OtpRepository } from './modules/auth/otp.repository.js';
import { ImportsRepository } from './modules/imports/imports.repository.js';
import { PredictionsRepository } from './modules/predictions/predictions.repository.js';
import { AlertsRepository } from './modules/alerts/alerts.repository.js';
import { AnalysisReservationsRepository } from './modules/analysis/analysis-reservations.repository.js';
import { describeFatalError } from './shared/fatal-error.js';

async function start(): Promise<void> {
  const config = readConfig();
  const mongoClient = new MongoClient(config.mongoUri);

  await mongoClient.connect();
  const db = mongoClient.db(config.mongoDb);
  await new UserRepository(db).ensureIndexes();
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

  const app = createApp({
    db,
    mongoClient,
    users: new UserRepository(db),
    imports,
    predictions,
    analysisReservations,
    alerts,
    config,
  });
  const server = app.listen(config.port, '127.0.0.1', () => {
    console.info(`AI-SOC API démarrée sur http://127.0.0.1:${config.port}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await mongoClient.close();
      process.exit(0);
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

start().catch((error: unknown) => {
  console.error(describeFatalError(error, 'Échec du démarrage.'));
  process.exitCode = 1;
});
