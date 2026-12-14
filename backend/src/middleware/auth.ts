import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { UserStore } from '../db/users.js';
import { toPublicUser } from '../db/users.js';
import type { UserDocument, UserRole } from '../db/users.js';
import { logSecurityEvent, requestContext } from '../shared/security-log.js';

declare global {
  namespace Express {
    interface Locals {
      currentUser?: ReturnType<typeof toPublicUser>;
    }
  }
}

/**
 * Mission 24C (M24A-05) : empreinte courte du hachage du mot de passe, enregistrée dans la session
 * à la connexion. Quand le mot de passe change (par l'utilisateur ou par un administrateur), le
 * hachage change : toutes les sessions ouvertes avec l'ancien mot de passe sont refusées, sans
 * avoir à parcourir le magasin de sessions ni à ajouter un champ aux comptes.
 * Mission AUTH-03 : `sessionEpoch`, renouvelé quand l'adresse e-mail change, produit le même effet.
 * Il est absent des autres comptes : leur empreinte, donc leurs sessions, ne changent pas.
 * (Le hachage Argon2 est salé ; son empreinte SHA-256 ne permet pas de le retrouver.)
 */
export function credentialTagFor({ passwordHash, sessionEpoch }: Pick<UserDocument, 'passwordHash' | 'sessionEpoch'>): string {
  const hash = createHash('sha256').update(passwordHash);
  if (sessionEpoch) hash.update(`\n${sessionEpoch}`);
  return hash.digest('hex').slice(0, 32);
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
      // Les sessions créées par la connexion portent toujours credentialTag (sinon l'application
      // les a déjà refusées, voir enforceSessionLifetime) ; un écart signifie un mot de passe changé.
      const credentialsChanged = user !== null && req.session.credentialTag !== undefined
        && req.session.credentialTag !== credentialTagFor(user);
      if (!user || !user.active || credentialsChanged) {
        logSecurityEvent('auth.session.revoked', {
          level: 'warn',
          ...requestContext(req),
          userId,
          reason: !user ? 'account_missing' : !user.active ? 'account_inactive' : 'credentials_changed',
        });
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
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = res.locals.currentUser;
    if (!user) {
      res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' },
      });
      return;
    }

    if (!allowedRoles.includes(user.role)) {
      logSecurityEvent('access.forbidden', { level: 'warn', ...requestContext(req), userId: user.id, role: user.role });
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Rôle insuffisant.' },
      });
      return;
    }

    next();
  };
}
