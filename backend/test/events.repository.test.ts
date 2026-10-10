import { ObjectId, type Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { NormalizedNetworkEvent } from '../src/modules/imports/imports.types.js';
import { EventsRepository } from '../src/modules/events/events.repository.js';

function makeDocument(id: ObjectId): NormalizedNetworkEvent {
  return {
    _id: id,
    importId: new ObjectId(),
    recordNumber: 1,
    profile: 'network-flow-v1',
    kind: 'network_flow',
    observedAt: new Date('2026-09-25T10:00:00.000Z'),
    ingestedAt: new Date('2026-09-25T10:01:00.000Z'),
    source: { ip: '192.0.2.10', port: 51514 },
    destination: { ip: '198.51.100.20', port: 443 },
    protocol: 'tcp',
    flow: { bytes: 1400, packets: 12, durationMs: 82.5 },
  };
}

function makeRepository(documents: NormalizedNetworkEvent[]) {
  const cursor = {
    sort: vi.fn(),
    limit: vi.fn(),
    toArray: vi.fn(async () => documents),
  };
  cursor.sort.mockReturnValue(cursor);
  cursor.limit.mockReturnValue(cursor);
  const collection = {
    find: vi.fn(() => cursor),
    findOne: vi.fn(async () => documents[0] ?? null),
  };
  const db = { collection: vi.fn(() => collection) } as unknown as Db;
  return { repository: new EventsRepository(db), collection, cursor };
}

describe('repository des événements', () => {
  it('applique des filtres typés, une projection explicite et une pagination ObjectId', async () => {
    const first = makeDocument(new ObjectId());
    const second = makeDocument(new ObjectId());
    const extra = makeDocument(new ObjectId());
    const { repository, collection, cursor } = makeRepository([first, second, extra]);
    const importId = new ObjectId();
    const before = new ObjectId();
    const from = new Date('2026-09-25T00:00:00.000Z');
    const to = new Date('2026-09-25T23:59:59.000Z');

    const page = await repository.list({
      filters: {
        profile: 'network-flow-v1',
        kind: 'network_flow',
        importId,
        protocol: 'tcp',
        severity: 'high',
        eventType: 'authentication_failure',
        sourceIp: '192.0.2.10',
        destinationIp: '198.51.100.20',
        from,
        to,
      },
      limit: 2,
      before,
    });

    expect(collection.find).toHaveBeenCalledWith({
      profile: 'network-flow-v1',
      kind: 'network_flow',
      importId,
      protocol: 'tcp',
      'event.severity': 'high',
      'event.type': 'authentication_failure',
      'source.ip': '192.0.2.10',
      'destination.ip': '198.51.100.20',
      observedAt: { $gte: from, $lte: to },
      _id: { $lt: before },
    }, expect.objectContaining({
      projection: expect.objectContaining({
        _id: 1,
        importId: 1,
        profile: 1,
        'source.ip': 1,
        'source.port': 1,
        'flow.bytes': 1,
        'event.type': 1,
      }),
    }));
    expect(cursor.sort).toHaveBeenCalledWith({ _id: -1 });
    expect(cursor.limit).toHaveBeenCalledWith(3);
    expect(page.events).toHaveLength(2);
    expect(page.nextCursor).toBe(second._id.toHexString());
    expect(page.events[0]).toMatchObject({
      id: first._id.toHexString(),
      importId: first.importId.toHexString(),
      observedAt: '2026-09-25T10:00:00.000Z',
      flow: { durationMs: 82.5 },
    });
  });

  it('retourne un détail projeté et ne construit aucun index ou écriture', async () => {
    const document = makeDocument(new ObjectId());
    const { repository, collection } = makeRepository([document]);

    const event = await repository.findById(document._id);

    expect(event).toMatchObject({ id: document._id.toHexString(), recordNumber: 1 });
    expect(collection.findOne).toHaveBeenCalledWith(
      { _id: document._id },
      expect.objectContaining({ projection: expect.objectContaining({ _id: 1, importId: 1, 'event.message': 1 }) }),
    );
    expect('insertOne' in collection).toBe(false);
    expect('updateOne' in collection).toBe(false);
    expect('deleteOne' in collection).toBe(false);
  });

  it('n’expose que les sous-champs documentés même si un document contient des propriétés supplémentaires', async () => {
    const document = makeDocument(new ObjectId());
    Object.assign(document, {
      rawRecord: { private: 'no-export' },
      source: { ...document.source, internal: 'no-export' },
    });
    const { repository } = makeRepository([document]);

    const result = await repository.list({ filters: {}, limit: 10 });

    expect(result.events[0]).not.toHaveProperty('rawRecord');
    expect(result.events[0]?.source).not.toHaveProperty('internal');
  });
});
