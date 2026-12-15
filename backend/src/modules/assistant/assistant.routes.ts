import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication } from '../../middleware/auth.js';
import { validateBody } from '../../shared/http.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import type { AlertsStore } from '../alerts/alerts.types.js';
import type { EventsStore } from '../events/events.types.js';
import { ASSISTANT_SYSTEM_INSTRUCTION, buildAlertContext } from './assistant.context.js';
import { AssistantError, type AssistantFailureReason, type AssistantModelClient } from './gemini.client.js';

/** Mission ASSIST-01 : limites d'usage, par utilisateur connecté. */
export const ASSISTANT_REQUESTS_PER_WINDOW = 20;
export const ASSISTANT_WINDOW_MS = 10 * 60 * 1000;
export const ASSISTANT_MAX_TURNS = 20;
// Le corps JSON de toute l'API est limité à 16 Ko (app.ts) : même entièrement accentuée, une
// conversation de 6 000 caractères reste en dessous. L'interface n'envoie que les derniers échanges.
export const ASSISTANT_MAX_MESSAGE_CHARS = 2000;
export const ASSISTANT_MAX_TOTAL_CHARS = 6000;

const turnSchema = z.object({
  role: z.enum(['user', 'model']),
  text: z.string().trim().min(1).max(ASSISTANT_MAX_MESSAGE_CHARS),
}).strict();

export const assistantChatSchema = z.object({
  messages: z.array(turnSchema).min(1).max(ASSISTANT_MAX_TURNS)
    .refine((turns) => turns[turns.length - 1]?.role === 'user', 'Le dernier message doit venir de l’utilisateur.')
    .refine((turns) => turns.reduce((sum, turn) => sum + turn.text.length, 0) <= ASSISTANT_MAX_TOTAL_CHARS, 'Conversation trop longue.'),
  alertId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
}).strict();

const failures: Record<AssistantFailureReason, { status: number; code: string; message: string }> = {
  unavailable: { status: 502, code: 'ASSISTANT_UNAVAILABLE', message: 'L’assistant ne répond pas pour le moment. Réessayez dans un instant.' },
  rejected_key: { status: 502, code: 'ASSISTANT_CONFIGURATION', message: 'Le service Gemini a refusé la requête : la clé ou le modèle configuré est à vérifier par l’administrateur.' },
  quota: { status: 429, code: 'ASSISTANT_QUOTA', message: 'Le quota du service Gemini est atteint. Réessayez plus tard.' },
  blocked: { status: 422, code: 'ASSISTANT_BLOCKED', message: 'Gemini a refusé de répondre à ce message. Reformulez votre question.' },
  empty: { status: 502, code: 'ASSISTANT_EMPTY', message: 'L’assistant n’a renvoyé aucune réponse. Réessayez.' },
};

type Options = {
  users: UserStore;
  alerts: AlertsStore;
  events: EventsStore;
  /** Absent : assistant désactivé (aucune clé configurée). */
  client?: AssistantModelClient;
};

export function createAssistantRouter({ users, alerts, events, client }: Options): Router {
  const router = Router();
  const authenticated = requireAuthentication(users);

  const limiter = rateLimit({
    windowMs: ASSISTANT_WINDOW_MS,
    limit: ASSISTANT_REQUESTS_PER_WINDOW,
    keyGenerator: (_req, res) => `user:${String(res.locals.currentUser?.id ?? 'unknown')}`,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => {
      logSecurityEvent('assistant.rate_limited', {
        level: 'warn',
        ...requestContext(req),
        ...(res.locals.currentUser ? { userId: res.locals.currentUser.id } : {}),
      });
      res.status(429).json({ error: { code: 'ASSISTANT_RATE_LIMITED', message: 'Trop de messages envoyés à l’assistant. Réessayez dans quelques minutes.' } });
    },
  });

  router.get('/', authenticated, (_req, res) => {
    res.status(200).json(client ? { available: true, model: client.model } : { available: false });
  });

  router.post('/chat', authenticated, limiter, validateBody(assistantChatSchema), async (req, res, next) => {
    if (!client) {
      res.status(503).json({ error: { code: 'ASSISTANT_DISABLED', message: 'L’assistant n’est pas configuré sur ce serveur.' } });
      return;
    }
    const body = req.body as z.infer<typeof assistantChatSchema>;
    const userId = res.locals.currentUser!.id;
    try {
      let system = ASSISTANT_SYSTEM_INSTRUCTION;
      if (body.alertId) {
        const alert = await alerts.findById(new ObjectId(body.alertId));
        if (!alert) {
          res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Alerte introuvable.' } });
          return;
        }
        const event = await events.findById(new ObjectId(alert.eventId));
        system = `${system}\n\n${buildAlertContext(alert, event)}`;
      }

      const reply = await client.generate({ system, turns: body.messages });
      // Journal : qui, combien, avec ou sans alerte. Jamais le contenu des messages.
      logSecurityEvent('assistant.chat', {
        level: 'info',
        ...requestContext(req),
        userId,
        ...(body.alertId ? { targetId: body.alertId } : {}),
        scope: body.alertId ? 'alert' : 'general',
      });
      res.status(200).json({ reply: reply.text, truncated: reply.truncated });
    } catch (error) {
      if (error instanceof AssistantError) {
        logSecurityEvent('assistant.failure', { level: 'warn', ...requestContext(req), userId, reason: error.reason });
        const failure = failures[error.reason];
        res.status(failure.status).json({ error: { code: failure.code, message: failure.message } });
        return;
      }
      next(error);
    }
  });

  return router;
}
