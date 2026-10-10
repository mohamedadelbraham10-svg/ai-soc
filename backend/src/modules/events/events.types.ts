import type { ObjectId } from 'mongodb';
import type { ImportProfile, NormalizedNetworkEvent } from '../imports/imports.types.js';

export type EventKind = NormalizedNetworkEvent['kind'];
export type EventProtocol = NonNullable<NormalizedNetworkEvent['protocol']>;
export type EventSeverity = NonNullable<NonNullable<NormalizedNetworkEvent['event']>['severity']>;

export type EventFilters = {
  profile?: ImportProfile;
  kind?: EventKind;
  importId?: ObjectId;
  protocol?: EventProtocol;
  severity?: EventSeverity;
  eventType?: string;
  sourceIp?: string;
  destinationIp?: string;
  from?: Date;
  to?: Date;
};

export type EventListOptions = {
  filters: EventFilters;
  limit: number;
  before?: ObjectId;
};

export type EventPage = {
  events: EventDto[];
  nextCursor: string | null;
};

export type EventDto = {
  id: string;
  importId: string;
  recordNumber: number;
  profile: ImportProfile;
  kind: EventKind;
  observedAt: string;
  ingestedAt: string;
  source?: NormalizedNetworkEvent['source'];
  destination?: NormalizedNetworkEvent['destination'];
  protocol?: EventProtocol;
  flow?: NormalizedNetworkEvent['flow'];
  event?: NormalizedNetworkEvent['event'];
};

export interface EventsStore {
  list(options: EventListOptions): Promise<EventPage>;
  findById(id: ObjectId): Promise<EventDto | null>;
}
