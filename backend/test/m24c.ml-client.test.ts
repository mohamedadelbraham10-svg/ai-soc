// Mission 24C — Lot 1 (M24A-06) : client Express → FastAPI.
// Faux services ML sur 127.0.0.1 (ports éphémères) : redirection, taille, délai, valeurs, HMAC.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ML_MAX_RESPONSE_BYTES,
  ML_NONCE_HEADER,
  ML_REQUEST_TIMEOUT_MS,
  ML_SIGNATURE_HEADER,
  ML_TIMESTAMP_HEADER,
  MlApiClient,
  MlApiUnavailableError,
  signMlRequest,
  signMlResponse,
} from '../src/modules/analysis/ml-api.client.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';

const secret = 'mission-24c-shared-secret-' + 'q'.repeat(16);
const input = {
  contract: 'ai-soc-flow-v1' as const,
  features: { source_port: 1, destination_port: 2, bytes: 3, packets: 4, duration_ms: 5, protocol: 'tcp' },
};
const validPayload = {
  contract: 'ai-soc-flow-v1',
  model: 'isolation-forest-v1',
  ...testModelIdentity,
  prediction: { anomaly: true, score: 0.7, threshold: 0.55 },
};

type Received = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };
const servers: http.Server[] = [];

async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void) {
  const received: Received[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      received.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

function sendJson(res: http.ServerResponse, payload: unknown, sign?: { nonce: string; key?: string }) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (sign) headers[ML_SIGNATURE_HEADER] = signMlResponse(sign.key ?? secret, sign.nonce, 200, body);
  res.writeHead(200, headers);
  res.end(body);
}

/** Faux FastAPI correct : vérifie la signature de la requête et signe sa réponse. */
function honestSignedService(payload: unknown = validPayload) {
  return (req: http.IncomingMessage, res: http.ServerResponse, body: string) => {
    const timestamp = String(req.headers[ML_TIMESTAMP_HEADER] ?? '');
    const nonce = String(req.headers[ML_NONCE_HEADER] ?? '');
    if (req.headers[ML_SIGNATURE_HEADER] !== signMlRequest(secret, timestamp, nonce, body)) {
      res.writeHead(401);
      res.end();
      return;
    }
    sendJson(res, payload, { nonce });
  };
}

describe('M24A-06 — signature HMAC partagée avec FastAPI', () => {
  it('produit les mêmes signatures que l’implémentation Python (vecteurs de référence)', () => {
    const vectorSecret = 'vector-secret-' + 'x'.repeat(18);
    const nonce = '0123456789abcdef0123456789abcdef';
    const body = '{"contract":"ai-soc-flow-v1"}';
    expect(signMlRequest(vectorSecret, '1765000000', nonce, body)).toBe('fa233c2c42ed093475ee1dfb93962ff9b52edc5cc3621f67171b052a171a68e1');
    expect(signMlResponse(vectorSecret, nonce, 200, body)).toBe('5fe979e488c6f6a859df5212675acc87e9cdb5502b108266da2c54b1b3607502');
  });

  it('accepte un service qui détient le secret, sans jamais transmettre le secret', async () => {
    const service = await startServer(honestSignedService());
    const result = await new MlApiClient(fetch, service.url, { sharedSecret: secret }).predict(input);
    expect(result.prediction.score).toBe(0.7);
    const sent = service.received[0]!;
    expect(sent.headers[ML_NONCE_HEADER]).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(sent.headers)).not.toContain(secret);
    expect(sent.body).not.toContain(secret);
  });

  it('refuse un service usurpé au format valide mais sans signature (scénario D1 de la Mission 24B)', async () => {
    const impostor = await startServer((_req, res) => sendJson(res, { ...validPayload, prediction: { anomaly: true, score: 0.99, threshold: 0.5 } }));
    await expect(new MlApiClient(fetch, impostor.url, { sharedSecret: secret }).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
  });

  it('refuse une réponse signée avec un autre secret', async () => {
    const impostor = await startServer((req, res) => sendJson(res, validPayload, { nonce: String(req.headers[ML_NONCE_HEADER]), key: 'autre-secret-' + 'z'.repeat(24) }));
    await expect(new MlApiClient(fetch, impostor.url, { sharedSecret: secret }).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
  });

  it('refuse le rejeu d’une réponse authentique (signature liée à un autre nonce)', async () => {
    let captured: { body: string; signature: string } | undefined;
    const genuine = await startServer((req, res) => {
      const body = JSON.stringify(validPayload);
      const signature = signMlResponse(secret, String(req.headers[ML_NONCE_HEADER]), 200, body);
      captured = { body, signature };
      res.writeHead(200, { 'content-type': 'application/json', [ML_SIGNATURE_HEADER]: signature });
      res.end(body);
    });
    await new MlApiClient(fetch, genuine.url, { sharedSecret: secret }).predict(input);
    const replay = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', [ML_SIGNATURE_HEADER]: captured!.signature });
      res.end(captured!.body);
    });
    await expect(new MlApiClient(fetch, replay.url, { sharedSecret: secret }).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
  });

  it('refuse un secret trop court dès la construction', () => {
    expect(() => new MlApiClient(fetch, undefined, { sharedSecret: 'court' })).toThrow('32 caractères');
  });
});

describe('M24A-06 — redirections, taille et délai', () => {
  it.each([301, 302, 307, 308])('refuse une redirection %i vers une autre origine (scénario D2) sans la suivre', async (status) => {
    const target = await startServer((_req, res) => sendJson(res, validPayload));
    const redirector = await startServer((_req, res) => {
      res.writeHead(status, { location: `${target.url}/predict` });
      res.end();
    });
    await expect(new MlApiClient(fetch, redirector.url).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
    expect(target.received).toHaveLength(0);
  });

  it('refuse une réponse dont la taille annoncée dépasse la limite (scénario D3)', async () => {
    const big = await startServer((_req, res) => {
      const body = JSON.stringify(validPayload) + ' '.repeat(ML_MAX_RESPONSE_BYTES);
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      res.end(body);
    });
    await expect(new MlApiClient(fetch, big.url).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
  });

  it('refuse une réponse sans taille annoncée qui dépasse la limite en cours de lecture (32 Mio annoncés nulle part)', async () => {
    let bytesWritten = 0;
    const stream = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }); // transfert « chunked »
      res.write(JSON.stringify(validPayload));
      const chunk = Buffer.alloc(64 * 1024, 0x20);
      const pump = () => {
        while (bytesWritten < 32 * 1024 * 1024 && !res.destroyed) {
          bytesWritten += chunk.length;
          if (!res.write(chunk)) { res.once('drain', pump); return; }
        }
        res.end();
      };
      res.on('error', () => undefined);
      pump();
    });
    await expect(new MlApiClient(fetch, stream.url).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
    // La lecture est interrompue bien avant les 32 Mio.
    expect(bytesWritten).toBeLessThan(8 * 1024 * 1024);
  });

  it('accepte une réponse légitime proche de la limite', async () => {
    const padded = JSON.stringify(validPayload) + ' '.repeat(ML_MAX_RESPONSE_BYTES - JSON.stringify(validPayload).length);
    const service = await startServer((_req, res) => sendJson(res, padded));
    await expect(new MlApiClient(fetch, service.url).predict(input)).resolves.toMatchObject({ model_name: 'isolation-forest' });
  });

  it('conserve un délai global de 5 secondes', () => {
    expect(ML_REQUEST_TIMEOUT_MS).toBe(5_000);
  });

  it('interrompt un corps envoyé au compte-gouttes : le délai couvre aussi la lecture', async () => {
    const trickle = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const body = JSON.stringify(validPayload);
      let index = 0;
      const timer = setInterval(() => {
        if (res.destroyed || index >= body.length) { clearInterval(timer); if (!res.destroyed) res.end(); return; }
        res.write(body[index]);
        index += 1;
      }, 50);
      res.on('close', () => clearInterval(timer));
    });
    const started = Date.now();
    await expect(new MlApiClient(fetch, trickle.url, { timeoutMs: 300 }).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('abandonne un service muet après 5 secondes avec la configuration par défaut', async () => {
    const silent = await startServer(() => undefined);
    const started = Date.now();
    await expect(new MlApiClient(fetch, silent.url).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(4_900);
    expect(elapsed).toBeLessThan(6_500);
  }, 10_000);
});

describe('M24A-06 — validation des valeurs et de l’empreinte', () => {
  const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const withPrediction = (prediction: unknown) => ({ ...validPayload, prediction });

  it.each([
    ['score supérieur à 1', { anomaly: true, score: 1.2, threshold: 0.55 }],
    ['score négatif', { anomaly: false, score: -0.1, threshold: 0.55 }],
    ['seuil nul', { anomaly: true, score: 0.4, threshold: 0 }],
    ['seuil égal à 1', { anomaly: false, score: 0.4, threshold: 1 }],
    ['anomalie annoncée sous le seuil', { anomaly: true, score: 0.4, threshold: 0.55 }],
    ['normal annoncé au-dessus du seuil', { anomaly: false, score: 0.9, threshold: 0.55 }],
    ['anomalie annoncée à égalité (la règle est score > seuil)', { anomaly: true, score: 0.55, threshold: 0.55 }],
  ])('refuse une réponse incohérente : %s', async (_label, prediction) => {
    const client = new MlApiClient(vi.fn(async () => jsonResponse(withPrediction(prediction))) as unknown as typeof fetch);
    await expect(client.predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
  });

  it('accepte des valeurs cohérentes, y compris un score égal à 1', async () => {
    const client = new MlApiClient(vi.fn(async () => jsonResponse(withPrediction({ anomaly: true, score: 1, threshold: 0.5566798739756987 }))) as unknown as typeof fetch);
    await expect(client.predict(input)).resolves.toMatchObject({ prediction: { anomaly: true } });
  });

  it('refuse une empreinte de modèle différente de l’empreinte attendue, accepte la bonne', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(validPayload)) as unknown as typeof fetch;
    await expect(new MlApiClient(fetchImpl, undefined, { expectedModelSha256: 'e'.repeat(64) }).predict(input))
      .rejects.toBeInstanceOf(MlApiUnavailableError);
    await expect(new MlApiClient(fetchImpl, undefined, { expectedModelSha256: testModelIdentity.model_sha256 }).predict(input))
      .resolves.toMatchObject({ model_sha256: testModelIdentity.model_sha256 });
    expect(() => new MlApiClient(fetchImpl, undefined, { expectedModelSha256: 'E'.repeat(64) })).toThrow('SHA-256');
  });
});
