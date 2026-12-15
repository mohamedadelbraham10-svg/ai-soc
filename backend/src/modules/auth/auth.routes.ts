import { createHash, randomBytes } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit, { type Options as RateLimitOptions } from 'express-rate-limit';
import argon2 from 'argon2';
import type { UserDocument, UserStore } from '../../db/users.js';
import { normalizeEmail, toPublicUser } from '../../db/users.js';
import { credentialTagFor, requireAuthentication } from '../../middleware/auth.js';
import { validateBody } from '../../shared/http.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import { createAccountRouter } from './account.routes.js';
import type { AccountService } from './account.service.js';
import {
  changePasswordSchema, firstPasswordSchema, loginSchema, signupSchema,
  type ChangePasswordInput, type FirstPasswordInput, type LoginInput, type SignupInput,
} from './auth.schemas.js';
import type { AccountMailer } from './account.mail.js';
import type { GoogleClient } from './google.client.js';
import { createGoogleRouter } from './google.routes.js';
import { beginOtpLogin, createOtpRouter } from './otp.routes.js';
import type { OtpService } from './otp.service.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { destroySession, regenerateSession, saveSession } from './session.helpers.js';

type AuthRouterOptions = {
  users: UserStore;
  isProduction: boolean;
  /** Échecs de connexion tolérés par adresse IP et par fenêtre (Mission 24C). */
  loginLimit?: number;
  /** Échecs de connexion tolérés par compte (email normalisé) et par fenêtre (Mission 24C). */
  accountLoginLimit?: number;
  /** Mission AUTH-01 : double authentification par e-mail. Absent : mot de passe seul. */
  otp?: OtpService | undefined;
  /** Mission AUTH-03 : changement d'adresse et mot de passe oublié. Absent : indisponibles. */
  account?: AccountService | undefined;
  /** Mission AUTH-02 : connexion avec Google. Absent : désactivée. */
  google?: GoogleClient | undefined;
  frontendOrigin: string;
  mailer?: AccountMailer | undefined;
  now?: () => Date;
};

/** Mission 24C (M24A-01) : fenêtre et seuils de la protection contre la force brute. */
export const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
export const DEFAULT_LOGIN_FAILURES_PER_IP = 20;
export const DEFAULT_LOGIN_FAILURES_PER_ACCOUNT = 5;
/** Mission 24C (M24A-05) : essais de l'ancien mot de passe tolérés par compte et par fenêtre. */
export const DEFAULT_PASSWORD_CHANGE_FAILURES = 5;
/** Mission AUTH-05 : demandes d'inscription acceptées par adresse IP et par heure. */
export const SIGNUPS_PER_IP = 5;
export const SIGNUP_WINDOW_MS = 60 * 60 * 1000;
/** Mission AUTH-06 : délai après la connexion pendant lequel un premier mot de passe peut être choisi. */
export const FIRST_PASSWORD_WINDOW_MS = 10 * 60 * 1000;

const cookieName = 'ai-soc.sid';
const loginRateLimitedMessage = {
  error: { code: 'LOGIN_RATE_LIMITED', message: 'Trop de tentatives. Réessaie plus tard.' },
};

/**
 * Clé du limiteur par compte : empreinte de l'email normalisé (l'adresse elle-même n'est pas
 * conservée en mémoire). Elle ne dépend pas de l'existence du compte : un compte inexistant est
 * limité exactement comme un compte réel, ce qui ne révèle rien.
 */
function accountRateLimitKey(email: string): string {
  return `account:${createHash('sha256').update(normalizeEmail(email)).digest('hex')}`;
}
let dummyPasswordHash: Promise<string> | undefined;

