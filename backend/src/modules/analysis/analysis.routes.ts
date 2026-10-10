import { ObjectId } from 'mongodb';
import { Router } from 'express';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';
import type { EventsStore } from '../events/events.types.js';
import type { PredictionsStore } from '../predictions/predictions.types.js';
import { analysisRequestSchema } from './analysis.schemas.js';
import { MlApiClient, MlApiUnavailableError } from './ml-api.client.js';
import type { AnalysisPredictionClient } from './ml-api.client.js';

const preprocessingVersion = 'ai-soc-flow-v1';
const modelVersion = 'v1';

export function createAnalysisRouter(
  users: UserStore,
  events: EventsStore,
  predictions: PredictionsStore,
  predictionClient: AnalysisPredictionClient = new MlApiClient(),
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
          if (error instanceof MlApiUnavailableError) {
            res.status(503).json({
              error: { code: 'ML_SERVICE_UNAVAILABLE', message: 'Le service ML est indisponible ou sa réponse est invalide.' },
            });
            return;
          }
          throw error;
        }

        const currentUserId = res.locals.currentUser?.id;
        if (!currentUserId) {
          res.status(401).json({
            error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
          });
          return;
        }

        try {
          const prediction = await predictions.create({
            eventId: new ObjectId(event.id),
            importId: new ObjectId(event.importId),
            model: result.model,
            modelVersion,
            preprocessingVersion,
            result: result.prediction,
            createdAt: new Date(),
            triggeredBy: new ObjectId(currentUserId),
          });
          res.status(201).json({ prediction });
        } catch (error) {
          console.error(`Échec de persistance d’une prédiction pour l’événement ${event.id}.`);
          res.status(500).json({
            error: {
              code: 'PREDICTION_PERSISTENCE_FAILED',
              message: 'L’analyse ML a réussi, mais la prédiction n’a pas pu être enregistrée.',
            },
          });
        }
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
