import { Readable } from 'node:stream';
import { ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/modules/imports/parsers/csv.parser.js';
import { parseJsonl } from '../src/modules/imports/parsers/jsonl.parser.js';
import { ImportProcessingError } from '../src/modules/imports/import-error.js';
import { normalizeRecord } from '../src/modules/imports/normalize.js';
import { importLimits } from '../src/modules/imports/import-limits.js';

const importId = new ObjectId();

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const item of source) result.push(item);
  return result;
}

describe('parseurs et normalisation des imports', () => {
  it('parse un CSV réseau avec un BOM et valide ses colonnes', async () => {
    const csv = [
      '\uFEFFtimestamp,source_ip,destination_ip,protocol,source_port,bytes',
      '2026-09-25T10:00:00Z,192.0.2.1,198.51.100.7,TCP,5353,91',
    ].join('\n');

    await expect(collect(parseCsv(Readable.from([Buffer.from(csv)]), 'network-flow-v1'))).resolves.toEqual([
      {
        recordNumber: 1,
        raw: {
          timestamp: '2026-09-25T10:00:00Z',
          source_ip: '192.0.2.1',
          destination_ip: '198.51.100.7',
          protocol: 'TCP',
          source_port: '5353',
          bytes: '91',
        },
      },
    ]);
  });

  it('refuse les colonnes inconnues ou manquantes dans le CSV', async () => {
    const csv = 'timestamp,source_ip,destination_ip,protocol,command\n2026-09-25T10:00:00Z,192.0.2.1,198.51.100.7,tcp,whoami';
    await expect(collect(parseCsv(Readable.from([csv]), 'network-flow-v1'))).rejects.toMatchObject({
      code: 'INVALID_HEADER',
    });
  });

  it('continue après une ligne JSONL mal formée et conserve son numéro', async () => {
    const jsonl = [
      '{"timestamp":"2026-09-25T10:00:00Z","event_type":"alert","severity":"high"}',
      '{not-json}',
      '',
    ].join('\n');

    await expect(collect(parseJsonl(Readable.from([Buffer.from(jsonl)]))).then((records) =>
      records.map(({ recordNumber, lineNumber, parseError }) => ({ recordNumber, lineNumber, parseError })),
    )).resolves.toEqual([
      { recordNumber: 1, lineNumber: 1, parseError: undefined },
      { recordNumber: 2, lineNumber: 2, parseError: true },
    ]);
  });

  it('refuse les lignes JSONL trop longues et les signatures ZIP', async () => {
    await expect(
      collect(parseJsonl(Readable.from([Buffer.from(' '.repeat(64 * 1024 + 1))]))),
    ).rejects.toMatchObject({ code: 'RECORD_TOO_LARGE' });

    await expect(
      collect(parseJsonl(Readable.from([Buffer.from([0x50, 0x4b, 0x03, 0x04])]))),
    ).rejects.toMatchObject({ code: 'ZIP_NOT_SUPPORTED' });
  });

  it('refuse un encodage non UTF-8 sans tenter de le réparer', async () => {
    const invalidUtf8 = Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);
    await expect(collect(parseJsonl(Readable.from([invalidUtf8])))).rejects.toBeInstanceOf(ImportProcessingError);
  });

  it('interrompt un flux qui dépasse le nombre maximal de lignes sans charger le fichier en mémoire', async () => {
    const header = 'timestamp,source_ip,destination_ip,protocol\n';
    const row = '2026-09-25T10:00:00Z,192.0.2.1,198.51.100.7,tcp\n';
    async function* csvChunks() {
      yield Buffer.from(header);
      const chunk = Buffer.from(row.repeat(1_000));
      for (let index = 0; index < Math.ceil((importLimits.maxRecords + 1) / 1_000); index += 1) yield chunk;
    }

    let seen = 0;
    await expect(async () => {
      for await (const _record of parseCsv(Readable.from(csvChunks()), 'network-flow-v1')) seen += 1;
    }).rejects.toMatchObject({ code: 'TOO_MANY_ROWS' });
    expect(seen).toBe(importLimits.maxRecords);
  });

  it('normalise un flux, convertit les nombres et rejette une adresse IP invalide', () => {
    const valid = normalizeRecord('network-flow-v1', {
      timestamp: '2026-09-25T10:00:00Z',
      source_ip: '192.0.2.1',
      destination_ip: '198.51.100.7',
      protocol: 'TCP',
      source_port: '5353',
      bytes: '91',
    }, { importId, recordNumber: 1 });

    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.event).toMatchObject({
        kind: 'network_flow',
        source: { ip: '192.0.2.1', port: 5353 },
        flow: { bytes: 91 },
        protocol: 'tcp',
      });
    }

    expect(normalizeRecord('network-flow-v1', {
      timestamp: '2026-09-25T10:00:00Z',
      source_ip: 'not-an-ip',
      destination_ip: '198.51.100.7',
      protocol: 'tcp',
    }, { importId, recordNumber: 2 })).toMatchObject({ success: false, error: { field: 'source_ip' } });
  });

  it('normalise un événement de sécurité en schéma commun', () => {
    const normalized = normalizeRecord('security-event-v1', {
      timestamp: '2026-09-25T10:00:00+01:00',
      event_type: 'auth_failure',
      severity: 'HIGH',
      message: 'Échec de connexion',
    }, { importId, recordNumber: 3 });

    expect(normalized).toMatchObject({
      success: true,
      event: {
        kind: 'security_event',
        observedAt: new Date('2026-09-25T09:00:00Z'),
        event: { type: 'auth_failure', severity: 'high', message: 'Échec de connexion' },
      },
    });
  });

  it('rejette une propriété prototype sans polluer les objets globaux', () => {
    const raw = JSON.parse(
      '{"timestamp":"2026-09-25T10:00:00Z","event_type":"alert","severity":"high","__proto__":{"polluted":true}}',
    ) as unknown;
    expect(normalizeRecord('security-event-v1', raw, { importId, recordNumber: 4 })).toMatchObject({
      success: false,
      error: { code: 'INVALID_FIELD' },
    });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('refuse une date ISO avec un jour de calendrier impossible', () => {
    expect(normalizeRecord('security-event-v1', {
      timestamp: '2026-02-30T10:00:00Z',
      event_type: 'alert',
      severity: 'high',
    }, { importId, recordNumber: 5 })).toMatchObject({
      success: false,
      error: { field: 'timestamp' },
    });
  });
});
