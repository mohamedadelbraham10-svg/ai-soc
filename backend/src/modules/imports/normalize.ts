import { ObjectId } from 'mongodb';
import { networkFlowRecordSchema, securityEventRecordSchema } from './imports.schemas.js';
import type { ImportProfile, NormalizedNetworkEvent } from './imports.types.js';
import type { RecordValidationError } from './import-error.js';

export type NormalizeContext = {
  importId: ObjectId;
  recordNumber: number;
  ingestedAt?: Date;
};

export type NormalizeResult =
  | { success: true; event: NormalizedNetworkEvent }
  | { success: false; error: RecordValidationError };

export function normalizeRecord(
  profile: ImportProfile,
  raw: unknown,
  context: NormalizeContext,
): NormalizeResult {
  if (!isPlainRecord(raw)) {
    return {
      success: false,
      error: { code: 'INVALID_RECORD', message: 'Chaque enregistrement doit être un objet de champs simples.' },
    };
  }

  const compacted = omitBlankOptionalValues(raw);
  if (profile === 'network-flow-v1') {
    const parsed = networkFlowRecordSchema.safeParse(compacted);
    if (!parsed.success) return invalidRecordResult(parsed.error.issues[0]);

    const record = parsed.data;
    const base = makeEventBase(profile, record.timestamp, context);
    return {
      success: true,
      event: {
        ...base,
        kind: 'network_flow',
        source: { ip: record.source_ip, ...(record.source_port === undefined ? {} : { port: record.source_port }) },
        destination: {
          ip: record.destination_ip,
          ...(record.destination_port === undefined ? {} : { port: record.destination_port }),
        },
        protocol: record.protocol,
        flow: {
          ...(record.bytes === undefined ? {} : { bytes: record.bytes }),
          ...(record.packets === undefined ? {} : { packets: record.packets }),
          ...(record.duration_ms === undefined ? {} : { durationMs: record.duration_ms }),
        },
      },
    };
  }

  const parsed = securityEventRecordSchema.safeParse(compacted);
  if (!parsed.success) return invalidRecordResult(parsed.error.issues[0]);

  const record = parsed.data;
  const base = makeEventBase(profile, record.timestamp, context);
  return {
    success: true,
    event: {
      ...base,
      kind: 'security_event',
      ...(record.source_ip === undefined ? {} : { source: { ip: record.source_ip } }),
      ...(record.destination_ip === undefined ? {} : { destination: { ip: record.destination_ip } }),
      ...(record.protocol === undefined ? {} : { protocol: record.protocol }),
      event: {
        type: record.event_type,
        severity: record.severity,
        ...(record.action === undefined ? {} : { action: record.action }),
        ...(record.message === undefined ? {} : { message: record.message }),
      },
    },
  };
}

function makeEventBase(
  profile: ImportProfile,
  timestamp: string,
  context: NormalizeContext,
) {
  return {
    _id: new ObjectId(),
    importId: context.importId,
    recordNumber: context.recordNumber,
    profile,
    observedAt: new Date(timestamp),
    ingestedAt: context.ingestedAt ?? new Date(),
  };
}

function invalidRecordResult(issue: { code: string; path: PropertyKey[]; message: string } | undefined): NormalizeResult {
  const field = typeof issue?.path[0] === 'string' ? issue.path[0] : undefined;
  return {
    success: false,
    error: {
      code: 'INVALID_FIELD',
      field,
      message: validationMessage(issue?.code, issue?.message),
    },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function omitBlankOptionalValues(raw: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value.trim() === '') continue;
    result[key] = value;
  }
  return result;
}

function validationMessage(code: string | undefined, message: string | undefined): string {
  if (message && /[À-ÿ]/u.test(message)) return message;
  switch (code) {
    case 'unrecognized_keys':
      return 'Le profil contient un champ non autorisé.';
    case 'invalid_type':
      return 'Le type de valeur ne convient pas.';
    case 'invalid_value':
      return 'La valeur n’appartient pas aux valeurs autorisées.';
    case 'too_small':
    case 'too_big':
      return 'La valeur est hors des limites autorisées.';
    case 'custom':
      return message ?? 'La valeur est invalide.';
    default:
      return 'La valeur ne respecte pas le profil choisi.';
  }
}
