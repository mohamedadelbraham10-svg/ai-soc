import { Router } from 'express';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication } from '../../middleware/auth.js';
import { EventsService } from './events.service.js';
import { eventIdParamSchema, eventsListQuerySchema } from './events.schemas.js';
import type { EventsStore } from './events.types.js';

export function createEventsRouter(events: EventsStore, users: UserStore) {
  const router = Router();
  const service = new EventsService(events);

  router.get('/', requireAuthentication(users), async (req, res, next) => {
    const query = eventsListQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({
        error: { code: 'INVALID_QUERY', message: 'Les filtres ou la pagination sont invalides.' },
      });
      return;
    }

    try {
      res.status(200).json(await service.list(query.data));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:eventId', requireAuthentication(users), async (req, res, next) => {
    const params = eventIdParamSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({
        error: { code: 'INVALID_EVENT_ID', message: 'L’identifiant de l’événement est invalide.' },
      });
      return;
    }

    try {
      const event = await service.findById(params.data.eventId);
      if (!event) {
        res.status(404).json({
          error: { code: 'EVENT_NOT_FOUND', message: 'Événement introuvable.' },
        });
        return;
      }
      res.status(200).json({ event });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
