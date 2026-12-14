// Mission AUTH-01 — deuxième étape de la connexion : code à usage unique reçu par e-mail.
//
// Pendant cette étape, la session ne contient que `pendingChallengeId` : aucune route protégée
// n'est accessible. Ces routes ne répondent jamais UNAUTHENTICATED, code réservé à l'expiration
// d'une session ouverte.
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { UserDocument } from '../../db/users.js';
import { validateBody } from '../../shared/http.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import { otpCodeSchema, type OtpCodeInput } from './auth.schemas.js';
import { OTP_CHALLENGE_TTL_MS } from './otp.repository.js';
import type { OtpService } from './otp.service.js';
import { destroySession, regenerateSession, saveSession } from './session.helpers.js';

type OtpRouterOptions = {
  otp: OtpService;
  requireSecureLogin: RequestHandler;
  loginIpLimiter: RequestHandler;
  /** Ouvre la session authentifiée : appelé uniquement après un code valide. */
  completeLogin: (req: Request, res: Response, user: UserDocument, secondFactor: string) => Promise<void>;
  clearSessionCookie: (res: Response) => void;
};

const otpRateLimited = { error: { code: 'OTP_RATE_LIMITED', message: 'Trop de tentatives de vérification. Réessaie plus tard.' } };
const restartRequired = { error: { code: 'OTP_RESTART_REQUIRED', message: 'Cette vérification n’est plus valable. Reconnecte-toi.' } };

/** Première étape réussie : crée le défi et envoie le code. null si les plafonds sont atteints. */
export async function openOtpChallenge(otp: OtpService, req: Request, user: UserDocument) {
  const userId = user._id.toHexString();
  const result = await otp.start(user);
  if (result.outcome === 'rate_limited') {
    logSecurityEvent('auth.otp.rate_limited', { level: 'warn', ...requestContext(req), userId, reason: 'login' });
    return null;
  }
  // Nouvel identifiant de session (contre la fixation) ; seul le défi y est enregistré.
  await regenerateSession(req);
  req.session.pendingChallengeId = result.challengeId;
  req.session.cookie.maxAge = OTP_CHALLENGE_TTL_MS;
  await saveSession(req);
  logDelivery(req, userId, result);
  return { ...result.status, delivery: result.delivery };
}

/** Mot de passe correct : crée le défi, envoie le code et répond 202. Aucune session authentifiée. */
export async function beginOtpLogin(otp: OtpService, req: Request, res: Response, user: UserDocument): Promise<void> {
  const challenge = await openOtpChallenge(otp, req, user);
  if (!challenge) {
    res.status(429).json(otpRateLimited);
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(202).json(challenge);
}

export function createOtpRouter({ otp, requireSecureLogin, loginIpLimiter, completeLogin, clearSessionCookie }: OtpRouterOptions) {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const id = req.session.pendingChallengeId;
      const status = id ? await otp.status(id) : null;
      if (!status) {
        res.status(404).json({ error: { code: 'OTP_NOT_PENDING', message: 'Aucune vérification en attente.' } });
        return;
      }
      res.status(200).json(status);
    } catch (error) {
      next(error);
    }
  });

  router.post('/', requireSecureLogin, loginIpLimiter, validateBody(otpCodeSchema), async (req, res, next) => {
    try {
      const id = req.session.pendingChallengeId;
      const result = id ? await otp.verify(id, (req.body as OtpCodeInput).code) : { outcome: 'restart_required' as const };

      if (result.outcome === 'verified') {
        await completeLogin(req, res, result.user, result.source === 'recovery' ? 'recovery_code' : 'email_code');
        return;
      }
      logSecurityEvent(result.outcome === 'rate_limited' ? 'auth.otp.rate_limited' : 'auth.otp.failure', {
        level: 'warn',
        ...requestContext(req),
        ...('userId' in result && result.userId ? { userId: result.userId } : {}),
        reason: result.outcome,
      });
      if (result.outcome === 'invalid') {
        res.status(401).json({
          error: {
            code: 'INVALID_OTP',
            message: `Code incorrect ou expiré. ${result.attemptsRemaining > 1 ? `Il reste ${result.attemptsRemaining} essais` : 'Il reste 1 essai'}.`,
            attemptsRemaining: result.attemptsRemaining,
          },
        });
        return;
      }
      await endPendingSession(req);
      if (result.outcome === 'rate_limited') res.status(429).json(otpRateLimited);
      else res.status(401).json(restartRequired);
    } catch (error) {
      next(error);
    }
  });

  router.post('/resend', requireSecureLogin, async (req, res, next) => {
    try {
      const id = req.session.pendingChallengeId;
      const result = id ? await otp.resend(id) : { outcome: 'restart_required' as const };
      switch (result.outcome) {
        case 'resent':
          logDelivery(req, result.userId, result);
          res.status(202).json({ ...result.status, delivery: result.delivery });
          return;
        case 'too_soon':
          res.status(429).json({ error: { code: 'OTP_RESEND_TOO_SOON', message: 'Patiente une minute avant de demander un nouveau code.' } });
          return;
        case 'resend_limit':
        case 'rate_limited':
          logSecurityEvent('auth.otp.rate_limited', {
            level: 'warn', ...requestContext(req), ...(result.userId ? { userId: result.userId } : {}), reason: `resend_${result.outcome}`,
          });
          res.status(429).json(result.outcome === 'rate_limited'
            ? otpRateLimited
            : { error: { code: 'OTP_RESEND_LIMIT', message: 'Nombre maximal de renvois atteint. Reconnecte-toi pour recevoir un nouveau code.' } });
          return;
        case 'restart_required':
          await endPendingSession(req);
          res.status(401).json(restartRequired);
      }
    } catch (error) {
      next(error);
    }
  });

  /** Abandon (« Retour ») : le défi et la session temporaire sont supprimés. */
  router.delete('/', async (req, res, next) => {
    try {
      const id = req.session.pendingChallengeId;
      if (id) {
        await otp.cancel(id);
        await destroySession(req);
        clearSessionCookie(res);
        logSecurityEvent('auth.otp.cancelled', { level: 'info', ...requestContext(req) });
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/**
 * Supprime la session temporaire, sans effacer le cookie : si deux envois du même formulaire se
 * croisent, la réponse du perdant ne doit pas écraser le cookie de la session qui vient d'ouvrir.
 * Une session authentifiée n'est jamais supprimée ici.
 */
async function endPendingSession(req: Request): Promise<void> {
  if (req.session.pendingChallengeId && !req.session.userId) await destroySession(req);
}

function logDelivery(req: Request, userId: string, result: { delivery: 'sent' | 'failed'; deliveryError?: string }): void {
  logSecurityEvent(result.delivery === 'sent' ? 'auth.otp.sent' : 'auth.otp.send_failed', {
    level: result.delivery === 'sent' ? 'info' : 'warn',
    ...requestContext(req),
    userId,
    ...(result.deliveryError ? { reason: result.deliveryError } : {}),
  });
}
