import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Db, MongoClient } from 'mongodb';
import type { Store } from 'express-session';
import type { AppConfig } from './config/env.js';
import type { UserStore } from './db/users.js';
import { requireAuthentication } from './middleware/auth.js';
import { createSessionMiddleware, enforceSessionLifetime } from './middleware/session.js';
import { noStore, requireSameOrigin } from './middleware/security.js';
import { createAdminRouter } from './modules/admin/admin.routes.js';
import type { AccountMailer } from './modules/auth/account.mail.js';
import { AccountRequestRepository, type AccountRequestStore } from './modules/auth/account.repository.js';
import { AccountService } from './modules/auth/account.service.js';
import { GoogleClient } from './modules/auth/google.client.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { BrevoMailer } from './modules/auth/brevo.mailer.js';
import { SmtpOtpMailer, type OtpMailer } from './modules/auth/otp.mailer.js';
import { OtpRepository, type OtpStore } from './modules/auth/otp.repository.js';
import { OtpService } from './modules/auth/otp.service.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createEventsRouter } from './modules/events/events.routes.js';
import { EventsRepository } from './modules/events/events.repository.js';
import type { EventsStore } from './modules/events/events.types.js';
import { createImportsRouter } from './modules/imports/imports.routes.js';
import { ImportsRepository } from './modules/imports/imports.repository.js';
import { createAnalysisRouter } from './modules/analysis/analysis.routes.js';
import { MlApiClient, type AnalysisPredictionClient } from './modules/analysis/ml-api.client.js';
import { AnalysisReservationsRepository } from './modules/analysis/analysis-reservations.repository.js';
import type { AnalysisReservationsStore } from './modules/analysis/analysis-reservations.types.js';
import { PredictionsRepository } from './modules/predictions/predictions.repository.js';
import { createPredictionsRouter } from './modules/predictions/predictions.routes.js';
import type { PredictionsStore } from './modules/predictions/predictions.types.js';
import { DashboardRepository } from './modules/dashboard/dashboard.repository.js';
import { createDashboardRouter } from './modules/dashboard/dashboard.routes.js';
import type { DashboardSummaryStore } from './modules/dashboard/dashboard.types.js';
import { AlertsRepository } from './modules/alerts/alerts.repository.js';
import { createAlertsRouter } from './modules/alerts/alerts.routes.js';
import { createAssistantRouter } from './modules/assistant/assistant.routes.js';
import { GeminiClient, type AssistantModelClient } from './modules/assistant/gemini.client.js';
import type { AlertsStore } from './modules/alerts/alerts.types.js';
import { errorHandler, notFoundHandler } from './shared/http.js';

export type AppDependencies = {
  db: Db;
  imports?: ImportsRepository;
  events?: EventsStore;
  predictions?: PredictionsStore;
  analysisReservations?: AnalysisReservationsStore;
  dashboard?: DashboardSummaryStore;
  alerts?: AlertsStore;
  mongoClient?: MongoClient;
  users: UserStore;
  sessionStore?: Store;
  config: AppConfig;
  analysisClient?: AnalysisPredictionClient;
  loginLimit?: number;
  accountLoginLimit?: number;
  sessionMaxAgeMs?: number;
  /** Durée maximale absolue d'une session (Mission 24C, M24A-05) ; 8 heures par défaut. */
  sessionAbsoluteMaxAgeMs?: number;
  /** Mission AUTH-01 : utilisés seulement si config.authOtp est défini. */
  otpStore?: OtpStore;
  otpMailer?: OtpMailer;
  otpNow?: () => Date;
  /** Mission AUTH-03 : mêmes conditions. */
  accountStore?: AccountRequestStore;
  accountMailer?: AccountMailer;
  /** Mission ASSIST-01 : client de l'assistant (tests) ; sinon créé depuis config.gemini. */
  assistantClient?: AssistantModelClient;
};

