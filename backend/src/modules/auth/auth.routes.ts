import { createHash, randomBytes } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import argon2 from 'argon2';
import type { UserStore } from '../../db/users.js';
import { normalizeEmail, toPublicUser } from '../../db/users.js';
import { requireAuthentication } from '../../middleware/auth.js';
import { validateBody } from '../../shared/http.js';
import { loginSchema, type LoginInput } from './auth.schemas.js';
import { verifyPassword } from './passwords.js';

type AuthRouterOptions = {
  users: UserStore;
  isProduction: boolean;
  /** Échecs de connexion tolérés par adresse IP et par fenêtre (Mission 24C). */
  loginLimit?: number;
  /** Échecs de connexion tolérés par compte (email normalisé) et par fenêtre (Mission 24C). */
  accountLoginLimit?: number;
};

/** Mission 24C (M24A-01) : fenêtre et seuils de la protection contre la force brute. */
export const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
export const DEFAULT_LOGIN_FAILURES_PER_IP = 20;
export const DEFAULT_LOGIN_FAILURES_PER_ACCOUNT = 5;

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

function getDummyPasswordHash(): Promise<string> {
  dummyPasswordHash ??= argon2.hash(randomBytes(32).toString('hex'), {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
  return dummyPasswordHash;
}

function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
}

function saveSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });
}

function destroySession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.destroy((error) => (error ? reject(error) : resolve()));
  });
}

export function createAuthRouter({
  users,
  isProduction,
  loginLimit = DEFAULT_LOGIN_FAILURES_PER_IP,
  accountLoginLimit = DEFAULT_LOGIN_FAILURES_PER_ACCOUNT,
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
  });

  // Mission 24C (M24A-03) : en production, le cookie de session est « Secure ». Si la requête
  // n'arrive pas en HTTPS (ou si le proxy HTTPS n'est pas déclaré de confiance), le navigateur ne
  // recevrait jamais le cookie : on refuse avant de créer la moindre session (pas d'orpheline).
  const requireSecureLogin = (req: Request, res: Response, next: NextFunction): void => {
    if (isProduction && !req.secure) {
      res.status(403).json({
        error: { code: 'HTTPS_REQUIRED', message: 'La connexion exige HTTPS.' },
      });
      return;
    }
    next();
  };

  router.post('/login', requireSecureLogin, loginIpLimiter, validateBody(loginSchema), loginAccountLimiter, async (req, res, next) => {
    try {
      const { email, password } = req.body as LoginInput;
      const user = await users.findByEmail(email);

      if (!user || !user.active) {
        await verifyPassword(await getDummyPasswordHash(), password);
        res.status(401).json({
          error: { code: 'INVALID_CREDENTIALS', message: 'Email ou mot de passe invalide.' },
        });
        return;
      }

      const passwordIsValid = await verifyPassword(user.passwordHash, password);
      if (!passwordIsValid) {
        res.status(401).json({
          error: { code: 'INVALID_CREDENTIALS', message: 'Email ou mot de passe invalide.' },
        });
        return;
      }

      await regenerateSession(req);
      req.session.userId = user._id.toHexString();
      await saveSession(req);
      await users.touchLastLogin(user._id);

      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ user: toPublicUser(user) });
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
      await destroySession(req);
      res.clearCookie(cookieName, {
        httpOnly: true,
        secure: isProduction,
        sameSite: 'lax',
        path: '/',
      });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
