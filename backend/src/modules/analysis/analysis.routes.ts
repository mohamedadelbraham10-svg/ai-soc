import { ObjectId } from 'mongodb';
import { Router } from 'express';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';
import type { EventsStore } from '../events/events.types.js';
import type { PredictionDto, PredictionsStore } from '../predictions/predictions.types.js';
import type { AlertsStore } from '../alerts/alerts.types.js';
import type { AnalysisReservationsStore, PublishedAnalysisResult } from './analysis-reservations.types.js';
import { analysisRequestSchema } from './analysis.schemas.js';
import { MlApiClient, MlApiUnavailableError } from './ml-api.client.js';
import type { AnalysisPredictionClient } from './ml-api.client.js';

const preprocessingVersion = 'ai-soc-flow-v1';
const modelVersion = 'v1';

export function createAnalysisRouter(
  users: UserStore,
  events: EventsStore,
  predictions: PredictionsStore,
  analysisReservations: AnalysisReservationsStore,
  predictionClient: AnalysisPredictionClient = new MlApiClient(),
  alerts?: AlertsStore,
) {
  const router = Router();

  router.post(
    '/',
    requireAuthentication(users),
    requireRole('admin', 'analyst'),
    async (req, res, next) => {
      const parsed = analysisRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: { code: 'INVALID_ANALYSIS_REQUEST', message: 'Un identifiant d’événement valide est requis.' },
        });
        return;
      }

      try {
        const event = await events.findById(new ObjectId(parsed.data.eventId));
        if (!event) {
          res.status(404).json({
            error: { code: 'EVENT_NOT_FOUND', message: 'Événement introuvable.' },
          });
          return;
        }
        if (event.kind !== 'network_flow' || event.profile !== 'network-flow-v1') {
          res.status(422).json({
            error: { code: 'EVENT_NOT_ANALYZABLE', message: 'Seuls les flux réseau peuvent être analysés.' },
          });
          return;
        }

        const currentUser = res.locals.currentUser;
        const currentUserId = currentUser?.id;
        if (!currentUserId || !currentUser) {
          res.status(401).json({
            error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
          });
          return;
        }

        const eventId = new ObjectId(event.id);
        const existing = await predictions.findLatestByEventId(eventId);
        if (existing) {
          const reservation = await analysisReservations.find(eventId);
          if (reservation?.publishedResult) {
            if (!matchesPublishedResult(existing, reservation.publishedResult)) {
              res.status(500).json({
                error: {
                  code: 'PREDICTION_RESULT_MISMATCH',
                  message: 'La prédiction persistée ne correspond pas au résultat publié.',
                },
              });
              return;
            }
            if (!await analysisReservations.reconcileMaterialized(
              eventId,
              reservation.generation,
              reservation.publishedResult,
            )) {
              sendInProgress();
              return;
            }
          }
          await respondWithPrediction(existing, currentUser.displayName, 200);
          return;
        }

        const claim = await analysisReservations.acquire(eventId);
        if (!claim.acquired) {
          if (claim.status === 'completed' && claim.publishedResult) {
            try {
              const stored = await materializePublishedResult(claim.publishedResult);
              await respondWithPrediction(stored.prediction, currentUser.displayName, stored.created ? 201 : 200);
            } catch (error) {
              await reportMaterializationFailure(eventId, error);
            }
            return;
          }
          if (claim.status === 'completed') {
            res.status(500).json({
              error: {
                code: 'ANALYSIS_STATE_INCONSISTENT',
                message: 'Le traitement est terminé, mais sa prédiction est introuvable.',
              },
            });
            return;
          }
          res.set('Retry-After', '1').status(409).json({
            error: {
              code: 'ANALYSIS_IN_PROGRESS',
              message: 'Une analyse de cet événement est déjà en cours. Réessayez dans un instant.',
            },
          });
          return;
        }

        const { leaseToken } = claim;
        const { generation } = claim;
        let heartbeatBusy = false;
        let leaseLost = false;
        let heartbeatError: unknown;
        const heartbeat = setInterval(() => {
          if (heartbeatBusy) return;
          heartbeatBusy = true;
          void analysisReservations.renew(eventId, leaseToken, generation)
            .then((renewed) => { if (!renewed) leaseLost = true; })
            .catch((error: unknown) => { heartbeatError = error; })
            .finally(() => { heartbeatBusy = false; });
        }, 20_000);
        heartbeat.unref();

        try {
          const racedPrediction = await predictions.findLatestByEventId(eventId);
          if (racedPrediction) {
            const reservation = await analysisReservations.find(eventId);
            if (reservation?.publishedResult) {
              if (!matchesPublishedResult(racedPrediction, reservation.publishedResult)) {
                res.status(500).json({
                  error: {
                    code: 'PREDICTION_RESULT_MISMATCH',
                    message: 'La prédiction persistée ne correspond pas au résultat publié.',
                  },
                });
                return;
              }
            }
            if (!await analysisReservations.complete(eventId, leaseToken, generation)) {
              sendInProgress();
              return;
            }
            await respondWithPrediction(racedPrediction, currentUser.displayName, 200);
            return;
          }

          let publishedResult = claim.publishedResult;
          if (!publishedResult) {
            let result;
            try {
              result = await predictionClient.predict({
                contract: 'ai-soc-flow-v1',
                features: {
                  source_port: event.source?.port ?? null,
                  destination_port: event.destination?.port ?? null,
                  bytes: event.flow?.bytes ?? null,
                  packets: event.flow?.packets ?? null,
                  duration_ms: event.flow?.durationMs ?? null,
                  protocol: event.protocol ?? null,
                },
              });
            } catch (error) {
              if (!await analysisReservations.fail(eventId, leaseToken, generation)) {
                sendInProgress();
                return;
              }
              if (error instanceof MlApiUnavailableError) {
                res.status(503).json({
                  error: { code: 'ML_SERVICE_UNAVAILABLE', message: 'Le service ML est indisponible ou sa réponse est invalide.' },
                });
                return;
              }
              throw error;
            }

            publishedResult = await analysisReservations.publish(eventId, leaseToken, generation, {
              eventId,
              importId: new ObjectId(event.importId),
              model: result.model,
              modelVersion,
              preprocessingVersion,
              result: result.prediction,
              createdAt: new Date(),
              triggeredBy: new ObjectId(currentUserId),
            });
            if (!publishedResult) {
              sendInProgress();
              return;
            }
          }

          if (heartbeatError) throw heartbeatError;
          if (leaseLost || !(await analysisReservations.renew(eventId, leaseToken, generation))) {
            sendInProgress();
            return;
          }

          let stored: Awaited<ReturnType<PredictionsStore['createIdempotently']>>;
          try {
            stored = await materializePublishedResult(publishedResult);
          } catch (error) {
            await reportMaterializationFailure(eventId, error, leaseToken, generation);
            return;
          }

          if (!await analysisReservations.complete(eventId, leaseToken, generation)) {
            sendInProgress();
            return;
          }
          await respondWithPrediction(stored.prediction, currentUser.displayName, stored.created ? 201 : 200);
        } finally {
          clearInterval(heartbeat);
        }
      } catch (error) {
        next(error);
      }

      function sendInProgress(): void {
        res.set('Retry-After', '1').status(409).json({
          error: {
            code: 'ANALYSIS_IN_PROGRESS',
            message: 'Une analyse de cet événement est déjà en cours. Réessayez dans un instant.',
          },
        });
      }

      async function materializePublishedResult(
        publishedResult: PublishedAnalysisResult,
      ): Promise<Awaited<ReturnType<PredictionsStore['createIdempotently']>>> {
        const stored = await predictions.createIdempotently(publishedResult);
        if (!matchesPublishedResult(stored.prediction, publishedResult)) {
          throw new PublishedPredictionMismatchError();
        }
        return stored;
      }

      async function reportMaterializationFailure(
        eventId: ObjectId,
        error: unknown,
        leaseToken?: string,
        generation?: number,
      ): Promise<void> {
        if (leaseToken && generation !== undefined) {
          await analysisReservations.fail(eventId, leaseToken, generation);
        }
        if (error instanceof PublishedPredictionMismatchError) {
          console.error(`La prédiction matérialisée ne correspond pas au résultat publié pour l’événement ${eventId.toHexString()}.`);
          res.status(500).json({
            error: {
              code: 'PREDICTION_RESULT_MISMATCH',
              message: 'La prédiction existante ne correspond pas au résultat ML publié; aucune donnée n’a été remplacée.',
            },
          });
          return;
        }
        console.error(`Échec de matérialisation d’une prédiction pour l’événement ${eventId.toHexString()}.`);
        res.status(500).json({
          error: {
            code: 'PREDICTION_PERSISTENCE_FAILED',
            message: 'Le résultat ML a été publié, mais la prédiction n’a pas pu être enregistrée. Réessayez; aucune nouvelle inférence ne sera lancée.',
          },
        });
      }

      async function respondWithPrediction(
        prediction: PredictionDto,
        requestedByName: string,
        status: 200 | 201,
      ): Promise<void> {
        const alert = await ensurePredictionAlert(prediction, requestedByName, users, alerts);
        if (alert.failed) {
          res.status(500).json({
            error: {
              code: 'ALERT_CREATION_FAILED',
              message: 'La prédiction est enregistrée, mais son alerte n’a pas pu être créée. Réessayez la même analyse.',
            },
          });
          return;
        }

        res.status(status).json({ prediction, alert: alert.value });
      }

      async function ensurePredictionAlert(
        prediction: PredictionDto,
        requestedByName: string,
        users: UserStore,
        alerts?: AlertsStore,
      ): Promise<{ value: Awaited<ReturnType<NonNullable<AlertsStore>['createFromPrediction']>>; failed: boolean }> {
        if (!prediction.result.anomaly || !alerts) return { value: null, failed: false };
        try {
          const triggeredBy = new ObjectId(prediction.triggeredBy);
          const triggerUser = await users.findById(prediction.triggeredBy);
          return {
            value: await alerts.createFromPrediction({
              id: new ObjectId(prediction.id),
              eventId: new ObjectId(prediction.eventId),
              triggeredBy,
              triggeredByName: triggerUser?.displayName ?? requestedByName,
              anomaly: prediction.result.anomaly,
              score: prediction.result.score,
              threshold: prediction.result.threshold,
              createdAt: new Date(prediction.createdAt),
            }),
            failed: false,
          };
        } catch (error) {
          console.error(`Échec de création de l’alerte pour la prédiction ${prediction.id}.`);
          return { value: null, failed: true };
        }
      }
    },
  );

  return router;
}

class PublishedPredictionMismatchError extends Error {
  constructor() {
    super('La prédiction ne correspond pas au résultat ML publié.');
    this.name = 'PublishedPredictionMismatchError';
  }
}

function matchesPublishedResult(
  prediction: PredictionDto,
  publishedResult: PublishedAnalysisResult,
): boolean {
  return prediction.eventId === publishedResult.eventId.toHexString()
    && prediction.importId === publishedResult.importId.toHexString()
    && prediction.model === publishedResult.model
    && prediction.modelVersion === publishedResult.modelVersion
    && prediction.preprocessingVersion === publishedResult.preprocessingVersion
    && prediction.result.anomaly === publishedResult.result.anomaly
    && prediction.result.score === publishedResult.result.score
    && prediction.result.threshold === publishedResult.result.threshold
    && new Date(prediction.createdAt).getTime() === publishedResult.createdAt.getTime()
    && prediction.triggeredBy === publishedResult.triggeredBy.toHexString();
}
