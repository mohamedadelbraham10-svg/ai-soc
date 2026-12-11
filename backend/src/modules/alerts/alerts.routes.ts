import { ObjectId } from 'mongodb';
import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { UserRole, UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';
import { logSecurityEvent, requestContext, type SecurityEventName } from '../../shared/security-log.js';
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
import { AlertWorkflowError, type AlertActorRole, type AlertMutation, type AlertsStore } from './alerts.types.js';

/** Mission 24C (M24A-07) : consultations de la liste par compte et par minute. */
export const ALERTS_LIST_REQUESTS_PER_MINUTE = 120;

/** Erreur MongoDB « MaxTimeMSExpired » (code 50) : la requête a dépassé ALERTS_LIST_MAX_TIME_MS. */
function isMaxTimeExpired(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 50;
}

export function createAlertsRouter(
  alerts: AlertsStore,
  users: UserStore,
  events: EventsStore,
  predictions: PredictionsStore,
) {
  const router = Router();
  // Mission 24C (M24A-07) : chaque consultation de la liste peut lire toute la collection
  // (recherche) et compte les résultats. Limite par compte authentifié, largement au-dessus d'un
  // usage normal de l'interface (un appel par changement de page ou de filtre).
  const listRateLimit = rateLimit({
    windowMs: 60 * 1000,
    limit: ALERTS_LIST_REQUESTS_PER_MINUTE,
    keyGenerator: (_req, res) => `user:${String(res.locals.currentUser?.id ?? 'unknown')}`,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: { code: 'ALERTS_RATE_LIMITED', message: 'Trop de consultations des alertes. Réessaie dans une minute.' } },
    handler: (req, res, _next, options) => {
      logSecurityEvent('alerts.rate_limited', {
        level: 'warn',
        ...requestContext(req),
        ...(res.locals.currentUser ? { userId: res.locals.currentUser.id } : {}),
      });
      res.status(options.statusCode).json(options.message);
    },
  });

  router.get('/', requireAuthentication(users), listRateLimit, async (req, res, next) => {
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
      if (isMaxTimeExpired(error)) {
        res.status(503).json({
          error: { code: 'ALERTS_QUERY_TIMEOUT', message: 'La recherche a pris trop de temps : affine les filtres.' },
        });
        return;
      }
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
          actorRole: alertActorRole(res.locals.currentUser!.role),
          ...(body.data.comment === undefined ? {} : { comment: body.data.comment }),
          ...(body.data.justification === undefined ? {} : { justification: body.data.justification }),
        });
        if (!updated) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        logAlertChange(req, res, 'alerts.status_changed', params.data.alertId, updated);
        res.status(200).json({ alert: updated.alert });
      } catch (error) {
        if (!sendWorkflowError(req, res, error, 'status', params.data.alertId)) next(error);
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
          actorRole: alertActorRole(res.locals.currentUser!.role),
        });
        if (!updated) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        logAlertChange(req, res, 'alerts.assignment_changed', params.data.alertId, updated);
        res.status(200).json({ alert: updated.alert });
      } catch (error) {
        if (!sendWorkflowError(req, res, error, 'assignment', params.data.alertId)) next(error);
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
          actorRole: alertActorRole(res.locals.currentUser!.role),
        });
        if (!comment) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        // Le texte du commentaire n'est pas recopié dans le journal (il reste dans l'historique).
        logAlertChange(req, res, 'alerts.commented', params.data.alertId, comment);
        res.status(201).json({ alert: comment.alert });
      } catch (error) {
        if (!sendWorkflowError(req, res, error, 'comment', params.data.alertId)) next(error);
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
          actorRole: alertActorRole(res.locals.currentUser!.role),
        });
        if (!alert) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        logAlertChange(req, res, 'alerts.reopened', params.data.alertId, alert);
        res.status(200).json({ alert: alert.alert });
      } catch (error) {
        if (!sendWorkflowError(req, res, error, 'reopen', params.data.alertId)) next(error);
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

/** Rôles admis par requireRole('admin', 'analyst') ; tout autre rôle est une erreur de câblage. */
function alertActorRole(role: UserRole): AlertActorRole {
  if (role === 'admin' || role === 'analyst') return role;
  throw new Error('Rôle non autorisé à modifier une alerte.');
}

type AlertOperation = 'status' | 'assignment' | 'comment' | 'reopen';

/** Mission 24 (V-04) : chaque modification d'alerte réussie est journalisée, avec l'état précédent. */
function logAlertChange(
  req: Request,
  res: Response,
  event: Extract<SecurityEventName, `alerts.${string}`>,
  alertId: string,
  mutation: AlertMutation,
): void {
  const actor = res.locals.currentUser!;
  logSecurityEvent(event, {
    level: 'info',
    ...requestContext(req),
    actorId: actor.id,
    role: actor.role,
    targetId: alertId,
    previousAlertStatus: mutation.previousStatus,
    alertStatus: mutation.alert.status,
    previousAssigneeId: mutation.previousAssigneeId,
    assigneeId: mutation.alert.assignedTo,
  });
}

function sendWorkflowError(
  req: Request,
  res: Response,
  error: unknown,
  operation: AlertOperation,
  alertId: string,
): boolean {
  if (!(error instanceof AlertWorkflowError)) return false;
  const forbidden = error.code === 'ALERT_ASSIGNED_TO_OTHER' || error.code === 'ASSIGNMENT_FORBIDDEN';
  if (forbidden) {
    // Mission 24 (V-04) : tentative de modifier l'alerte d'un autre analyste, journalisée.
    logSecurityEvent('alerts.modification_refused', {
      level: 'warn',
      ...requestContext(req),
      actorId: res.locals.currentUser?.id,
      role: res.locals.currentUser?.role,
      targetId: alertId,
      operation,
      reason: error.code,
    });
  }
  const messages = {
    INVALID_TRANSITION: 'Cette transition de statut n’est pas autorisée.',
    JUSTIFICATION_REQUIRED: 'Une justification est obligatoire pour résoudre directement une alerte ouverte.',
    ALERT_NOT_RESOLVED: 'Seule une alerte résolue peut être rouverte.',
    ALERT_RESOLVED: 'Cette alerte est résolue : rouvrez-la avant de la modifier ou de la commenter.',
    NO_CHANGE: 'Cette alerte possède déjà cette affectation.',
    INVALID_ASSIGNEE: 'Le compte sélectionné n’est pas un analyste actif.',
    ALERT_ASSIGNED_TO_OTHER: 'Cette alerte est affectée à un autre analyste : seuls cet analyste et les administrateurs peuvent en modifier le statut, l’affectation ou la rouvrir.',
    ASSIGNMENT_FORBIDDEN: 'Un analyste ne peut affecter une alerte qu’à lui-même ; la réaffectation à un autre analyste est réservée aux administrateurs.',
  } as const;
  const status = forbidden
    ? 403
    : error.code === 'JUSTIFICATION_REQUIRED' || error.code === 'INVALID_ASSIGNEE' ? 400 : 409;
  res.status(status).json({ error: { code: error.code, message: messages[error.code] } });
  return true;
}
