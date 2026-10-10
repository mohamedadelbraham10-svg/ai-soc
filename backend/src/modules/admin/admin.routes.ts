import { Router } from 'express';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';

export function createAdminRouter(users: UserStore) {
  const router = Router();

  router.get(
    '/status',
    requireAuthentication(users),
    requireRole('admin'),
    async (_req, res, next) => {
      try {
        res.status(200).json({
          status: 'ok',
          userCount: await users.count(),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
