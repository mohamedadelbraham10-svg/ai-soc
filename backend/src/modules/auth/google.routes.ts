// Mission AUTH-02 — connexion avec Google. Un compte existant doit avoir été lié par son titulaire
// (mot de passe exigé) : aucune liaison par correspondance d'adresse, aucun effet sur le rôle. Si la
// double authentification est active, le code par e-mail reste demandé.
// Mission AUTH-04 — un compte Google inconnu crée une demande d'inscription : compte inactif, en
// consultation seule, qui n'ouvre aucune session avant l'accord d'un administrateur.
import { randomBytes } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { UserDocument, UserStore } from '../../db/users.js';
import { credentialTagFor, requireAuthentication } from '../../middleware/auth.js';
import { validateBody } from '../../shared/http.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import { googleLinkedMail, type AccountMailer } from './account.mail.js';
import { googleLinkSchema, type GoogleLinkInput } from './auth.schemas.js';
import {
  createHandshake, GOOGLE_FLOW_TTL_MS, GoogleSignInError, sameSecret, type GoogleClient, type GoogleIdentity,
} from './google.client.js';
import { mailErrorCode } from './otp.service.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { regenerateSession, saveSession } from './session.helpers.js';

/** Départs vers Google par adresse IP. Toutes les demandes comptent. */
export const GOOGLE_STARTS_PER_IP = 20;
export const GOOGLE_IP_WINDOW_MS = 15 * 60 * 1000;

/** Tentative en cours, dans la session côté serveur. */
export type GoogleFlow = {
  state: string;
  nonce: string;
  codeVerifier: string;
  startedAt: number;
  /** Présent pour une liaison : compte qui l'a demandée. Absent : connexion. */
  linkUserId?: string;
};

type GoogleRouterOptions = {
  google: GoogleClient | undefined;
  users: UserStore;
  frontendOrigin: string;
  now: () => Date;
  mailer: AccountMailer | undefined;
  requireSecureLogin: RequestHandler;
  currentPasswordLimiter: RequestHandler;
  renewSession: (req: Request, user: UserDocument) => Promise<void>;
  /** Suite d'une identité vérifiée : défi par e-mail, ou session ouverte si la 2FA est désactivée. */
  signIn: (req: Request, user: UserDocument) => Promise<'authenticated' | 'otp' | 'rate_limited'>;
};

