import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError, type ZodType } from 'zod';

export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Le corps de la requête est invalide.',
          details: result.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      });
      return;
    }

    req.body = result.data;
    next();
  };
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Ressource introuvable.' },
  });
};

const bodyParserErrors: Record<string, { status: number; code: string; message: string }> = {
  'entity.too.large': { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Le corps de la requête est trop volumineux.' },
  'charset.unsupported': { status: 415, code: 'UNSUPPORTED_CHARSET', message: 'Le jeu de caractères du corps doit être UTF-8.' },
  'encoding.unsupported': { status: 415, code: 'UNSUPPORTED_ENCODING', message: 'L’encodage du corps de la requête n’est pas pris en charge.' },
  'request.aborted': { status: 400, code: 'REQUEST_ABORTED', message: 'La requête a été interrompue.' },
  'request.size.invalid': { status: 400, code: 'INVALID_REQUEST_BODY', message: 'La taille du corps de la requête est incohérente.' },
};

function bodyParserErrorType(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('type' in error)) return undefined;
  return typeof error.type === 'string' ? error.type : undefined;
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  const requestId = randomUUID();
  if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
    res.status(400).json({
      error: { code: 'INVALID_JSON', message: 'Le corps JSON est invalide.' },
      requestId,
    });
    return;
  }

  // Erreurs de lecture du corps signalées par express.json (body-parser) : ce sont des erreurs
  // du client (4xx). Sans ce traitement, elles tombaient dans le cas générique et renvoyaient 500.
  const errorType = bodyParserErrorType(error);
  const bodyError = errorType !== undefined && Object.hasOwn(bodyParserErrors, errorType)
    ? bodyParserErrors[errorType]
    : undefined;
  if (bodyError) {
    res.status(bodyError.status).json({
      error: { code: bodyError.code, message: bodyError.message },
      requestId,
    });
    return;
  }

  if (error instanceof ZodError) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'La requête est invalide.' },
      requestId,
    });
    return;
  }

  // Ne pas journaliser le corps de la requête, les cookies ou les secrets.
  console.error(`[${requestId}] ${error instanceof Error ? error.name : 'Erreur serveur'}`);
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Une erreur interne est survenue.' },
    requestId,
  });
};
