import { z } from 'zod';
import type { GeminiConfig } from '../../config/gemini.js';

/**
 * Mission ASSIST-01 — client de l'API Gemini (generateContent).
 *
 * Seul le serveur appelle Google : la clé part dans l'en-tête x-goog-api-key (jamais dans l'URL,
 * qui peut être journalisée). Les mêmes protections que pour le service ML s'appliquent : délai
 * global, aucune redirection suivie, taille de réponse bornée, réponse validée par un schéma.
 */
export const GEMINI_API_ORIGIN = 'https://generativelanguage.googleapis.com';
export const GEMINI_TIMEOUT_MS = 30_000;
export const GEMINI_MAX_RESPONSE_BYTES = 512 * 1024;
/** Inclut le raisonnement interne des modèles récents : une limite trop basse couperait la réponse. */
export const GEMINI_MAX_OUTPUT_TOKENS = 2048;

export type AssistantTurn = { role: 'user' | 'model'; text: string };
export type AssistantRequest = { system: string; turns: AssistantTurn[] };
export type AssistantReply = { text: string; truncated: boolean };

export interface AssistantModelClient {
  readonly model: string;
  generate(request: AssistantRequest): Promise<AssistantReply>;
}

/** Raisons d'échec exposées au routeur ; aucune ne contient la clé ni la réponse brute de Google. */
export type AssistantFailureReason = 'unavailable' | 'rejected_key' | 'quota' | 'blocked' | 'empty';

export class AssistantError extends Error {
  constructor(readonly reason: AssistantFailureReason) {
    super(`Assistant indisponible (${reason})`);
    this.name = 'AssistantError';
  }
}

const responseSchema = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({ text: z.string().optional() }).loose()).optional() }).loose().optional(),
    finishReason: z.string().optional(),
  }).loose()).optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).loose().optional(),
}).loose();

const BLOCKING_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);

export class GeminiClient implements AssistantModelClient {
  readonly model: string;
  private readonly url: string;

  constructor(
    private readonly config: GeminiConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = GEMINI_TIMEOUT_MS,
  ) {
    this.model = config.model;
    this.url = `${GEMINI_API_ORIGIN}/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;
  }

  async generate(request: AssistantRequest): Promise<AssistantReply> {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: request.turns.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
      generationConfig: { maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS },
    });

    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-goog-api-key': this.config.apiKey },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new AssistantError('unavailable');
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403) throw new AssistantError('rejected_key');
      if (response.status === 429) throw new AssistantError('quota');
      // 400 : requête refusée par Google (clé invalide, modèle inconnu…) ; détail non transmis.
      if (response.status === 400) throw new AssistantError('rejected_key');
      throw new AssistantError('unavailable');
    }

    let payload: unknown;
    try {
      payload = JSON.parse((await readBounded(response, GEMINI_MAX_RESPONSE_BYTES)).toString('utf8'));
    } catch {
      throw new AssistantError('unavailable');
    }
    const parsed = responseSchema.safeParse(payload);
    if (!parsed.success) throw new AssistantError('unavailable');

    if (parsed.data.promptFeedback?.blockReason) throw new AssistantError('blocked');
    const candidate = parsed.data.candidates?.[0];
    const text = (candidate?.content?.parts ?? []).map((part) => part.text ?? '').join('').trim();
    const finish = candidate?.finishReason ?? '';
    if (!text) throw new AssistantError(BLOCKING_REASONS.has(finish) ? 'blocked' : 'empty');
    return { text, truncated: finish === 'MAX_TOKENS' };
  }
}

async function readBounded(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new AssistantError('unavailable');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AssistantError('unavailable');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}
