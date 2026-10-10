import type { NextFunction, Request, Response } from 'express';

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
