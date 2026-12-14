// Port déjà occupé : le serveur s'arrête avec une erreur claire, avant tout accès à MongoDB.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

const servers: Server[] = [];
const workers: Worker[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => { server.close(resolve); })));
  await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
});

async function occupyPort(): Promise<number> {
  const server = createServer();
  servers.push(server);
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return (server.address() as { port: number }).port;
}

/** Faux serveur MongoDB dans un autre fil : spawnSync bloque celui-ci. Compte les connexions reçues. */
async function fakeMongo(): Promise<{ port: number; connections: () => number }> {
  const counter = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const server = require('node:net').createServer((socket) => { Atomics.add(workerData, 0, 1); socket.destroy(); });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `, { eval: true, workerData: counter });
  workers.push(worker);
  const port = await new Promise<number>((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
  return { port, connections: () => Atomics.load(counter, 0) };
}

function runServer(port: number, mongoPort: number) {
  const directory = mkdtempSync(join(tmpdir(), 'ai-soc-port-'));
  writeFileSync(join(directory, 'empty.env'), '');
  try {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: {
        PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        DOTENV_CONFIG_PATH: join(directory, 'empty.env'), DOTENV_CONFIG_QUIET: 'true',
        NODE_ENV: 'test', PORT: String(port), MONGODB_DB: 'ai_soc_port_absente',
        MONGODB_URI: `mongodb://127.0.0.1:${mongoPort}/?serverSelectionTimeoutMS=1000`,
        SESSION_SECRET: 'port-session-secret-long-enough-to-sign', SESSION_STORE_HMAC_KEY: 'port-session-hmac-key-long-enough-too',
      },
      encoding: 'utf8',
      timeout: 40_000,
    });
    return { status: result.status, output: `${result.stdout}${result.stderr}`.trim() };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('port du serveur', () => {
  it('déjà occupé : arrêt avec le code 1, message clair, MongoDB jamais contacté', async () => {
    const [port, mongo] = [await occupyPort(), await fakeMongo()];
    const { status, output } = runServer(port, mongo.port);
    expect(status).toBe(1);
    expect(output).toBe(`Le port ${port} est déjà utilisé : un backend tourne peut-être déjà. Arrête-le, ou choisis un autre PORT.`);
    expect(mongo.connections()).toBe(0);
  }, 60_000);

  it('libre mais MongoDB en échec : le processus s’arrête et n’annonce pas de démarrage', async () => {
    const [port, mongo] = [await occupyPort(), await fakeMongo()];
    await new Promise((resolve) => { servers.pop()!.close(resolve); });
    const { status, output } = runServer(port, mongo.port);
    expect(status).toBe(1);
    expect(output).not.toContain('démarrée');
    expect(output).toContain('MongoDB est injoignable');
    expect(mongo.connections()).toBeGreaterThan(0);
  }, 60_000);
});
