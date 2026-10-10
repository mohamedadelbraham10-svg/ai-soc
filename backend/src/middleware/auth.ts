import type { NextFunction, Request, Response } from 'express';
import type { UserStore } from '../db/users.js';
import { toPublicUser } from '../db/users.js';
import type { UserRole } from '../db/users.js';

declare global {
  namespace Express {
    interface Locals {
      currentUser?: ReturnType<typeof toPublicUser>;
    }
  }
}

export function requireAuthentication(users: UserStore) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session.userId;
      if (!userId) {
        res.status(401).json({
          error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
        });
        return;
      }

      const user = await users.findById(userId);
      if (!user || !user.active) {
        req.session.destroy(() => undefined);
        res.status(401).json({
          error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
        });
        return;
      }

      res.locals.currentUser = toPublicUser(user);
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const user = res.locals.currentUser;
    if (!user) {
      res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
      });
      return;
    }

    if (!allowedRoles.includes(user.role)) {
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Rôle insuffisant.' },
      });
      return;
    }

    next();
  };
}
