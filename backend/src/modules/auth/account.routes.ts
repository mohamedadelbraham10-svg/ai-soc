// Mission AUTH-03 — changement d'adresse e-mail (utilisateur connecté) et mot de passe oublié
// (visiteur). Sans messagerie configurée (AI_SOC_AUTH_OTP), seuls les GET répondent, avec
// `available: false`.
import { createHash } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { normalizeEmail, type UserDocument, type UserStore } from '../../db/users.js';
import { requireAuthentication } from '../../middleware/auth.js';
import { validateBody } from '../../shared/http.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import type { AccountService, Delivery } from './account.service.js';
import {
  emailChangeSchema, otpCodeSchema, passwordResetConfirmSchema, passwordResetRequestSchema,
  type EmailChangeInput, type OtpCodeInput, type PasswordResetConfirmInput, type PasswordResetRequestInput,
} from './auth.schemas.js';
import { verifyPassword } from './passwords.js';

/** Demandes et validations de réinitialisation, par adresse IP. Toutes les requêtes comptent. */
export const RESET_REQUESTS_PER_IP = 20;
export const RESET_IP_WINDOW_MS = 15 * 60 * 1000;
/** Messages de réinitialisation par adresse e-mail ; au-delà, la demande est ignorée sans le dire. */
export const RESET_REQUESTS_PER_EMAIL = 3;
export const RESET_EMAIL_WINDOW_MS = 60 * 60 * 1000;

type AccountRouterOptions = {
  account: AccountService | undefined;
  users: UserStore;
  requireSecureLogin: RequestHandler;
  /** Essais du mot de passe actuel : compteur commun avec le changement de mot de passe. */
  currentPasswordLimiter: RequestHandler;
  /** Remplace la session courante ; toutes les autres sont invalidées par le nouvel état du compte. */
  renewSession: (req: Request, user: UserDocument) => Promise<void>;
};

