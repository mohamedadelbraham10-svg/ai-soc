import { ObjectId } from 'mongodb';
import { Router } from 'express';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';
import type { EventsStore } from '../events/events.types.js';
import type { PredictionsStore } from '../predictions/predictions.types.js';
import {
  addAlertCommentSchema,
  alertIdParamSchema,
  alertsListQuerySchema,
  assignAlertSchema,
  reopenAlertSchema,
  updateAlertStatusSchema,
} from './alerts.schemas.js';
import { AlertWorkflowError, type AlertsStore } from './alerts.types.js';

export function createAlertsRouter(
  alerts: AlertsStore,
  users: UserStore,
  events: EventsStore,
  predictions: PredictionsStore,
) {
  const router = Router();

  router.get('/', requireAuthentication(users), async (req, res, next) => {
    const parsed = alertsListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: { code: 'INVALID_QUERY', message: 'Les filtres ou la pagination des alertes sont invalides.' },
      });
      return;
    }

    try {
      const { page, limit, ...filters } = parsed.data;
      const { assignedTo, ...otherFilters } = filters;
      res.status(200).json({
        ...(await alerts.list({
          page,
          limit,
          filters: {
            ...otherFilters,
            ...(assignedTo === undefined ? {} : { assignedTo: new ObjectId(assignedTo) }),
          },
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/stats', requireAuthentication(users), async (_req, res, next) => {
    try {
      res.status(200).json({ stats: await alerts.getStats() });
    } catch (error) {
      next(error);
    }
  });

  router.get('/assignees', requireAuthentication(users), async (_req, res, next) => {
    try {
      res.status(200).json({ assignees: await alerts.listAssignees() });
    } catch (error) {
      next(error);
    }
  });

  router.get('/:alertId/history', requireAuthentication(users), async (req, res, next) => {
    const params = alertIdParamSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({
        error: { code: 'INVALID_ALERT_ID', message: 'L’identifiant de l’alerte est invalide.' },
      });
      return;
    }

    try {
      const history = await alerts.getHistory(new ObjectId(params.data.alertId));
      if (!history) {
        res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
        return;
      }
      res.status(200).json({ history });
    } catch (error) {
      next(error);
    }
  });

  router.patch(
    '/:alertId/status',
    requireAuthentication(users),
    requireRole('admin', 'analyst'),
    async (req, res, next) => {
      const params = alertIdParamSchema.safeParse(req.params);
      const body = updateAlertStatusSchema.safeParse(req.body);
      if (!params.success || !body.success) {
        res.status(400).json({
          error: { code: 'INVALID_ALERT_UPDATE', message: 'Le statut ou le commentaire est invalide.' },
        });
        return;
      }

      try {
        const updated = await alerts.updateStatus({
          id: new ObjectId(params.data.alertId),
          status: body.data.status,
          changedBy: new ObjectId(res.locals.currentUser!.id),
          changedByName: res.locals.currentUser!.displayName,
          ...(body.data.comment === undefined ? {} : { comment: body.data.comment }),
          ...(body.data.justification === undefined ? {} : { justification: body.data.justification }),
        });
        if (!updated) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        res.status(200).json({ alert: updated });
      } catch (error) {
        if (!sendWorkflowError(res, error)) next(error);
      }
    },
  );

  router.patch(
    '/:alertId/assignment',
    requireAuthentication(users),
    requireRole('admin', 'analyst'),
    async (req, res, next) => {
      const params = alertIdParamSchema.safeParse(req.params);
      const body = assignAlertSchema.safeParse(req.body);
      if (!params.success || !body.success) {
        res.status(400).json({
          error: { code: 'INVALID_ALERT_ASSIGNMENT', message: 'L’affectation ou le commentaire est invalide.' },
        });
        return;
      }

      try {
        const assigneeId = body.data.analystId === null ? null : new ObjectId(body.data.analystId);
        const updated = await alerts.assign({
          id: new ObjectId(params.data.alertId),
          assignedTo: assigneeId,
          changedBy: new ObjectId(res.locals.currentUser!.id),
          changedByName: res.locals.currentUser!.displayName,
        });
        if (!updated) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        res.status(200).json({ alert: updated });
      } catch (error) {
        if (!sendWorkflowError(res, error)) next(error);
      }
    },
  );

  router.post(
    '/:alertId/comments',
    requireAuthentication(users),
    requireRole('admin', 'analyst'),
    async (req, res, next) => {
      const params = alertIdParamSchema.safeParse(req.params);
      const body = addAlertCommentSchema.safeParse(req.body);
      if (!params.success || !body.success) {
        res.status(400).json({
          error: { code: 'INVALID_ALERT_COMMENT', message: 'Le commentaire est obligatoire et limité à 2000 caractères.' },
        });
        return;
      }

      try {
        const comment = await alerts.addComment({
          id: new ObjectId(params.data.alertId),
          text: body.data.text,
          authorId: new ObjectId(res.locals.currentUser!.id),
          authorName: res.locals.currentUser!.displayName,
        });
        if (!comment) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        res.status(201).json({ alert: comment });
      } catch (error) {
        if (!sendWorkflowError(res, error)) next(error);
      }
    },
  );

  router.post(
    '/:alertId/reopen',
    requireAuthentication(users),
    requireRole('admin', 'analyst'),
    async (req, res, next) => {
      const params = alertIdParamSchema.safeParse(req.params);
      const body = reopenAlertSchema.safeParse(req.body);
      if (!params.success || !body.success) {
        res.status(400).json({
          error: { code: 'INVALID_ALERT_REOPEN', message: 'La demande de réouverture est invalide.' },
        });
        return;
      }

      try {
        const alert = await alerts.reopen({
          id: new ObjectId(params.data.alertId),
          changedBy: new ObjectId(res.locals.currentUser!.id),
          changedByName: res.locals.currentUser!.displayName,
        });
        if (!alert) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        res.status(200).json({ alert });
      } catch (error) {
        if (!sendWorkflowError(res, error)) next(error);
      }
    },
  );

  router.get('/:alertId', requireAuthentication(users), async (req, res, next) => {
    const params = alertIdParamSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({
        error: { code: 'INVALID_ALERT_ID', message: 'L’identifiant de l’alerte est invalide.' },
      });
      return;
    }

    try {
      const alert = await alerts.findById(new ObjectId(params.data.alertId));
      if (!alert) {
        res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
        return;
      }
      const [prediction, event] = await Promise.all([
        predictions.findById(new ObjectId(alert.predictionId)),
        events.findById(new ObjectId(alert.eventId)),
      ]);
      res.status(200).json({ alert, prediction, event });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

function sendWorkflowError(res: import('express').Response, error: unknown): boolean {
  if (!(error instanceof AlertWorkflowError)) return false;
  const messages = {
    INVALID_TRANSITION: 'Cette transition de statut n’est pas autorisée.',
    JUSTIFICATION_REQUIRED: 'Une justification est obligatoire pour résoudre directement une alerte ouverte.',
    ALERT_NOT_RESOLVED: 'Seule une alerte résolue peut être rouverte.',
    ALERT_RESOLVED: 'Cette alerte est résolue : rouvrez-la avant de la modifier ou de la commenter.',
    NO_CHANGE: 'Cette alerte possède déjà cette affectation.',
    INVALID_ASSIGNEE: 'Le compte sélectionné n’est pas un analyste actif.',
  } as const;
  const status = error.code === 'JUSTIFICATION_REQUIRED' || error.code === 'INVALID_ASSIGNEE' ? 400 : 409;
  res.status(status).json({ error: { code: error.code, message: messages[error.code] } });
  return true;
}