export function createGoogleRouter(options: GoogleRouterOptions) {
  const { google, users, frontendOrigin, now, mailer, requireSecureLogin, currentPasswordLimiter, renewSession, signIn } = options;
  /** Demande d'inscription : renvoie le résultat à afficher et, en cas de refus, son motif. */
  const requestSignup = async (req: Request, identity: GoogleIdentity): Promise<{ result: string; reason?: string }> => {
    const email = z.string().trim().email().safeParse(identity.email);
    if (!users.createGoogleSignup || !identity.emailVerified || !email.success) return { result: 'refused', reason: 'not_linked' };
    // Adresse déjà utilisée : seul le mot de passe de ce compte permet de le lier.
    if (await users.findByEmail(email.data)) return { result: 'refused', reason: 'not_linked' };
    const created = await users.createGoogleSignup({
      email: email.data,
      subject: identity.subject,
      // Mot de passe aléatoire, connu de personne : la connexion par mot de passe reste impossible.
      passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
      at: now(),
    });
    if (created === 'full') return { result: 'signup_full', reason: 'signup_full' };
    if (created === 'taken') {
      // Deux retours simultanés du même compte Google : la demande vient d'être créée par l'autre.
      const other = await users.findByGoogleSubject?.(identity.subject);
      return other?.pendingApproval ? { result: 'pending' } : { result: 'refused', reason: 'not_linked' };
    }
    logSecurityEvent('auth.google.signup_requested', { level: 'info', ...requestContext(req), userId: created._id.toHexString(), role: created.role });
    return { result: 'pending' };
  };

  const router = Router();
  const authenticated = requireAuthentication(users);

  router.get('/', (_req, res) => {
    res.status(200).json({ available: google !== undefined });
  });
  router.get('/link', authenticated, async (_req, res, next) => {
    try {
      const link = google ? (await users.findById(res.locals.currentUser!.id))?.googleLink : undefined;
      res.status(200).json({ available: google !== undefined, linked: link !== undefined, email: link?.email ?? null });
    } catch (error) {
      next(error);
    }
  });
  if (!google) return router;

  const startLimiter = rateLimit({
    windowMs: GOOGLE_IP_WINDOW_MS,
    limit: GOOGLE_STARTS_PER_IP,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => {
      logSecurityEvent('auth.google.failure', { level: 'warn', ...requestContext(req), scope: 'ip', reason: 'rate_limited' });
      sendError(res, 429, 'GOOGLE_RATE_LIMITED', 'Trop de tentatives. Réessaie plus tard.');
    },
  });

  // POST (garde CSRF) et non un simple lien : un autre site ne peut pas déclencher le départ.
  router.post('/start', requireSecureLogin, startLimiter, async (req, res, next) => {
    try {
      if (req.session.userId) {
        sendError(res, 409, 'ALREADY_AUTHENTICATED', 'Une session est déjà ouverte.');
        return;
      }
      const handshake = createHandshake();
      await regenerateSession(req);
      req.session.googleFlow = { ...handshake, startedAt: now().getTime() };
      req.session.cookie.maxAge = GOOGLE_FLOW_TTL_MS;
      await saveSession(req);
      res.status(200).json({ url: google.authorizationUrl(handshake) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/link', authenticated, currentPasswordLimiter, validateBody(googleLinkSchema), async (req, res, next) => {
    try {
      const userId = res.locals.currentUser!.id;
      const user = await users.findById(userId);
      if (!user) throw new Error('Account unavailable');
      if (!(await verifyPassword(user.passwordHash, (req.body as GoogleLinkInput).currentPassword))) {
        logSecurityEvent('auth.google.failure', { level: 'warn', ...requestContext(req), userId, scope: 'link', reason: 'invalid_current_password' });
        sendError(res, 400, 'INVALID_CURRENT_PASSWORD', 'Le mot de passe actuel est incorrect.');
        return;
      }
      if (user.googleLink) {
        sendError(res, 409, 'GOOGLE_ALREADY_LINKED', 'Un compte Google est déjà lié. Retire-le d’abord.');
        return;
      }
      const handshake = createHandshake();
      req.session.googleFlow = { ...handshake, startedAt: now().getTime(), linkUserId: userId };
      await saveSession(req);
      res.status(200).json({ url: google.authorizationUrl(handshake) });
    } catch (error) {
      next(error);
    }
  });

  /** Retirer la liaison ferme les autres sessions : certaines ont pu être ouvertes avec Google. */
  router.delete('/link', authenticated, async (req, res, next) => {
    try {
      const userId = res.locals.currentUser!.id;
      // Mission AUTH-06 : sans mot de passe connu, le retrait fermerait l'accès au compte.
      if ((await users.findById(userId))?.passwordless) {
        sendError(res, 409, 'PASSWORD_REQUIRED', 'Choisis d’abord un mot de passe : sans lui, tu ne pourrais plus te connecter.');
        return;
      }
      const updated = await users.unlinkGoogle?.(userId);
      if (updated) {
        await renewSession(req, updated);
        logSecurityEvent('auth.google.unlinked', { level: 'info', ...requestContext(req), userId });
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  /**
   * Retour de Google, dans la barre d'adresse du navigateur : toujours une redirection vers une
   * page du site, jamais d'erreur JSON. La tentative est retirée de la session avant tout
   * traitement : elle ne sert qu'une fois.
   */
  router.get('/callback', requireSecureLogin, async (req, res, next) => {
    try {
      const flow = req.session.googleFlow;
      delete req.session.googleFlow;
      if (flow) await saveSession(req);
      const linking = flow?.linkUserId !== undefined;
      const redirect = (result: string) => res.redirect(303, `${frontendOrigin}${linking ? '/account/google' : '/login'}?google=${result}`);
      const refuse = (reason: string, result = 'error', userId?: string) => {
        logSecurityEvent('auth.google.failure', {
          level: 'warn', ...requestContext(req), scope: linking ? 'link' : 'login', reason, ...(userId ? { userId } : {}),
        });
        redirect(result);
      };

      const { state, code, error: refusal } = req.query;
      if (!flow || now().getTime() - flow.startedAt >= GOOGLE_FLOW_TTL_MS) return refuse('no_pending_flow');
      if (typeof state !== 'string' || !sameSecret(state, flow.state)) return refuse('state_mismatch');
      if (refusal === 'access_denied') return refuse('cancelled', 'cancelled');
      if (typeof code !== 'string' || code.length === 0 || code.length > 2048) return refuse('code_missing');

      let identity: GoogleIdentity;
      try {
        identity = await google.identify(code, flow);
      } catch (error) {
        if (error instanceof GoogleSignInError) return refuse(error.reason);
        throw error;
      }

      if (flow.linkUserId !== undefined) {
        const user = req.session.userId === flow.linkUserId ? await users.findById(flow.linkUserId) : null;
        if (!user || !user.active || req.session.credentialTag !== credentialTagFor(user) || !users.linkGoogle) return refuse('session_changed');
        const result = await users.linkGoogle(user, { subject: identity.subject, ...(identity.email ? { email: identity.email } : {}), linkedAt: now() });
        if (result !== 'linked') return refuse(result, result === 'taken' ? 'taken' : 'error', flow.linkUserId);
        logSecurityEvent('auth.google.linked', { level: 'info', ...requestContext(req), userId: flow.linkUserId });
        // Une liaison faite par un tiers serait un accès durable : le titulaire est prévenu.
        await mailer?.sendMail(user.emailNormalized, googleLinkedMail()).catch((error: unknown) => {
          logSecurityEvent('auth.google.notice_failed', { level: 'warn', userId: flow.linkUserId!, reason: mailErrorCode(error) });
        });
        redirect('linked');
        return;
      }

      const user = await users.findByGoogleSubject?.(identity.subject);
      if (!user) {
        const { result, reason } = await requestSignup(req, identity);
        return reason ? refuse(reason, result) : redirect(result);
      }
      if (user.pendingApproval) return refuse('pending_approval', 'pending', user._id.toHexString());
      if (!user.active) return refuse('inactive_account', 'refused', user._id.toHexString());
      const outcome = await signIn(req, user);
      if (outcome === 'authenticated') res.redirect(303, `${frontendOrigin}/`);
      else redirect(outcome === 'otp' ? 'otp' : 'limited');
    } catch (error) {
      next(error);
    }
  });

  return router;
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}
