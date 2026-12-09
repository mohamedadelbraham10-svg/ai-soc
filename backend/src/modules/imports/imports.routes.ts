import Busboy from 'busboy';
import { ObjectId } from 'mongodb';
import rateLimit from 'express-rate-limit';
import { Router, type Request } from 'express';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import type { UserStore } from '../../db/users.js';
import { requireAuthentication, requireRole } from '../../middleware/auth.js';
import { logSecurityEvent, requestContext } from '../../shared/security-log.js';
import { ImportProcessingError } from './import-error.js';
import { importLimits } from './import-limits.js';
import {
  createImportQuerySchema,
} from './imports.schemas.js';
import { importProfiles } from './profiles.js';
import { ImportsRepository, toPublicImport } from './imports.repository.js';
import { ImportsService } from './imports.service.js';

const maxMultipartOverhead = 128 * 1024;
const importQueryPaginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: z.string().regex(/^[a-f\d]{24}$/i).optional(),
}).strict();

export function createImportsRouter(repository: ImportsRepository, users: UserStore) {
  const router = Router();
  const service = new ImportsService(repository);
  const activeUserIds = new Set<string>();
  // Mission 24C (M24A-01) : limite par compte authentifié et non plus par adresse IP. Derrière un
  // proxy, tous les utilisateurs partageaient la même adresse : 5 imports suffisaient à bloquer
  // tout le monde. Le limiteur est placé après requireAuthentication : l'utilisateur est connu.
  const importRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    keyGenerator: (_req, res) => `user:${String(res.locals.currentUser?.id ?? 'unknown')}`,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: { code: 'IMPORT_RATE_LIMITED', message: 'Trop d’imports. Réessaie plus tard.' } },
    handler: (req, res, _next, options) => {
      // Mission 24C (M24A-08) : blocage journalisé.
      logSecurityEvent('imports.rate_limited', {
        level: 'warn',
        ...requestContext(req),
        ...(res.locals.currentUser ? { userId: res.locals.currentUser.id } : {}),
      });
      res.status(options.statusCode).json(options.message);
    },
  });

  router.get('/profiles', requireAuthentication(users), (_req, res) => {
    res.status(200).json({ profiles: importProfiles });
  });

  router.get('/', requireAuthentication(users), async (req, res, next) => {
    try {
      const query = importQueryPaginationSchema.safeParse(req.query);
      if (!query.success) {
        res.status(400).json({
          error: { code: 'INVALID_QUERY', message: 'Les paramètres de pagination sont invalides.' },
        });
        return;
      }
      const before = query.data.before ? new ObjectId(query.data.before) : undefined;
      const documents = await repository.list(query.data.limit, before);
      res.status(200).json({
        imports: documents.map(toPublicImport),
        nextCursor: documents.length === query.data.limit ? documents.at(-1)?._id.toHexString() : null,
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/:importId', requireAuthentication(users), async (req, res, next) => {
    try {
      const document = await repository.findByIdString(String(req.params.importId ?? ''));
      if (!document) {
        res.status(404).json({ error: { code: 'IMPORT_NOT_FOUND', message: 'Import introuvable.' } });
        return;
      }
      res.status(200).json({ import: toPublicImport(document) });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/',
    requireAuthentication(users),
    requireRole('admin', 'analyst'),
    importRateLimit,
    async (req, res, next) => {
      const userId = res.locals.currentUser?.id;
      if (!userId) {
        res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' } });
        return;
      }
      if (activeUserIds.has(userId)) {
        res.status(429).json({
          error: { code: 'IMPORT_ALREADY_RUNNING', message: 'Un import est déjà en cours pour ce compte.' },
        });
        return;
      }

      activeUserIds.add(userId);
      let documentId: ObjectId | undefined;
      try {
        const query = createImportQuerySchema.safeParse(req.query);
        if (!query.success) {
          res.status(400).json({ error: { code: 'INVALID_IMPORT_OPTIONS', message: 'Le nom, le format ou le profil est invalide.' } });
          return;
        }

        if (!/^multipart\/form-data\s*;/i.test(req.get('content-type') ?? '')) {
          res.status(415).json({ error: { code: 'MULTIPART_REQUIRED', message: 'Envoie un fichier multipart/form-data.' } });
          return;
        }
        const contentLength = Number(req.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > importLimits.maxFileBytes + maxMultipartOverhead) {
          res.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'Le fichier dépasse la limite de 25 Mio.' } });
          return;
        }

        const document = await repository.create({
          createdBy: new ObjectId(userId),
          ...query.data,
        });
        documentId = document._id;

        const completed = await receiveUpload(req, service, document, query.data.format, query.data.profile);
        res.status(201).json({ import: toPublicImport(completed) });
      } catch (error) {
        if (!(error instanceof ImportProcessingError)) {
          if (documentId) {
            const current = await repository.findById(documentId).catch(() => null);
            if (current?.status === 'processing') {
              await repository.failAndCleanup(documentId, {
                recordCount: current.recordCount,
                acceptedCount: current.acceptedCount,
                rejectedCount: current.rejectedCount,
                errorCount: current.errorCount,
                errors: current.errors,
                errorsTruncated: current.errorsTruncated,
                fileSizeBytes: current.fileSizeBytes,
              }, {
                code: 'IMPORT_FAILED',
                message: 'Une erreur interne a interrompu l’import.',
              }).catch(() => undefined);
            }
          }
          next(error);
          return;
        }

        let failedImport = documentId ? await repository.findById(documentId).catch(() => null) : null;
        if (
          documentId &&
          failedImport &&
          (failedImport.status === 'processing' || failedImport.status === 'completed' || failedImport.cleanupPending)
        ) {
          failedImport = await repository.failAndCleanup(documentId, {
            recordCount: failedImport.recordCount,
            acceptedCount: failedImport.acceptedCount,
            rejectedCount: failedImport.rejectedCount,
            errorCount: failedImport.errorCount,
            errors: failedImport.errors,
            errorsTruncated: failedImport.errorsTruncated,
            fileSizeBytes: failedImport.fileSizeBytes,
          }, {
            code: error.code,
            message: error.message,
          }).catch(() => null);
        }

        res.status(error.statusCode).json({
          error: { code: error.code, message: error.message },
          ...(failedImport ? { import: toPublicImport(failedImport) } : {}),
        });
      } finally {
        activeUserIds.delete(userId);
      }
    },
  );

  return router;
}

async function receiveUpload(
  request: Request,
  service: ImportsService,
  document: Awaited<ReturnType<ImportsRepository['create']>>,
  format: 'csv' | 'jsonl',
  profile: 'network-flow-v1' | 'security-event-v1',
) {
  return new Promise<Awaited<ReturnType<ImportsService['processFile']>>>((resolve, reject) => {
    let parser: ReturnType<typeof Busboy>;
    try {
      parser = Busboy({
        headers: request.headers,
        preservePath: false,
        limits: {
          fileSize: importLimits.maxFileBytes,
          files: 1,
          fields: 0,
          parts: 2,
          fieldNameSize: 100,
          fieldSize: 1024,
          headerPairs: 20,
        },
      });
    } catch {
      reject(new ImportProcessingError('INVALID_MULTIPART', 'La requête multipart est invalide.', 400));
      return;
    }

    let fileSeen = false;
    let fatalError: ImportProcessingError | undefined;
    let uploadFile: (Readable & { truncated?: boolean }) | undefined;
    let processing: Promise<{ document?: Awaited<ReturnType<ImportsService['processFile']>>; error?: unknown }> | undefined;

    const setFatal = (error: ImportProcessingError) => {
      fatalError ??= error;
      if (uploadFile && !processing) uploadFile.resume();
      if (fatalError.code === 'REQUEST_ABORTED') uploadFile?.destroy();
    };

    parser.on('file', (fieldName, stream, info) => {
      fileSeen = true;
      uploadFile = stream;
      if (fatalError) {
        stream.resume();
        return;
      }
      if (fieldName !== 'file') {
        setFatal(new ImportProcessingError('UNEXPECTED_FILE_FIELD', 'Le champ fichier multipart doit s’appeler « file ».', 400));
        return;
      }
      if (info.filename.toLowerCase().endsWith('.zip')) {
        setFatal(new ImportProcessingError('ZIP_NOT_SUPPORTED', 'Les fichiers ZIP ne sont pas acceptés.', 415));
        return;
      }

      processing = service.processFile({ document, format, profile, file: stream }).then(
        (result) => ({ document: result }),
        (error: unknown) => ({ error }),
      );
    });

    parser.on('field', () => {
      setFatal(new ImportProcessingError('UNEXPECTED_MULTIPART_FIELD', 'Seul le champ fichier est accepté dans le formulaire.', 400));
    });
    parser.on('fieldsLimit', () => {
      setFatal(new ImportProcessingError('UNEXPECTED_MULTIPART_FIELD', 'Seul le champ fichier est accepté dans le formulaire.', 400));
    });
    parser.on('filesLimit', () => {
      setFatal(new ImportProcessingError('MULTIPLE_FILES', 'Un seul fichier peut être importé à la fois.', 400));
    });
    parser.on('partsLimit', () => {
      setFatal(new ImportProcessingError('UNEXPECTED_MULTIPART_PART', 'La requête contient trop de parties.', 400));
    });
    parser.on('error', () => {
      setFatal(new ImportProcessingError('INVALID_MULTIPART', 'La requête multipart est invalide.', 400));
    });

    const onAborted = () => {
      setFatal(new ImportProcessingError('REQUEST_ABORTED', 'Le transfert du fichier a été interrompu.', 400));
    };
    request.once('aborted', onAborted);

    parser.once('close', async () => {
      request.off('aborted', onAborted);
      if (fatalError) {
        await processing;
        reject(fatalError);
        return;
      }
      if (!fileSeen) {
        reject(new ImportProcessingError('FILE_REQUIRED', 'Le formulaire doit contenir un fichier.', 400));
        return;
      }
      const outcome = await processing;
      if (!outcome) {
        reject(new ImportProcessingError('FILE_REQUIRED', 'Le formulaire doit contenir un fichier.', 400));
      } else if (outcome.error) {
        reject(outcome.error);
      } else if (outcome.document) {
        resolve(outcome.document);
      }
    });

    request.pipe(parser);
  });
}
