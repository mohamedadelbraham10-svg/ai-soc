import { apiRequest } from '../../lib/api';

export type EventRecord = {
  id: string;
  importId: string;
  recordNumber: number;
  profile: 'network-flow-v1' | 'security-event-v1';
  kind: 'network_flow' | 'security_event';
  observedAt: string;
  ingestedAt: string;
  source?: { ip: string; port?: number };
  destination?: { ip: string; port?: number };
  protocol?: 'tcp' | 'udp' | 'icmp' | 'icmpv6' | 'other';
  flow?: { bytes?: number; packets?: number; durationMs?: number };
  event?: { type?: string; severity?: 'info' | 'low' | 'medium' | 'high' | 'critical'; action?: string; message?: string };
};

export type EventFilters = {
  profile?: EventRecord['profile'];
  kind?: EventRecord['kind'];
  importId?: string;
  protocol?: NonNullable<EventRecord['protocol']>;
  severity?: NonNullable<NonNullable<EventRecord['event']>['severity']>;
  eventType?: string;
  sourceIp?: string;
  destinationIp?: string;
  from?: string;
  to?: string;
};

export type EventPage = { events: EventRecord[]; nextCursor: string | null };

export async function fetchEvents(filters: EventFilters = {}, before?: string): Promise<EventPage> {
  const params = new URLSearchParams({ limit: '20' });
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  if (before) params.set('before', before);
  return apiRequest<EventPage>(`/events?${params.toString()}`);
}

export async function fetchEvent(eventId: string): Promise<EventRecord> {
  const response = await apiRequest<{ event: EventRecord }>(`/events/${encodeURIComponent(eventId)}`);
  return response.event;
}
