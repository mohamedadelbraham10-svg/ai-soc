import { ObjectId, type Collection, type Db, type Filter } from 'mongodb';
import type { NormalizedNetworkEvent } from '../imports/imports.types.js';
import type { EventDto, EventFilters, EventListOptions, EventPage, EventsStore } from './events.types.js';

const eventProjection = {
  _id: 1,
  importId: 1,
  recordNumber: 1,
  profile: 1,
  kind: 1,
  observedAt: 1,
  ingestedAt: 1,
  'source.ip': 1,
  'source.port': 1,
  'destination.ip': 1,
  'destination.port': 1,
  protocol: 1,
  'flow.bytes': 1,
  'flow.packets': 1,
  'flow.durationMs': 1,
  'event.type': 1,
  'event.severity': 1,
  'event.action': 1,
  'event.message': 1,
} as const;

export class EventsRepository implements EventsStore {
  constructor(private readonly db: Db) {}

  private get events(): Collection<NormalizedNetworkEvent> {
    return this.db.collection<NormalizedNetworkEvent>('network_events');
  }

  async list(options: EventListOptions): Promise<EventPage> {
    const filter = toMongoFilter(options.filters);
    if (options.before) filter._id = { $lt: options.before };

    const documents = await this.events
      .find(filter, { projection: eventProjection })
      .sort({ _id: -1 })
      .limit(options.limit + 1)
      .toArray();

    const hasMore = documents.length > options.limit;
    const pageDocuments = hasMore ? documents.slice(0, options.limit) : documents;
    return {
      events: pageDocuments.map(toEventDto),
      nextCursor: hasMore ? pageDocuments.at(-1)!._id.toHexString() : null,
    };
  }

  async findById(id: ObjectId): Promise<EventDto | null> {
    const document = await this.events.findOne({ _id: id }, { projection: eventProjection });
    return document ? toEventDto(document) : null;
  }
}

function toMongoFilter(filters: EventFilters): Filter<NormalizedNetworkEvent> {
  const filter: Filter<NormalizedNetworkEvent> = {};
  if (filters.profile !== undefined) filter.profile = filters.profile;
  if (filters.kind !== undefined) filter.kind = filters.kind;
  if (filters.importId !== undefined) filter.importId = filters.importId;
  if (filters.protocol !== undefined) filter.protocol = filters.protocol;
  if (filters.severity !== undefined) filter['event.severity'] = filters.severity;
  if (filters.eventType !== undefined) filter['event.type'] = filters.eventType;
  if (filters.sourceIp !== undefined) filter['source.ip'] = filters.sourceIp;
  if (filters.destinationIp !== undefined) filter['destination.ip'] = filters.destinationIp;

  if (filters.from !== undefined || filters.to !== undefined) {
    const observedAt: { $gte?: Date; $lte?: Date } = {};
    if (filters.from !== undefined) observedAt.$gte = filters.from;
    if (filters.to !== undefined) observedAt.$lte = filters.to;
    filter.observedAt = observedAt;
  }
  return filter;
}

function toEventDto(document: NormalizedNetworkEvent): EventDto {
  return {
    id: document._id.toHexString(),
    importId: document.importId.toHexString(),
    recordNumber: document.recordNumber,
    profile: document.profile,
    kind: document.kind,
    observedAt: document.observedAt.toISOString(),
    ingestedAt: document.ingestedAt.toISOString(),
    ...(document.source === undefined ? {} : {
      source: {
        ip: document.source.ip,
        ...(document.source.port === undefined ? {} : { port: document.source.port }),
      },
    }),
    ...(document.destination === undefined ? {} : {
      destination: {
        ip: document.destination.ip,
        ...(document.destination.port === undefined ? {} : { port: document.destination.port }),
      },
    }),
    ...(document.protocol === undefined ? {} : { protocol: document.protocol }),
    ...(document.flow === undefined ? {} : {
      flow: {
        ...(document.flow.bytes === undefined ? {} : { bytes: document.flow.bytes }),
        ...(document.flow.packets === undefined ? {} : { packets: document.flow.packets }),
        ...(document.flow.durationMs === undefined ? {} : { durationMs: document.flow.durationMs }),
      },
    }),
    ...(document.event === undefined ? {} : {
      event: {
        ...(document.event.type === undefined ? {} : { type: document.event.type }),
        ...(document.event.severity === undefined ? {} : { severity: document.event.severity }),
        ...(document.event.action === undefined ? {} : { action: document.event.action }),
        ...(document.event.message === undefined ? {} : { message: document.event.message }),
      },
    }),
  };
}
