import { ObjectId } from 'mongodb';
import type { EventsListQuery } from './events.schemas.js';
import type { EventFilters, EventPage, EventsStore } from './events.types.js';

export class EventsService {
  constructor(private readonly events: EventsStore) {}

  list(query: EventsListQuery): Promise<EventPage> {
    const filters: EventFilters = {
      ...(query.profile === undefined ? {} : { profile: query.profile }),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.importId === undefined ? {} : { importId: new ObjectId(query.importId) }),
      ...(query.protocol === undefined ? {} : { protocol: query.protocol }),
      ...(query.severity === undefined ? {} : { severity: query.severity }),
      ...(query.eventType === undefined ? {} : { eventType: query.eventType }),
      ...(query.sourceIp === undefined ? {} : { sourceIp: query.sourceIp }),
      ...(query.destinationIp === undefined ? {} : { destinationIp: query.destinationIp }),
      ...(query.from === undefined ? {} : { from: new Date(query.from) }),
      ...(query.to === undefined ? {} : { to: new Date(query.to) }),
    };

    return this.events.list({
      filters,
      limit: query.limit,
      ...(query.before === undefined ? {} : { before: new ObjectId(query.before) }),
    });
  }

  findById(id: string) {
    return this.events.findById(new ObjectId(id));
  }
}
