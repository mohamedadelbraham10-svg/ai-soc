export const importLimits = {
  maxFileBytes: 25 * 1024 * 1024,
  maxRecords: 100_000,
  maxJsonlRecordBytes: 64 * 1024,
  maxCsvRecordCharacters: 64 * 1024,
  maxColumns: 20,
  batchSize: 500,
  maxStoredErrors: 100,
  maxConcurrentPerUser: 1,
} as const;
