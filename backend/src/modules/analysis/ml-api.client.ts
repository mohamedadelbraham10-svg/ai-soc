import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  mlPredictionResponseSchema,
  type AnalysisRequest,
  type MlPredictionResponse,
} from './analysis.schemas.js';

import { DEFAULT_ML_API_BASE_URL, parseMlApiBaseUrl } from '../../config/ml-api-url.js';

export const ML_PREDICT_URL = `${DEFAULT_ML_API_BASE_URL}/predict`;
/** Délai global (connexion, en-têtes et lecture complète du corps). */
export const ML_REQUEST_TIMEOUT_MS = 5_000;
/** Mission 24C : une réponse /predict normale fait environ 350 octets. */
export const ML_MAX_RESPONSE_BYTES = 16 * 1024;

/**
 * Mission 24C (M24A-06) : authentification interne Express ↔ FastAPI par HMAC-SHA256.
 * Le secret ne circule jamais : la requête porte une signature (horodatage, nonce, corps) et la
 * réponse doit être signée sur le même nonce. Un service qui occupe le port sans connaître le
 * secret ne peut pas produire une réponse acceptée, et une réponse ancienne ne peut pas être
 * rejouée (nonce différent à chaque appel). Format identique à services/ml-api (api.py).
 */
export const ML_SIGNATURE_HEADER = 'x-ai-soc-signature';
export const ML_TIMESTAMP_HEADER = 'x-ai-soc-timestamp';
export const ML_NONCE_HEADER = 'x-ai-soc-nonce';

export function signMlRequest(secret: string, timestamp: string, nonce: string, body: Buffer | string): string {
  return createHmac('sha256', secret)
    .update(`ai-soc-ml-request\n${timestamp}\n${nonce}\n`)
    .update(body)
    .digest('hex');
}

export function signMlResponse(secret: string, nonce: string, status: number, body: Buffer | string): string {
  return createHmac('sha256', secret)
    .update(`ai-soc-ml-response\n${nonce}\n${status}\n`)
    .update(body)
    .digest('hex');
}

export interface AnalysisPredictionClient {
  predict(input: AnalysisRequest): Promise<MlPredictionResponse>;
}

export type MlApiClientOptions = {
  /** Secret partagé avec FastAPI (≥ 32 caractères). Absent : aucune signature (développement). */
  sharedSecret?: string;
  /** Empreinte SHA-256 attendue du modèle : toute autre empreinte est refusée. */
  expectedModelSha256?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
};

export class MlApiUnavailableError extends Error {
  constructor() {
    super('Le service de prédiction ML est indisponible ou a renvoyé une réponse invalide.');
    this.name = 'MlApiUnavailableError';
  }
}

export class MlApiClient implements AnalysisPredictionClient {
  private readonly predictUrl: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    baseUrl: string = DEFAULT_ML_API_BASE_URL,
    private readonly options: MlApiClientOptions = {},
  ) {
    // Revalidation défensive : un appelant ne peut pas contourner la règle « bouclage local ».
    this.predictUrl = `${parseMlApiBaseUrl(baseUrl)}/predict`;
    if (options.sharedSecret !== undefined && options.sharedSecret.length < 32) {
      throw new Error('Le secret partagé du service ML doit contenir au moins 32 caractères.');
    }
    if (options.expectedModelSha256 !== undefined && !/^[a-f0-9]{64}$/.test(options.expectedModelSha256)) {
      throw new Error('L’empreinte attendue du modèle doit être un SHA-256 hexadécimal en minuscules.');
    }
    this.timeoutMs = options.timeoutMs ?? ML_REQUEST_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? ML_MAX_RESPONSE_BYTES;
  }

  async predict(input: AnalysisRequest): Promise<MlPredictionResponse> {
    const body = JSON.stringify(input);
    const nonce = randomBytes(16).toString('hex');
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    const secret = this.options.sharedSecret;
    if (secret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      headers[ML_TIMESTAMP_HEADER] = timestamp;
      headers[ML_NONCE_HEADER] = nonce;
      headers[ML_SIGNATURE_HEADER] = signMlRequest(secret, timestamp, nonce, body);
    }

    // Un seul signal pour tout l'échange : il interrompt aussi la lecture d'un corps envoyé
    // au compte-gouttes.
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(this.predictUrl, {
        method: 'POST',
        headers,
        body,
        signal,
        // Mission 24C : une redirection pourrait envoyer les flux hors de l'origine validée.
        redirect: 'error',
      });
    } catch {
      throw new MlApiUnavailableError();
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new MlApiUnavailableError();
    }

    const raw = await readBoundedBody(response, this.maxResponseBytes);

    if (secret) {
      const received = response.headers.get(ML_SIGNATURE_HEADER) ?? '';
      const expected = signMlResponse(secret, nonce, response.status, raw);
      if (!safeEqualHex(received, expected)) throw new MlApiUnavailableError();
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new MlApiUnavailableError();
    }

    const parsed = mlPredictionResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new MlApiUnavailableError();
    }
    if (this.options.expectedModelSha256 && parsed.data.model_sha256 !== this.options.expectedModelSha256) {
      throw new MlApiUnavailableError();
    }
    return parsed.data;
  }
}

/** Lit le corps sans jamais dépasser la limite, qu'une taille soit annoncée ou non. */
async function readBoundedBody(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new MlApiUnavailableError();
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new MlApiUnavailableError();
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof MlApiUnavailableError) throw error;
    throw new MlApiUnavailableError();
  }
  return Buffer.concat(chunks, total);
}

function safeEqualHex(received: string, expected: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(received)) return false;
  return timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}
