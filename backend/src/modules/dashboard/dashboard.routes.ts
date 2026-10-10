import { Router } from 'express';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication } from '../../middleware/auth.js';
import type { DashboardSummaryStore } from './dashboard.types.js';

export function createDashboardRouter(dashboard: DashboardSummaryStore, users: UserStore) {
  const router = Router();

  router.get('/summary', requireAuthentication(users), async (_req, res, next) => {
    try {
      res.status(200).json({ summary: await dashboard.getSummary() });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
