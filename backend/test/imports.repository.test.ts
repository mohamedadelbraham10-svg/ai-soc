import { ObjectId, type Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { ImportsRepository, toPublicImport } from '../src/modules/imports/imports.repository.js';
import type { ImportDocument, NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';

type StoredDocument = {
  _id: ObjectId;
  importId?: ObjectId;
  status?: string;
  cleanupPending?: boolean;
  [key: string]: unknown;
};

class MemoryCollection {
  readonly documents = new Map<string, StoredDocument>();

  readonly createIndex = vi.fn(async () => 'index-created');
  deleteFailuresRemaining = 0;

  async insertOne(document: StoredDocument) {
    this.documents.set(document._id.toHexString(), document);
    return { insertedId: document._id };
  }

  async insertMany(documents: StoredDocument[]) {
    for (const document of documents) this.documents.set(document._id.toHexString(), document);
    return { insertedCount: documents.length };
  }

  async findOne(filter: { _id: ObjectId }) {
    return this.documents.get(filter._id.toHexString()) ?? null;
  }

  async updateOne(
    filter: { _id: ObjectId; status?: string },
    update: { $set: Record<string, unknown> },
  ) {
    const document = this.documents.get(filter._id.toHexString());
    if (!document || (filter.status && document.status !== filter.status)) return { matchedCount: 0 };
    Object.assign(document, update.$set);
    return { matchedCount: 1 };
  }

  find(filter: { status?: string; cleanupPending?: boolean }) {
    const cursor = {
      sort: () => cursor,
      limit: () => cursor,
      toArray: async () => [...this.documents.values()].filter((document) =>
        (filter.status === undefined || document.status === filter.status) &&
        (filter.cleanupPending === undefined || document.cleanupPending === filter.cleanupPending),
      ),
    };
    return cursor;
  }

  async deleteMany(filter: { importId: ObjectId }) {
    if (this.deleteFailuresRemaining > 0) {
      this.deleteFailuresRemaining -= 1;
      throw new Error('simulated MongoDB delete failure');
    }
    let deletedCount = 0;
    for (const [id, document] of this.documents) {
      if (document.importId?.equals(filter.importId)) {
        this.documents.delete(id);
        deletedCount += 1;
      }
    }
    return { deletedCount };
  }
}

function makeRepository() {
  const collections = new Map<string, MemoryCollection>();
  const db = {
    collection: (name: string) => {
      let collection = collections.get(name);
      if (!collection) {
        collection = new MemoryCollection();
        collections.set(name, collection);
      }
      return collection;
    },
  } as unknown as Db;
  return { repository: new ImportsRepository(db), collections };
}

describe('dépôt MongoDB des imports', () => {
  it('crée les index documentés et n’expose pas le drapeau interne de nettoyage', async () => {
    const { repository, collections } = makeRepository();
    await repository.ensureIndexes();

    const imports = collections.get('imports');
    const events = collections.get('network_events');
    expect(imports?.createIndex).toHaveBeenCalledWith({ createdBy: 1, createdAt: -1 });
    expect(events?.createIndex).toHaveBeenCalledWith({ importId: 1, recordNumber: 1 }, { unique: true });
    expect(events?.createIndex).toHaveBeenCalledWith({ observedAt: -1 });

    const document = await repository.create({
      createdBy: new ObjectId(),
      logicalName: 'unit-test',
      format: 'csv',
      profile: 'network-flow-v1',
    });
    expect(toPublicImport(document)).not.toHaveProperty('cleanupPending');
  });

  it('marque un import processing interrompu comme échoué et supprime ses événements', async () => {
    const { repository, collections } = makeRepository();
    const document = await repository.create({
      createdBy: new ObjectId(),
      logicalName: 'interrupted',
      format: 'jsonl',
      profile: 'security-event-v1',
    });
    const events = collections.get('network_events');
    const event: NormalizedNetworkEvent = {
      _id: new ObjectId(),
      importId: document._id,
      recordNumber: 1,
      profile: 'security-event-v1',
      kind: 'security_event',
      observedAt: new Date(),
      event: { type: 'auth_failure', severity: 'high' },
      ingestedAt: new Date(),
    };
    await events?.insertOne(event as unknown as StoredDocument);

    await repository.recoverInterruptedImports();

    const saved = await repository.findById(document._id);
    expect(saved).toMatchObject({ status: 'failed', acceptedCount: 0, cleanupPending: false });
    expect(saved?.errors.at(-1)).toMatchObject({ code: 'IMPORT_INTERRUPTED' });
    expect(events?.documents.size).toBe(0);
  });

  it('marke failed après rollback et conserve la cause fatale', async () => {
    const { repository, collections } = makeRepository();
    const document = await repository.create({
      createdBy: new ObjectId(),
      logicalName: 'fatal',
      format: 'csv',
      profile: 'network-flow-v1',
    });
    const counters = {
      recordCount: 4,
      acceptedCount: 2,
      rejectedCount: 1,
      errorCount: 1,
      errors: [{ recordNumber: 3, code: 'INVALID_FIELD', message: 'Adresse IP invalide.' }],
      errorsTruncated: false,
      fileSizeBytes: 512,
    };
    const eventCollection = collections.get('network_events');
    await eventCollection?.insertOne({ _id: new ObjectId(), importId: document._id } as StoredDocument);

    const failed = await repository.failAndCleanup(document._id, counters, {
      code: 'MALFORMED_CSV',
      message: 'Le CSV est invalide.',
    });

    expect(failed).toMatchObject<Partial<ImportDocument>>({
      status: 'failed',
      acceptedCount: 0,
      recordCount: 4,
      fileSizeBytes: 512,
      errorCount: 2,
    });
    expect(eventCollection?.documents.size).toBe(0);
  });

  it('réessaie le nettoyage marqué pending lors de la récupération au redémarrage', async () => {
    const { repository, collections } = makeRepository();
    const document = await repository.create({
      createdBy: new ObjectId(),
      logicalName: 'cleanup-retry',
      format: 'jsonl',
      profile: 'security-event-v1',
    });
    const events = collections.get('network_events');
    await events?.insertOne({ _id: new ObjectId(), importId: document._id } as StoredDocument);
    if (events) events.deleteFailuresRemaining = 1;

    const firstFailure = await repository.failAndCleanup(document._id, {
      recordCount: 1,
      acceptedCount: 1,
      rejectedCount: 0,
      errorCount: 0,
      errors: [],
      errorsTruncated: false,
      fileSizeBytes: 100,
    }, { code: 'STORAGE_OR_STREAM_ERROR', message: 'Erreur technique.' });
    expect(firstFailure).toMatchObject({ status: 'failed', cleanupPending: true, acceptedCount: 0 });
    expect(events?.documents.size).toBe(1);

    await repository.recoverInterruptedImports();
    const recovered = await repository.findById(document._id);
    expect(recovered).toMatchObject({ status: 'failed', cleanupPending: false });
    expect(events?.documents.size).toBe(0);
  });
});
