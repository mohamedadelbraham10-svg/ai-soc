import { parse } from 'csv-parse';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { getImportProfile } from '../profiles.js';
import { ImportProcessingError } from '../import-error.js';
import { importLimits } from '../import-limits.js';
import type { CsvRecord, ImportProfile } from '../imports.types.js';
import { StrictInputTransform } from '../strict-input.js';

export async function* parseCsv(
  source: Readable,
  profile: ImportProfile,
): AsyncGenerator<{ recordNumber: number; raw: CsvRecord }> {
  const profileDefinition = getImportProfile(profile);
  const allowedHeaders = new Set([
    ...profileDefinition.requiredFields,
    ...profileDefinition.optionalFields,
  ]);
  const guard = new StrictInputTransform();
  let headersValidated = false;
  let headerError: ImportProcessingError | undefined;
  let recordNumber = 0;
  const parser = parse({
    bom: true,
    cast: false,
    columns: (headers: string[]) => {
      headersValidated = true;
      const cleanHeaders = headers.map((header) => header.trim());
      if (cleanHeaders.length === 0 || cleanHeaders.length > importLimits.maxColumns) {
        headerError = new ImportProcessingError('INVALID_HEADER', 'Le nombre de colonnes est invalide.');
      } else if (new Set(cleanHeaders).size !== cleanHeaders.length) {
        headerError = new ImportProcessingError('INVALID_HEADER', 'Le fichier contient des colonnes dupliquées.');
      } else if (cleanHeaders.some((header) => !allowedHeaders.has(header))) {
        headerError = new ImportProcessingError('INVALID_HEADER', 'Le fichier contient une colonne inconnue pour ce profil.');
      } else if (profileDefinition.requiredFields.some((field) => !cleanHeaders.includes(field))) {
        headerError = new ImportProcessingError('INVALID_HEADER', 'Une ou plusieurs colonnes obligatoires sont absentes.');
      }
      return cleanHeaders;
    },
    delimiter: ',',
    max_record_size: importLimits.maxCsvRecordCharacters,
    relax_column_count: false,
    skip_empty_lines: true,
    trim: true,
  });
  const runningPipeline = pipeline(source, guard, parser);
  // Mark the pipeline rejection as observed immediately; the async iterator below
  // still propagates it through its own catch path with a stable import error.
  void runningPipeline.catch(() => undefined);

  try {
    for await (const raw of parser as AsyncIterable<CsvRecord>) {
      if (headerError) throw headerError;
      recordNumber += 1;
      if (recordNumber > importLimits.maxRecords) {
        throw new ImportProcessingError('TOO_MANY_ROWS', 'Le fichier dépasse la limite de 100 000 enregistrements.', 413);
      }
      yield { recordNumber, raw };
    }
    await runningPipeline;
    if (headerError) throw headerError;
    if (!headersValidated) {
      throw new ImportProcessingError('INVALID_FILE', 'Le fichier CSV est vide ou ne contient pas d’en-tête.');
    }
  } catch (error) {
    parser.destroy();
    guard.destroy();
    source.destroy();
    await runningPipeline.catch(() => undefined);
    if (headerError) throw headerError;
    if (error instanceof ImportProcessingError) throw error;
    if (isCsvRecordTooLarge(error)) {
      throw new ImportProcessingError('RECORD_TOO_LARGE', 'Un enregistrement CSV dépasse la limite de 65 536 caractères.', 413);
    }
    throw new ImportProcessingError('MALFORMED_CSV', 'Le contenu ne respecte pas la structure CSV attendue.');
  }
}

function isCsvRecordTooLarge(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'CSV_MAX_RECORD_SIZE';
}
