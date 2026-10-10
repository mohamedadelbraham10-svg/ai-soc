export class ImportProcessingError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 422,
  ) {
    super(message);
    this.name = 'ImportProcessingError';
  }
}

export type RecordValidationError = {
  code: string;
  field?: string;
  message: string;
};
