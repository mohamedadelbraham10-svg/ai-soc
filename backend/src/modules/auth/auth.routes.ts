import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import argon2 from 'argon2';
import type { UserStore } from '../../db/users.js';
import { toPublicUser } from '../../db/users.js';
import { requireAuthentication } from '../../middleware/auth.js';
import { validateBody } from '../../shared/http.js';
import { loginSchema, type LoginInput } from './auth.schemas.js';
import { verifyPassword } from './passwords.js';

type AuthRouterOptions = {
  users: UserStore;
  isProduction: boolean;
  loginLimit?: number;
};

const cookieName = 'ai-soc.sid';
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

export function createAuthRouter({ users, isProduction, loginLimit = 8 }: AuthRouterOptions) {
  const router = Router();
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: loginLimit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: { code: 'LOGIN_RATE_LIMITED', message: 'Trop de tentatives. Réessaie plus tard.' },
    },
  });

  router.post('/login', loginLimiter, validateBody(loginSchema), async (req, res, next) => {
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
