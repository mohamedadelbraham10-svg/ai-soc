import { Transform, type TransformCallback, type Readable } from 'node:stream';
import { ObjectId } from 'mongodb';
import { ImportProcessingError, type RecordValidationError } from './import-error.js';
import { importLimits } from './import-limits.js';
import { normalizeRecord } from './normalize.js';
import { parseCsv } from './parsers/csv.parser.js';
import { parseJsonl } from './parsers/jsonl.parser.js';
import { ImportsRepository, type ImportCounters } from './imports.repository.js';
import type {
  ImportDocument,
  ImportErrorSummary,
  ImportFormat,
  ImportProfile,
  NormalizedNetworkEvent,
} from './imports.types.js';

type ImportFileStream = Readable & { truncated?: boolean };

class ByteCounter extends Transform {
  byteCount = 0;

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.byteCount += chunk.length;
    callback(null, chunk);
  }
}

export class ImportsService {
  constructor(private readonly repository: ImportsRepository) {}

  async processFile(input: {
    document: ImportDocument;
    format: ImportFormat;
    profile: ImportProfile;
    file: ImportFileStream;
  }): Promise<ImportDocument> {
    const { document, format, profile, file } = input;
    const byteCounter = new ByteCounter();
    const batch: NormalizedNetworkEvent[] = [];
    const errors: ImportErrorSummary[] = [];
    let recordCount = 0;
    let acceptedCount = 0;
    let rejectedCount = 0;
    let errorCount = 0;
    let processedSinceCheckpoint = 0;
    let errorsTruncated = false;

    const counters = (): ImportCounters => ({
      recordCount,
      acceptedCount,
      rejectedCount,
      errorCount,
      errors: [...errors],
      errorsTruncated,
      fileSizeBytes: byteCounter.byteCount,
    });

    const rejectRecord = (error: RecordValidationError, recordNumber: number, lineNumber?: number) => {
      rejectedCount += 1;
      errorCount += 1;
      if (errors.length >= importLimits.maxStoredErrors) {
        errorsTruncated = true;
        return;
      }
      errors.push({
        recordNumber,
        ...(lineNumber === undefined ? {} : { lineNumber }),
        ...(error.field === undefined ? {} : { field: error.field }),
        code: error.code,
        message: error.message,
      });
    };

    const flush = async () => {
      if (batch.length === 0) return;
      const pending = batch.splice(0, batch.length);
      await this.repository.insertEvents(pending);
      acceptedCount += pending.length;
    };

    try {
      file.pipe(byteCounter);
      const records = format === 'csv'
        ? parseCsv(byteCounter, profile)
        : parseJsonl(byteCounter);

      for await (const record of records) {
        recordCount = record.recordNumber;
        if ('parseError' in record && record.parseError) {
          rejectRecord(
            { code: 'INVALID_JSON_LINE', message: 'Cette ligne ne contient pas un objet JSON valide.' },
            record.recordNumber,
            record.lineNumber,
          );
        } else {
          const normalized = normalizeRecord(profile, record.raw, {
            importId: document._id,
            recordNumber: record.recordNumber,
          });
          if (normalized.success) batch.push(normalized.event);
          else rejectRecord(normalized.error, record.recordNumber, 'lineNumber' in record ? record.lineNumber : undefined);
        }

        processedSinceCheckpoint += 1;
        if (batch.length >= importLimits.batchSize) await flush();
        if (processedSinceCheckpoint >= importLimits.batchSize) {
          await this.repository.updateProgress(document._id, counters());
          processedSinceCheckpoint = 0;
        }
      }

      if (file.truncated) {
        throw new ImportProcessingError('FILE_TOO_LARGE', 'Le fichier dépasse la limite de 25 Mio.', 413);
      }
      if (recordCount === 0) {
        throw new ImportProcessingError('EMPTY_FILE', 'Le fichier ne contient aucun enregistrement.');
      }

      await flush();
      await this.repository.updateProgress(document._id, counters());
      const completed = await this.repository.finish(document._id, counters());
      if (!completed) throw new Error('Import introuvable après son traitement.');
      return completed;
    } catch (error) {
      file.destroy();
      byteCounter.destroy();
      const importError = file.truncated
        ? new ImportProcessingError('FILE_TOO_LARGE', 'Le fichier dépasse la limite de 25 Mio.', 413)
        : error instanceof ImportProcessingError
          ? error
          : new ImportProcessingError('STORAGE_OR_STREAM_ERROR', 'Le traitement a échoué ; aucun événement de cet import ne sera conservé.', 500);

      await this.repository.failAndCleanup(document._id, counters(), {
        ...(recordCount === 0 ? {} : { recordNumber: recordCount }),
        code: importError.code,
        message: importError.message,
      });
      throw importError;
    }
  }
}
