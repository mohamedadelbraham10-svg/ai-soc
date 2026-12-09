import type { NextFunction, Request, Response } from 'express';
import { logSecurityEvent, requestContext } from '../shared/security-log.js';

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

export function requireSameOrigin(frontendOrigin: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (safeMethods.has(req.method)) {
      next();
      return;
    }

    const origin = req.get('origin');
    const guardHeader = req.get('x-csrf-guard');
    if (origin !== frontendOrigin || guardHeader !== '1') {
      logSecurityEvent('access.csrf_rejected', { level: 'warn', ...requestContext(req) });
      res.status(403).json({
        error: {
          code: 'CSRF_REJECTED',
          message: 'Origine de requête non autorisée.',
        },
      });
      return;
    }

    next();
  };
}

/**
 * Mission 24C (M24A-04) : aucune réponse de l'API ne doit rester dans le cache du navigateur ou
 * d'un intermédiaire (poste partagé, proxy). Posé avant toutes les routes de /api/v1, y compris
 * les réponses d'erreur ; `Pragma` couvre les caches HTTP/1.0.
 */
export function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
}
