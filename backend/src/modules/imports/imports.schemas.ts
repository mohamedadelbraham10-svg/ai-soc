import { isIP } from 'node:net';
import { z } from 'zod';

export const importFormatSchema = z.enum(['csv', 'jsonl']);
export const importProfileSchema = z.enum(['network-flow-v1', 'security-event-v1']);

const zonedTimestamp = z.iso.datetime({ offset: true }).max(40);

const ipAddress = z
  .string()
  .trim()
  .min(2)
  .max(45)
  .refine((value) => isIP(value) !== 0, 'Adresse IP invalide.');

function numericInput(min: number, max: number, integer = true) {
  const numberSchema = z.number().finite().min(min).max(max);
  const numericString = integer
    ? z.string().regex(/^\d+$/, 'Valeur numérique invalide.').transform(Number)
    : z
        .string()
        .regex(/^\d+(?:\.\d+)?$/, 'Valeur numérique invalide.')
        .transform(Number);
  const validNumber = integer ? numberSchema.int() : numberSchema;

  return z
    .union([
      validNumber,
      numericString.pipe(numberSchema).pipe(integer ? z.number().int() : numberSchema),
    ])
    .optional();
}

const protocol = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(['tcp', 'udp', 'icmp', 'icmpv6', 'other']));

export const networkFlowRecordSchema = z
  .object({
    timestamp: zonedTimestamp,
    source_ip: ipAddress,
    destination_ip: ipAddress,
    protocol,
    source_port: numericInput(0, 65_535),
    destination_port: numericInput(0, 65_535),
    bytes: numericInput(0, Number.MAX_SAFE_INTEGER),
    packets: numericInput(0, Number.MAX_SAFE_INTEGER),
    duration_ms: numericInput(0, 86_400_000, false),
  })
  .strict();

export const securityEventRecordSchema = z
  .object({
    timestamp: zonedTimestamp,
    event_type: z.string().trim().min(1).max(100),
    severity: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(['info', 'low', 'medium', 'high', 'critical'])),
    source_ip: ipAddress.optional(),
    destination_ip: ipAddress.optional(),
    protocol: protocol.optional(),
    action: z.string().trim().min(1).max(64).optional(),
    message: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict();

export const createImportQuerySchema = z.object({
  logicalName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    // Caractères de contrôle volontairement recherchés : ils sont interdits dans le nom logique.
    // eslint-disable-next-line no-control-regex
    .refine((value) => !/[\\/\u0000-\u001F\u007F]/u.test(value), 'Le nom logique contient des caractères interdits.'),
  format: importFormatSchema,
  profile: importProfileSchema,
}).strict();

export type NetworkFlowRecord = z.infer<typeof networkFlowRecordSchema>;
export type SecurityEventRecord = z.infer<typeof securityEventRecordSchema>;