export function createAccountRouter({ account, users, requireSecureLogin, currentPasswordLimiter, renewSession }: AccountRouterOptions) {
  const router = Router();
  const authenticated = requireAuthentication(users);

  router.get('/email', authenticated, async (_req, res, next) => {
    try {
      const user = account ? await users.findById(res.locals.currentUser!.id) : null;
      const pending = account && user ? await account.emailChangeStatus(user._id) : null;
      res.status(200).json({ available: account !== undefined, pending });
    } catch (error) {
      next(error);
    }
  });
  router.get('/password-reset', (_req, res) => {
    res.status(200).json({ available: account !== undefined });
  });
  if (!account) return router;

  router.post('/email', authenticated, currentPasswordLimiter, validateBody(emailChangeSchema), async (req, res, next) => {
    try {
      const { currentPassword, newEmail } = req.body as EmailChangeInput;
      const userId = res.locals.currentUser!.id;
      const user = await users.findById(userId);
      if (!user) throw new Error('Account unavailable');
      if (!(await verifyPassword(user.passwordHash, currentPassword))) {
        logSecurityEvent('auth.email.change_failed', { level: 'warn', ...requestContext(req), userId, reason: 'invalid_current_password' });
        sendError(res, 400, 'INVALID_CURRENT_PASSWORD', 'Le mot de passe actuel est incorrect.');
        return;
      }
      const result = await account.startEmailChange(user, newEmail);
      if (result.outcome === 'started') {
        logDelivery(requestContext(req), 'auth.email.change_requested', userId, result);
        res.status(202).json({ pending: result.status, delivery: result.delivery });
        return;
      }
      logSecurityEvent('auth.email.change_failed', { level: 'warn', ...requestContext(req), userId, reason: result.outcome });
      if (result.outcome === 'unchanged') sendError(res, 400, 'EMAIL_UNCHANGED', 'Cette adresse est déjà celle de ton compte.');
      else sendError(res, 429, 'EMAIL_CHANGE_RATE_LIMITED', 'Trop de codes demandés. Réessaie plus tard.');
    } catch (error) {
      next(error);
    }
  });

  router.post('/email/confirm', authenticated, validateBody(otpCodeSchema), async (req, res, next) => {
    try {
      const userId = res.locals.currentUser!.id;
      const user = await users.findById(userId);
      if (!user) throw new Error('Account unavailable');
      const result = await account.confirmEmailChange(user, (req.body as OtpCodeInput).code);
      if (result.outcome === 'changed') {
        await renewSession(req, result.user);
        logDelivery(requestContext(req), 'auth.email.changed', userId, result);
        res.status(204).end();
        return;
      }
      logSecurityEvent('auth.email.change_failed', { level: 'warn', ...requestContext(req), userId, reason: result.outcome });
      switch (result.outcome) {
        case 'invalid':
          sendError(res, 400, 'INVALID_EMAIL_CODE', `Code incorrect. ${result.attemptsRemaining > 1 ? `Il reste ${result.attemptsRemaining} essais` : 'Il reste 1 essai'}.`);
          return;
        case 'rate_limited':
          sendError(res, 429, 'EMAIL_CHANGE_RATE_LIMITED', 'Trop de tentatives. Réessaie plus tard.');
          return;
        case 'email_taken':
          // Le demandeur vient de prouver qu'il lit cette boîte : rien n'est révélé à un tiers.
          sendError(res, 409, 'EMAIL_ALREADY_EXISTS', 'Cette adresse email est déjà utilisée.');
          return;
        case 'restart_required':
          sendError(res, 409, 'EMAIL_CHANGE_RESTART_REQUIRED', 'Cette demande n’est plus valable. Recommence.');
      }
    } catch (error) {
      next(error);
    }
  });

  router.delete('/email', authenticated, async (_req, res, next) => {
    try {
      const user = await users.findById(res.locals.currentUser!.id);
      if (user) await account.cancelEmailChange(user._id);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  const resetIpLimiter = rateLimit({
    windowMs: RESET_IP_WINDOW_MS,
    limit: RESET_REQUESTS_PER_IP,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => {
      logSecurityEvent('auth.reset.rate_limited', { level: 'warn', ...requestContext(req), scope: 'ip' });
      sendError(res, 429, 'RESET_RATE_LIMITED', 'Trop de tentatives. Réessaie plus tard.');
    },
  });
  // Aucun en-tête de limite : il révélerait les demandes faites par d'autres pour cette adresse.
  const resetEmailLimiter = rateLimit({
    windowMs: RESET_EMAIL_WINDOW_MS,
    limit: RESET_REQUESTS_PER_EMAIL,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: (req) => `reset:${createHash('sha256').update(normalizeEmail((req.body as PasswordResetRequestInput).email)).digest('hex')}`,
    handler: (req, res) => {
      logSecurityEvent('auth.reset.rate_limited', { level: 'warn', ...requestContext(req), scope: 'account' });
      acceptReset(res);
    },
  });

  router.post('/password-reset', requireSecureLogin, resetIpLimiter, validateBody(passwordResetRequestSchema), resetEmailLimiter, (req, res) => {
    const context = requestContext(req);
    // Réponse envoyée avant toute recherche : ni son contenu, ni sa durée ne dépendent du compte.
    acceptReset(res);
    account.requestPasswordReset((req.body as PasswordResetRequestInput).email)
      .then((result) => {
        if (result.outcome === 'issued') {
          logDelivery(context, 'auth.reset.requested', result.userId, result);
        } else {
          logSecurityEvent('auth.reset.ignored', { level: 'warn', ...context, ...(result.userId ? { userId: result.userId } : {}), reason: result.reason });
        }
      })
      .catch(() => logSecurityEvent('auth.reset.ignored', { level: 'warn', ...context, reason: 'internal_error' }));
  });

  router.post('/password-reset/confirm', requireSecureLogin, resetIpLimiter, validateBody(passwordResetConfirmSchema), async (req, res, next) => {
    try {
      const { token, newPassword } = req.body as PasswordResetConfirmInput;
      const result = await account.confirmPasswordReset(token, newPassword);
      if (result.outcome === 'invalid') {
        logSecurityEvent('auth.reset.failure', {
          level: 'warn', ...requestContext(req), ...(result.userId ? { userId: result.userId } : {}), reason: 'invalid_token',
        });
        sendError(res, 400, 'INVALID_RESET_TOKEN', 'Ce lien n’est plus valable. Demande un nouveau lien.');
        return;
      }
      logDelivery(requestContext(req), 'auth.reset.completed', result.userId, result);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}

function acceptReset(res: Response): void {
  res.status(202).json({ accepted: true });
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

type DeliveredEvent = 'auth.email.change_requested' | 'auth.email.changed' | 'auth.reset.requested' | 'auth.reset.completed';

/** L'événement a bien eu lieu ; un envoi en échec le signale avec un motif « mail_… ». */
function logDelivery(context: ReturnType<typeof requestContext>, event: DeliveredEvent, userId: string, result: Delivery): void {
  logSecurityEvent(event, {
    level: result.delivery === 'sent' ? 'info' : 'warn', ...context, userId, ...(result.deliveryError ? { reason: `mail_${result.deliveryError}` } : {}),
  });
}
