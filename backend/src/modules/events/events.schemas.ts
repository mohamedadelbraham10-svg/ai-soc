import { isIP } from 'node:net';
import { z } from 'zod';
import { importProfileSchema } from '../imports/imports.schemas.js';

const objectIdString = z.string().regex(/^[a-f\d]{24}$/i);
const timestamp = z.iso.datetime({ offset: true });
const protocolSchema = z.enum(['tcp', 'udp', 'icmp', 'icmpv6', 'other']);
const severitySchema = z.enum(['info', 'low', 'medium', 'high', 'critical']);
const ipAddress = z.string().min(2).max(45).refine((value) => isIP(value) !== 0, 'Adresse IP invalide.');

export const eventsListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: objectIdString.optional(),
  profile: importProfileSchema.optional(),
  kind: z.enum(['network_flow', 'security_event']).optional(),
  importId: objectIdString.optional(),
  protocol: protocolSchema.optional(),
  severity: severitySchema.optional(),
  eventType: z.string().trim().min(1).max(100).optional(),
  sourceIp: ipAddress.optional(),
  destinationIp: ipAddress.optional(),
  from: timestamp.optional(),
  to: timestamp.optional(),
}).strict().superRefine((query, context) => {
  if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) {
    context.addIssue({ code: 'custom', path: ['to'], message: 'La date de fin doit suivre la date de début.' });
  }
  if (
    (query.profile === 'network-flow-v1' && query.kind === 'security_event') ||
    (query.profile === 'security-event-v1' && query.kind === 'network_flow')
  ) {
    context.addIssue({ code: 'custom', path: ['kind'], message: 'Le type ne correspond pas au profil.' });
  }
});

export const eventIdParamSchema = z.object({
  eventId: objectIdString,
}).strict();

export type EventsListQuery = z.infer<typeof eventsListQuerySchema>;
