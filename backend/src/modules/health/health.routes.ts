import { Router } from 'express';
import type { Db } from 'mongodb';

export function createHealthRouter(db: Pick<Db, 'command'>) {
  const router = Router();

  router.get('/', async (_req, res) => {
    try {
      await db.command({ ping: 1 });
      res.status(200).json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  return router;
}
