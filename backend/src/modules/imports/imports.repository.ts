import { Db, ObjectId } from 'mongodb';
import type { Collection } from 'mongodb';
import type {
  ImportDocument,
  ImportErrorSummary,
  ImportFormat,
  ImportProfile,
  ImportStatus,
  NormalizedNetworkEvent,
} from './imports.types.js';

export type ImportCounters = {
  recordCount: number;
  acceptedCount: number;
  rejectedCount: number;
  errorCount: number;
  errors: ImportErrorSummary[];
  errorsTruncated: boolean;
  fileSizeBytes: number;
};

export type PublicImport = Omit<ImportDocument, '_id' | 'createdBy' | 'cleanupPending'> & {
  id: string;
  createdBy: string;
};

export class ImportsRepository {
  private readonly imports: Collection<ImportDocument>;
  private readonly events: Collection<NormalizedNetworkEvent>;

  constructor(db: Db) {
    this.imports = db.collection<ImportDocument>('imports');
    this.events = db.collection<NormalizedNetworkEvent>('network_events');
  }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.imports.createIndex({ createdBy: 1, createdAt: -1 }),
      this.events.createIndex({ importId: 1, recordNumber: 1 }, { unique: true }),
      this.events.createIndex({ observedAt: -1 }),
    ]);
  }

  async create(input: {
    createdBy: ObjectId;
    logicalName: string;
    format: ImportFormat;
    profile: ImportProfile;
  }): Promise<ImportDocument> {
    const now = new Date();
    const document: ImportDocument = {
      _id: new ObjectId(),
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
      logicalName: input.logicalName,
      format: input.format,
      profile: input.profile,
      status: 'processing',
      recordCount: 0,
      acceptedCount: 0,
      rejectedCount: 0,
      errorCount: 0,
      errors: [],
      errorsTruncated: false,
      fileSizeBytes: 0,
      cleanupPending: false,
    };
    await this.imports.insertOne(document);
    return document;
  }

  async insertEvents(events: NormalizedNetworkEvent[]): Promise<void> {
    if (events.length > 0) await this.events.insertMany(events, { ordered: true });
  }

  async updateProgress(id: ObjectId, counters: ImportCounters): Promise<void> {
    await this.imports.updateOne(
      { _id: id, status: 'processing' },
      { $set: { ...counters, updatedAt: new Date() } },
    );
  }

  async finish(id: ObjectId, counters: ImportCounters): Promise<ImportDocument | null> {
    const status: ImportStatus = counters.rejectedCount > 0 ? 'completed_with_errors' : 'completed';
    await this.imports.updateOne(
      { _id: id, status: 'processing' },
      { $set: { ...counters, status, cleanupPending: false, updatedAt: new Date() } },
    );
    const document = await this.findById(id);
    return document?.status === status ? document : null;
  }

  async failAndCleanup(
    id: ObjectId,
    counters: ImportCounters,
    error: ImportErrorSummary,
  ): Promise<ImportDocument | null> {
    let cleanupPending = false;
    try {
      await this.events.deleteMany({ importId: id });
    } catch {
      cleanupPending = true;
    }

    const errors = [...counters.errors];
    let errorsTruncated = counters.errorsTruncated;
    if (errors.length < 100) errors.push(error);
    else errorsTruncated = true;

    await this.imports.updateOne(
      { _id: id },
      {
        $set: {
          ...counters,
          acceptedCount: 0,
          errors,
          errorsTruncated,
          errorCount: counters.errorCount + 1,
          status: 'failed',
          cleanupPending,
          updatedAt: new Date(),
        },
      },
    );
    return this.findById(id);
  }

  async findById(id: ObjectId): Promise<ImportDocument | null> {
    return this.imports.findOne({ _id: id });
  }

  async findByIdString(id: string): Promise<ImportDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return this.findById(new ObjectId(id));
  }

  async list(limit: number, before?: ObjectId): Promise<ImportDocument[]> {
    const filter = before ? { _id: { $lt: before } } : {};
    return this.imports.find(filter).sort({ _id: -1 }).limit(limit).toArray();
  }

  async recoverInterruptedImports(): Promise<void> {
    // The MVP runs one API process. At startup, any remaining processing record belongs to a stopped process.
    const interrupted = await this.imports.find({ status: 'processing' }).toArray();
    for (const document of interrupted) {
      await this.failAndCleanup(
        document._id,
        {
          recordCount: document.recordCount,
          acceptedCount: 0,
          rejectedCount: document.rejectedCount,
          errorCount: document.errorCount,
          errors: document.errors,
          errorsTruncated: document.errorsTruncated,
          fileSizeBytes: document.fileSizeBytes,
        },
        {
          code: 'IMPORT_INTERRUPTED',
          message: 'Le serveur s’est arrêté avant la fin de cet import ; son nettoyage est planifié.',
        },
      );
    }

    const pendingCleanup = await this.imports.find({ cleanupPending: true }).toArray();
    for (const document of pendingCleanup) {
      try {
        await this.events.deleteMany({ importId: document._id });
        await this.imports.updateOne(
          { _id: document._id, status: 'failed' },
          { $set: { cleanupPending: false, updatedAt: new Date() } },
        );
      } catch {
        // Keep the flag set so the next startup retries the cleanup.
      }
    }
  }
}

export function toPublicImport(document: ImportDocument): PublicImport {
  const { _id, createdBy, cleanupPending: _cleanupPending, ...publicFields } = document;
  return { id: _id.toHexString(), createdBy: createdBy.toHexString(), ...publicFields };
}
