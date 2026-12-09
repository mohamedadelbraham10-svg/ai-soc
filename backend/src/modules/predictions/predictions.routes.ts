import { Router } from 'express';
import { ObjectId } from 'mongodb';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import { predictionIdParamSchema, predictionsListQuerySchema } from './predictions.schemas.js';
import { PredictionsService } from './predictions.service.js';
import type { PredictionsStore } from './predictions.types.js';

export function createPredictionsRouter(predictions: PredictionsStore, users: UserStore) {
  const router = Router();
  const service = new PredictionsService(predictions);

  router.get('/', requireAuthentication(users), async (req, res, next) => {
    const query = predictionsListQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({
        error: { code: 'INVALID_QUERY', message: 'Les filtres ou la pagination sont invalides.' },
      });
      return;
    }

    try {
      res.status(200).json(await service.list(query.data));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:predictionId', requireAuthentication(users), async (req, res, next) => {
    const params = predictionIdParamSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({
        error: { code: 'INVALID_PREDICTION_ID', message: 'L’identifiant de la prédiction est invalide.' },
      });
      return;
    }

    try {
      const prediction = await service.findById(params.data.predictionId);
      if (!prediction) {
        res.status(404).json({
          error: { code: 'PREDICTION_NOT_FOUND', message: 'Prédiction introuvable.' },
        });
        return;
      }
      res.status(200).json({ prediction });
    } catch (error) {
      next(error);
    }
  });

  router.delete(
    '/:predictionId',
    requireAuthentication(users),
    requireRole('admin'),
    async (req, res, next) => {
      const params = predictionIdParamSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({
          error: { code: 'INVALID_PREDICTION_ID', message: 'L’identifiant de la prédiction est invalide.' },
        });
        return;
      }

      try {
        const deletedById = res.locals.currentUser?.id;
        if (!deletedById) {
          res.status(401).json({
            error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
          });
          return;
        }
        const deleted = await predictions.softDelete(
          new ObjectId(params.data.predictionId),
          new ObjectId(deletedById),
        );
        if (!deleted) {
          res.status(404).json({
            error: { code: 'PREDICTION_NOT_FOUND', message: 'Prédiction introuvable.' },
          });
          return;
        }
        // Mission 24C (M24A-08) : suppression d'une donnée d'analyse, journalisée.
        logSecurityEvent('predictions.deleted', {
          level: 'warn', ...requestContext(req), actorId: deletedById, targetId: params.data.predictionId,
        });
        res.status(200).json({ prediction: deleted, deleted: true });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