export function getDummyPasswordHash(): Promise<string> {
  dummyPasswordHash ??= argon2.hash(randomBytes(32).toString('hex'), {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
  return dummyPasswordHash;
}

/**
 * Mission 24C (M24A-05) : nouvelle session pour cet utilisateur, avec la date d'authentification
 * (durée maximale absolue) et l'empreinte du mot de passe (révocation après un changement).
 * Mission AUTH-01 : `secondFactorAt` est présent seulement si un code e-mail a été validé.
 */
async function openAuthenticatedSession(req: Request, user: UserDocument, secondFactorAt?: number): Promise<void> {
  await regenerateSession(req);
  req.session.userId = user._id.toHexString();
  req.session.authenticatedAt = Date.now();
  req.session.credentialTag = credentialTagFor(user);
  if (secondFactorAt !== undefined) req.session.secondFactorAt = secondFactorAt;
  await saveSession(req);
}

/** Réponse 429 d'un limiteur, précédée d'une ligne de journal de sécurité. */
function rateLimitedHandler(event: 'auth.login.rate_limited' | 'auth.password.rate_limited', scope: 'ip' | 'account') {
  return (req: Request, res: Response, _next: NextFunction, options: RateLimitOptions): void => {
    const body = req.body as Partial<LoginInput> | undefined;
    logSecurityEvent(event, {
      level: 'warn',
      ...requestContext(req),
      scope,
      // L'email n'est validé qu'avant le limiteur par compte ; le limiteur par IP ne le lit pas.
      ...(event === 'auth.login.rate_limited' && scope === 'account' && typeof body?.email === 'string'
        ? { email: normalizeEmail(body.email) }
        : {}),
      ...(res.locals.currentUser ? { userId: res.locals.currentUser.id } : {}),
    });
    res.status(options.statusCode).json(options.message);
  };
}

export function createAuthRouter({
  users,
  isProduction,
  loginLimit = DEFAULT_LOGIN_FAILURES_PER_IP,
  accountLoginLimit = DEFAULT_LOGIN_FAILURES_PER_ACCOUNT,
  otp,
  account,
  google,
  frontendOrigin,
  mailer,
  now = () => new Date(),
}: AuthRouterOptions) {
  const router = Router();
  // Mission 24C (M24A-01) : seuls les échecs comptent (une réponse < 400 est décomptée). La clé
  // par défaut est req.ip, qui ne suit X-Forwarded-For que si « trust proxy » est configuré
  // explicitement (AI_SOC_TRUST_PROXY) : un client ne peut pas choisir son adresse.
  const loginIpLimiter = rateLimit({
    windowMs: LOGIN_RATE_WINDOW_MS,
    limit: loginLimit,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: loginRateLimitedMessage,
    handler: rateLimitedHandler('auth.login.rate_limited', 'ip'),
  });
  // Protection d'un compte ciblé : les échecs sont comptés par compte, quelle que soit l'adresse
  // IP. Pendant le blocage, même le bon mot de passe est refusé (sinon la force brute continuerait).
  const loginAccountLimiter = rateLimit({
    windowMs: LOGIN_RATE_WINDOW_MS,
    limit: accountLoginLimit,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => accountRateLimitKey((req.body as LoginInput).email),
    message: loginRateLimitedMessage,
    handler: rateLimitedHandler('auth.login.rate_limited', 'account'),
  });
  // Mission 24C (M24A-05) : essais de l'ancien mot de passe, comptés par compte authentifié.
  // Seuls les échecs comptent ; pendant le blocage, même le bon ancien mot de passe est refusé.
  const passwordChangeLimiter = rateLimit({
    windowMs: LOGIN_RATE_WINDOW_MS,
    limit: DEFAULT_PASSWORD_CHANGE_FAILURES,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (_req, res) => `user:${String(res.locals.currentUser?.id ?? 'unknown')}`,
    message: { error: { code: 'PASSWORD_RATE_LIMITED', message: 'Trop de tentatives. Réessaie plus tard.' } },
    handler: rateLimitedHandler('auth.password.rate_limited', 'account'),
  });

  // Mission 24C (M24A-03) : en production, le cookie de session est « Secure ». Si la requête
  // n'arrive pas en HTTPS (ou si le proxy HTTPS n'est pas déclaré de confiance), le navigateur ne
  // recevrait jamais le cookie : on refuse avant de créer la moindre session (pas d'orpheline).
  const requireSecureLogin = (req: Request, res: Response, next: NextFunction): void => {
    if (isProduction && !req.secure) {
      logSecurityEvent('auth.login.https_required', { level: 'warn', ...requestContext(req) });
      res.status(403).json({
        error: { code: 'HTTPS_REQUIRED', message: 'La connexion exige HTTPS.' },
      });
      return;
    }
    next();
  };

  const startSession = async (req: Request, user: UserDocument, secondFactor?: string, scope = secondFactor): Promise<void> => {
    const userId = user._id.toHexString();
    await openAuthenticatedSession(req, user, secondFactor ? Date.now() : undefined);
    await users.touchLastLogin(user._id);
    logSecurityEvent('auth.login.success', {
      level: 'info', ...requestContext(req), userId, role: user.role, ...(scope ? { scope } : {}),
    });
  };

  const completeLogin = async (req: Request, res: Response, user: UserDocument, secondFactor?: string): Promise<void> => {
    await startSession(req, user, secondFactor);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ user: toPublicUser(user) });
  };

  const clearSessionCookie = (res: Response): void => {
    res.clearCookie(cookieName, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
    });
  };

  if (otp) {
    router.use('/login/otp', createOtpRouter({ otp, requireSecureLogin, loginIpLimiter, completeLogin, clearSessionCookie }));
  }

  router.post('/login', requireSecureLogin, loginIpLimiter, validateBody(loginSchema), loginAccountLimiter, async (req, res, next) => {
    try {
      const { email, password } = req.body as LoginInput;
      const user = await users.findByEmail(email);

      // Mission AUTH-05 : une demande en attente l'indique, mais seulement avec le bon mot de passe.
      if (user?.pendingApproval && !user.active) {
        if (await verifyPassword(user.passwordHash, password)) {
          logSecurityEvent('auth.login.failure', {
            level: 'warn', ...requestContext(req), email: user.emailNormalized, userId: user._id.toHexString(), reason: 'pending_approval',
          });
          res.status(403).json({
            error: { code: 'SIGNUP_PENDING', message: 'Votre demande d’inscription attend la validation d’un administrateur.' },
          });
          return;
        }
      } else if (!user || !user.active) {
        await verifyPassword(await getDummyPasswordHash(), password);
        // Mission 24C (M24A-08) : le motif n'est écrit que dans le journal du serveur ; la réponse
        // au client reste identique dans tous les cas.
        logSecurityEvent('auth.login.failure', {
          level: 'warn',
          ...requestContext(req),
          email: normalizeEmail(email),
          reason: user ? (user.pendingApproval ? 'invalid_password' : 'inactive_account') : 'unknown_account',
          ...(user ? { userId: user._id.toHexString() } : {}),
        });
        res.status(401).json({
          error: { code: 'INVALID_CREDENTIALS', message: 'Email ou mot de passe invalide.' },
        });
        return;
      }

      const passwordIsValid = await verifyPassword(user.passwordHash, password);
      if (!passwordIsValid) {
        logSecurityEvent('auth.login.failure', {
          level: 'warn',
          ...requestContext(req),
          email: user.emailNormalized,
          userId: user._id.toHexString(),
          reason: 'invalid_password',
        });
        res.status(401).json({
          error: { code: 'INVALID_CREDENTIALS', message: 'Email ou mot de passe invalide.' },
        });
        return;
      }

      // Mission AUTH-01 : le mot de passe ne suffit plus ; la session s'ouvre après le code.
      if (otp) await beginOtpLogin(otp, req, res, user);
      else await completeLogin(req, res, user);
    } catch (error) {
      next(error);
    }
  });

  /**
   * Mission AUTH-05 : demande d'inscription. Le compte créé est inactif, en consultation seule, et
   * n'ouvre aucune session avant la décision d'un administrateur. La réponse est identique quand
   * l'adresse est déjà utilisée : elle ne révèle pas l'existence d'un compte.
   */
  const signupLimiter = rateLimit({
    windowMs: SIGNUP_WINDOW_MS,
    limit: SIGNUPS_PER_IP,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => {
      logSecurityEvent('auth.signup.rate_limited', { level: 'warn', ...requestContext(req), scope: 'ip' });
      res.status(429).json({ error: { code: 'SIGNUP_RATE_LIMITED', message: 'Trop de demandes. Réessaie plus tard.' } });
    },
  });
  router.post('/signup', requireSecureLogin, signupLimiter, validateBody(signupSchema), async (req, res, next) => {
    try {
      if (!users.createPasswordSignup) throw new Error('Signup unavailable');
      const { displayName, email, password } = req.body as SignupInput;
      // Le hachage a lieu dans tous les cas : la durée de réponse ne révèle pas l'existence du compte.
      const passwordHash = await hashPassword(password);
      const existing = await users.findByEmail(email);
      const created = existing ? 'taken' : await users.createPasswordSignup({ email, displayName, passwordHash, at: now() });
      if (created === 'full') {
        logSecurityEvent('auth.signup.ignored', { level: 'warn', ...requestContext(req), reason: 'signup_full' });
        res.status(503).json({ error: { code: 'SIGNUP_FULL', message: 'Les inscriptions sont momentanément suspendues.' } });
        return;
      }
      if (created === 'taken') logSecurityEvent('auth.signup.ignored', { level: 'info', ...requestContext(req), reason: 'email_taken' });
      else logSecurityEvent('auth.signup.requested', { level: 'info', ...requestContext(req), userId: created._id.toHexString(), role: created.role });
      res.status(202).json({ status: 'pending' });
    } catch (error) {
      next(error);
    }
  });

  router.get('/me', requireAuthentication(users), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ user: res.locals.currentUser });
  });

  router.post('/logout', requireAuthentication(users), async (req, res, next) => {
    try {
      const userId = res.locals.currentUser?.id;
      await destroySession(req);
      logSecurityEvent('auth.logout', { level: 'info', ...requestContext(req), ...(userId ? { userId } : {}) });
      clearSessionCookie(res);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  /**
   * Mission 24C (M24A-05) : changement de mot de passe par l'utilisateur connecté. L'ancien mot de
   * passe est exigé. En cas de succès, la session courante est régénérée avec la nouvelle
   * empreinte ; toutes les autres sessions de ce compte deviennent invalides.
   */
  router.post(
    '/password',
    requireAuthentication(users),
    passwordChangeLimiter,
    validateBody(changePasswordSchema),
    async (req, res, next) => {
      try {
        const { currentPassword, newPassword } = req.body as ChangePasswordInput;
        const userId = res.locals.currentUser!.id;
        const user = await users.findById(userId);
        if (!user || !users.updatePassword) throw new Error('Password update unavailable');

        if (!(await verifyPassword(user.passwordHash, currentPassword))) {
          logSecurityEvent('auth.password.change_failed', { level: 'warn', ...requestContext(req), userId, reason: 'invalid_current_password' });
          res.status(400).json({
            error: { code: 'INVALID_CURRENT_PASSWORD', message: 'Le mot de passe actuel est incorrect.' },
          });
          return;
        }
        if (newPassword === currentPassword) {
          logSecurityEvent('auth.password.change_failed', { level: 'warn', ...requestContext(req), userId, reason: 'password_reused' });
          res.status(400).json({
            error: { code: 'PASSWORD_REUSED', message: 'Le nouveau mot de passe doit être différent de l’actuel.' },
          });
          return;
        }

        const newHash = await hashPassword(newPassword);
        if (!(await users.updatePassword(userId, newHash, user.passwordHash))) {
          // Le mot de passe a été changé entre-temps (autre session, administrateur).
          res.status(409).json({
            error: { code: 'PASSWORD_CHANGED_CONCURRENTLY', message: 'Le mot de passe a été modifié entre-temps. Reconnecte-toi.' },
          });
          return;
        }
        // La double authentification déjà validée reste acquise pour cette session.
        await openAuthenticatedSession(req, { ...user, passwordHash: newHash }, req.session.secondFactorAt);
        logSecurityEvent('auth.password.changed', { level: 'info', ...requestContext(req), userId });
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Mission AUTH-06 : un compte créé avec Google n'a pas de mot de passe connu. Son titulaire en
   * choisit un sans « mot de passe actuel », mais seulement dans les minutes qui suivent sa
   * connexion : une session ancienne ou volée ne suffit pas. La liaison Google est conservée et les
   * autres sessions sont fermées.
   */
  router.post('/password/first', requireAuthentication(users), validateBody(firstPasswordSchema), async (req, res, next) => {
    try {
      const userId = res.locals.currentUser!.id;
      const user = await users.findById(userId);
      if (!user || !user.passwordless || !users.setFirstPassword) {
        res.status(409).json({ error: { code: 'PASSWORD_ALREADY_SET', message: 'Ce compte a déjà un mot de passe. Utilise le changement de mot de passe.' } });
        return;
      }
      if (Date.now() - (req.session.authenticatedAt ?? 0) > FIRST_PASSWORD_WINDOW_MS) {
        res.status(403).json({ error: { code: 'RECENT_LOGIN_REQUIRED', message: 'Par sécurité, reconnecte-toi avec Google puis recommence.' } });
        return;
      }
      const updated = await users.setFirstPassword(userId, await hashPassword((req.body as FirstPasswordInput).newPassword));
      if (!updated) {
        res.status(409).json({ error: { code: 'PASSWORD_ALREADY_SET', message: 'Ce compte a déjà un mot de passe. Utilise le changement de mot de passe.' } });
        return;
      }
      await openAuthenticatedSession(req, updated, req.session.secondFactorAt);
      logSecurityEvent('auth.password.first_set', { level: 'info', ...requestContext(req), userId });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  // La double authentification déjà validée reste acquise, comme pour un changement de mot de passe.
  const renewSession = (req: Request, user: UserDocument) => openAuthenticatedSession(req, user, req.session.secondFactorAt);

  router.use(createAccountRouter({
    account,
    users,
    requireSecureLogin,
    currentPasswordLimiter: passwordChangeLimiter,
    renewSession,
  }));

  router.use('/google', createGoogleRouter({
    google,
    users,
    frontendOrigin,
    now,
    mailer,
    requireSecureLogin,
    currentPasswordLimiter: passwordChangeLimiter,
    renewSession,
    // Mission AUTH-07 : Google a déjà vérifié l'identité ; aucun code par e-mail n'est demandé. La
    // session est marquée comme ayant ce second facteur, pour rester valable avec la 2FA active.
    signIn: async (req, user) => {
      await startSession(req, user, 'google');
      return 'authenticated';
    },
  }));

  return router;
}
