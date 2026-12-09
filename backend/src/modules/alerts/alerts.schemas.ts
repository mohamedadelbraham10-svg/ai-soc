import { z } from 'zod';
import { alertPriorities, alertStatuses } from './alerts.types.js';

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i);
const dateSchema = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/**
 * Mission 24C (M24A-07) : profondeur maximale de pagination (page × limit). Au-delà, MongoDB
 * devrait parcourir puis ignorer des milliers de documents à chaque appel ; il faut alors
 * affiner les filtres (dates, statut, priorité). 10 000 = 500 pages de 20 alertes.
 */
export const ALERTS_MAX_PAGINATION_DEPTH = 10_000;

export const alertsListQuerySchema = z.object({
  status: z.enum(alertStatuses).optional(),
  priority: z.enum(alertPriorities).optional(),
  assignedTo: objectIdSchema.optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict().refine(
  (query) => query.from === undefined || query.to === undefined || query.from <= query.to,
  { message: 'La date de début doit précéder la date de fin.' },
).refine(
  (query) => query.page * query.limit <= ALERTS_MAX_PAGINATION_DEPTH,
  { message: 'Pagination trop profonde : affine les filtres.' },
);

export const alertIdParamSchema = z.object({ alertId: objectIdSchema }).strict();

export const updateAlertStatusSchema = z.object({
  status: z.enum(alertStatuses),
  comment: z.string().trim().max(2000).optional(),
  justification: z.string().trim().max(2000).optional(),
}).strict();

export const assignAlertSchema = z.object({
  analystId: objectIdSchema.nullable(),
}).strict();

export const addAlertCommentSchema = z.object({
  text: z.string().trim().min(1).max(2000),
}).strict();

export const reopenAlertSchema = z.object({}).strict();
