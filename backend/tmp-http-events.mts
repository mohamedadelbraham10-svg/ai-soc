import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { MongoClient } from 'mongodb';
import { UserRepository, type UserDocument } from './src/db/users.ts';
import { requireSameOrigin } from './src/middleware/security.ts';
import { createEventsRouter } from './src/modules/events/events.routes.ts';
import { EventsRepository } from './src/modules/events/events.repository.ts';
import { createApp } from './src/app.ts';
import { readConfig } from './src/config/env.ts';

const frontendOrigin = 'http://localhost:5173';
const client = new MongoClient('mongodb://127.0.0.1:27017');
await client.connect();
const db = client.db('ai_soc_dev');
const user = await db.collection<UserDocument>('users').findOne({});
if (!user) throw new Error('no user');

const app = express();
app.use(session({
  name: 'ai-soc.sid',
  secret: 'test-only-session-secret-long-enough-for-signing',
  resave: false,
  saveUninitialized: false,
  store: new session.MemoryStore(),
}));
app.use((req, _res, next) => {
  req.session.userId = user._id.toHexString();
  next();
});
app.use(requireSameOrigin(frontendOrigin));
app.use('/api/v1/events', createEventsRouter(new EventsRepository(db), new UserRepository(db)));

async function hit(path: string) {
  const response = await request(app).get(path);
  console.log(path, response.status, JSON.stringify({
    events: Array.isArray(response.body.events) ? response.body.events.length : response.body.events,
    nextCursor: response.body.nextCursor,
    error: response.body.error,
    first: response.body.events?.[0]?.id,
  }));
}

await hit('/api/v1/events');
await hit('/api/v1/events?limit=20');
await hit('/api/v1/events?limit=20&profile=network-flow-v1');
await hit('/api/v1/events?limit=20&protocol=tcp');
await hit('/api/v1/events?limit=20&destinationIp=10.0.0.5');
await hit('/api/v1/events?limit=20&protocol=tcp&destinationIp=10.0.0.5');
await hit('/api/v1/events?limit=20&protocol=&destinationIp=');
await hit('/api/v1/events?limit=20&protocol=TCP');
await hit('/api/v1/events?limit=20&destination_ip=10.0.0.5');
await hit('/api/v1/events?profile=&kind=&importId=&protocol=&severity=&eventType=&sourceIp=&destinationIp=&from=&to=&limit=20');
await hit('/api/v1/events?limit=20&before=6ac7b19b827fc9c561e5043d');
await hit('/api/v1/events?limit=5');
await hit('/api/v1/events?limit=5&before=6ac7b19b827fc9c561e50438');

const config = readConfig();
const realApp = createApp({
  db,
  mongoClient: client,
  users: new UserRepository(db),
  config: { ...config, frontendOrigin },
});
const unauth = await request(realApp).get('/api/v1/events?limit=20');
console.log('realApp unauth', unauth.status, unauth.body);

await client.close();
