import { z } from 'zod';

const objectIdString = z.string().regex(/^[a-f\d]{24}$/i);
const timestamp = z.iso.datetime({ offset: true });

const cursorSchema = z.string().max(80).superRefine((value, context) => {
  const separator = value.lastIndexOf('~');
  const date = value.slice(0, separator);
  const id = value.slice(separator + 1);
  if (separator < 0 || !timestamp.safeParse(date).success || !objectIdString.safeParse(id).success) {
    context.addIssue({ code: 'custom', message: 'Curseur de pagination invalide.' });
  }
});

const booleanQuery = z.enum(['true', 'false']).transform((value) => value === 'true');

export const predictionsListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: cursorSchema.optional(),
  eventId: objectIdString.optional(),
  importId: objectIdString.optional(),
  anomaly: booleanQuery.optional(),
  from: timestamp.optional(),
  to: timestamp.optional(),
}).strict().superRefine((query, context) => {
  if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) {
    context.addIssue({ code: 'custom', path: ['to'], message: 'La date de fin doit suivre la date de début.' });
  }
});

export const predictionIdParamSchema = z.object({
  predictionId: objectIdString,
}).strict();

export type PredictionsListQuery = z.infer<typeof predictionsListQuerySchema>;

export function encodePredictionCursor(cursor: { createdAt: Date; id: string }): string {
  return `${cursor.createdAt.toISOString()}~${cursor.id}`;
}

export function decodePredictionCursor(value: string): { createdAt: Date; id: string } {
  const separator = value.lastIndexOf('~');
  return {
    createdAt: new Date(value.slice(0, separator)),
    id: value.slice(separator + 1),
  };
}
