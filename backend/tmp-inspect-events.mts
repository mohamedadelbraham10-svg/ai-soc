import { MongoClient } from 'mongodb';
import { EventsRepository } from './src/modules/events/events.repository.ts';
import { eventsListQuerySchema } from './src/modules/events/events.schemas.ts';
import { EventsService } from './src/modules/events/events.service.ts';

const client = new MongoClient('mongodb://127.0.0.1:27017');
await client.connect();
const db = client.db('ai_soc_dev');
const repo = new EventsRepository(db);
const service = new EventsService(repo);

try {
  const page = await repo.list({ filters: {}, limit: 20 });
  console.log('list events', page.events.length, 'next', page.nextCursor);
  console.log('first', JSON.stringify(page.events[0], null, 2));
} catch (error) {
  console.error('LIST ERROR', error);
}

try {
  const filtered = await repo.list({
    filters: { protocol: 'tcp', destinationIp: '10.0.0.5' },
    limit: 20,
  });
  console.log(
    'filtered tcp+dest',
    filtered.events.length,
    filtered.events.map((event) => ({ id: event.id, dest: event.destination, proto: event.protocol })),
  );
} catch (error) {
  console.error('FILTER ERROR', error);
}

const queries = [
  { limit: '20' },
  { limit: '20', profile: 'network-flow-v1' },
  { limit: '20', protocol: 'tcp' },
  { limit: '20', destinationIp: '10.0.0.5' },
  { limit: '20', protocol: '', destinationIp: '' },
  { limit: '20', protocol: 'TCP' },
  { limit: '20', destination_ip: '10.0.0.5' },
  {
    limit: '20',
    profile: '',
    kind: '',
    importId: '',
    protocol: '',
    severity: '',
    eventType: '',
    sourceIp: '',
    destinationIp: '',
    from: '',
    to: '',
  },
];
for (const query of queries) {
  const parsed = eventsListQuerySchema.safeParse(query);
  console.log(
    'parse',
    JSON.stringify(query),
    parsed.success
      ? `OK ${JSON.stringify(parsed.data)}`
      : `FAIL ${JSON.stringify(parsed.error.issues.map((issue) => `${issue.path.join('.')}:${issue.message}`))}`,
  );
}

const parsed = eventsListQuerySchema.safeParse({ limit: '20' });
if (parsed.success) {
  const page = await service.list(parsed.data);
  console.log('service list', page.events.length);
}

await client.close();