export function createApp({
  db,
  imports,
  events,
  predictions,
  analysisReservations,
  dashboard,
  alerts,
  mongoClient,
  users,
  sessionStore,
  config,
  analysisClient,
  loginLimit,
  accountLoginLimit,
  sessionMaxAgeMs,
  sessionAbsoluteMaxAgeMs,
  otpStore,
  otpMailer,
  otpNow,
  accountStore,
  accountMailer,
  assistantClient,
}: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  // Mission 24C (M24A-01, M24A-03) : réglage toujours explicite. Avec « loopback », Express ne
  // lit X-Forwarded-For / X-Forwarded-Proto que si la connexion vient d'un proxy local ; sinon
  // ces en-têtes, fournis par le client, sont ignorés.
  // Mission DEPLOY-01 : en mode hébergé, un nombre exact de proxys (Vercel puis Render) ; Express
  // retient alors l'adresse située juste avant eux dans X-Forwarded-For.
  app.set('trust proxy', typeof config.trustProxy === 'number' || config.trustProxy === 'loopback' ? config.trustProxy : false);
  app.use(helmet());
  app.use(express.json({ limit: '16kb', type: 'application/json' }));
  app.use(createSessionMiddleware(mongoClient, config, sessionMaxAgeMs, sessionStore));
  app.use(enforceSessionLifetime(sessionAbsoluteMaxAgeMs, config.authOtp !== undefined));

  const api = express.Router();
  api.use(noStore);
  const eventStore = events ?? new EventsRepository(db);
  const predictionStore = predictions ?? new PredictionsRepository(db);
  const analysisReservationStore = analysisReservations ?? new AnalysisReservationsRepository(db);
  const dashboardStore = dashboard ?? new DashboardRepository(db);
  const alertStore = alerts ?? new AlertsRepository(db);
  const importStore = imports ?? new ImportsRepository(db);
  api.use('/health', createHealthRouter(db));
  api.use(requireSameOrigin(config.frontendOrigin));
  let otp: OtpService | undefined;
  let account: AccountService | undefined;
  let mailer: AccountMailer | undefined;
  if (config.authOtp) {
    const { hmacKey } = config.authOtp;
    const limits = otpStore ?? new OtpRepository(db);
    // Mission DEPLOY-01 : Brevo (HTTPS) en mode hébergé, SMTP sinon.
    const defaultMailer = config.authOtp.brevo ? new BrevoMailer(config.authOtp.brevo) : new SmtpOtpMailer(config.authOtp.smtp);
    mailer = accountMailer ?? defaultMailer;
    const clock = otpNow ? { now: otpNow } : {};
    otp = new OtpService({ users, store: limits, mailer: otpMailer ?? defaultMailer, hmacKey, ...clock });
    account = new AccountService({
      users,
      store: accountStore ?? new AccountRequestRepository(db),
      limits,
      mailer,
      hmacKey,
      frontendOrigin: config.frontendOrigin,
      ...clock,
    });
  }
  // Mission AUTH-02 : Google revient sur l'origine du frontend, qui relaie /api vers ce serveur ; le
  // cookie de session (SameSite=Lax) accompagne cette navigation.
  const google = config.google
    ? new GoogleClient(config.google, `${config.frontendOrigin}/api/v1/auth/google/callback`, otpNow)
    : undefined;
  api.use('/auth', createAuthRouter({
    users, isProduction: config.isProduction, loginLimit, accountLoginLimit, otp, account, google, mailer,
    frontendOrigin: config.frontendOrigin, ...(otpNow ? { now: otpNow } : {}),
  }));
  api.use('/admin', createAdminRouter(users));
  api.use('/imports', createImportsRouter(importStore, users));
  api.use('/events', createEventsRouter(eventStore, users));
  api.use('/analysis', createAnalysisRouter(
    users,
    eventStore,
    predictionStore,
    analysisReservationStore,
    analysisClient ?? new MlApiClient(fetch, config.mlApiBaseUrl, {
      ...(config.mlSharedSecret ? { sharedSecret: config.mlSharedSecret } : {}),
      ...(config.mlExpectedModelSha256 ? { expectedModelSha256: config.mlExpectedModelSha256 } : {}),
    }),
    alertStore,
    importStore,
  ));
  api.use('/predictions', createPredictionsRouter(predictionStore, users));
  api.use('/dashboard', createDashboardRouter(dashboardStore, users));
  api.use('/alerts', createAlertsRouter(alertStore, users, eventStore, predictionStore));
  const assistant = assistantClient ?? (config.gemini ? new GeminiClient(config.gemini) : undefined);
  api.use('/assistant', createAssistantRouter({ users, alerts: alertStore, events: eventStore, ...(assistant ? { client: assistant } : {}) }));

  if (config.nodeEnv !== 'production') {
    api.get('/test/protected', requireAuthentication(users), (_req, res) => {
      res.status(200).json({ ok: true, user: res.locals.currentUser });
    });
  }

  app.use('/api/v1', api);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
