import { TextDecoder } from 'node:util';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { ImportProcessingError } from '../import-error.js';
import { importLimits } from '../import-limits.js';
import { StrictInputTransform } from '../strict-input.js';

export type JsonlRecord = {
  recordNumber: number;
  lineNumber: number;
  raw?: unknown;
  parseError?: true;
};

export async function* parseJsonl(source: Readable): AsyncGenerator<JsonlRecord> {
  const guard = new StrictInputTransform();
  const runningPipeline = pipeline(source, guard);
  void runningPipeline.catch(() => undefined);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let physicalLine = 0;
  let recordNumber = 0;
  let firstPhysicalLine = true;

  const makeRecord = (bytes: Buffer): JsonlRecord | undefined => {
    physicalLine += 1;
    const lineBytes = bytes.length > 0 && bytes[bytes.length - 1] === 0x0d
      ? bytes.subarray(0, bytes.length - 1)
      : bytes;
    let line = decoder.decode(lineBytes);
    if (firstPhysicalLine && line.startsWith('\uFEFF')) line = line.slice(1);
    firstPhysicalLine = false;
    if (line.trim().length === 0) return undefined;
    recordNumber += 1;
    if (recordNumber > importLimits.maxRecords) {
      throw new ImportProcessingError('TOO_MANY_ROWS', 'Le fichier dépasse la limite de 100 000 enregistrements.', 413);
    }
    try {
      return { recordNumber, lineNumber: physicalLine, raw: JSON.parse(line) as unknown };
    } catch {
      return { recordNumber, lineNumber: physicalLine, parseError: true };
    }
  };

  const appendBounded = (left: Buffer, right: Buffer): Buffer => {
    const combinedLength = left.length + right.length;
    if (combinedLength > importLimits.maxJsonlRecordBytes) {
      throw new ImportProcessingError('RECORD_TOO_LARGE', 'Une ligne dépasse la limite de 64 Kio.', 413);
    }
    return left.length === 0 ? right : Buffer.concat([left, right], combinedLength);
  };

  try {
    for await (const chunkValue of guard) {
      const chunk = Buffer.isBuffer(chunkValue) ? chunkValue : Buffer.from(chunkValue as string);
      let offset = 0;
      while (offset < chunk.length) {
        const newline = chunk.indexOf(0x0a, offset);
        if (newline === -1) {
          pending = appendBounded(pending, chunk.subarray(offset));
          break;
        }

        const lineBytes = appendBounded(pending, chunk.subarray(offset, newline));
        pending = Buffer.alloc(0);
        const record = makeRecord(lineBytes);
        if (record) yield record;
        offset = newline + 1;
      }
    }

    if (pending.length > 0) {
      const record = makeRecord(pending);
      if (record) yield record;
    }
    await runningPipeline;
  } catch (error) {
    source.destroy();
    guard.destroy();
    await runningPipeline.catch(() => undefined);
    if (error instanceof ImportProcessingError) throw error;
    if (error instanceof TypeError) {
      throw new ImportProcessingError('INVALID_UTF8', 'Le fichier doit être encodé en UTF-8 valide.');
    }
    throw error;
  }
}
