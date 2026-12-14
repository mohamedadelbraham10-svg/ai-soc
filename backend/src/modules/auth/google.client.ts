// Mission AUTH-02 — échanges avec Google : flux « authorization code » avec PKCE, state et nonce.
//
// Le jeton d'identité est reçu directement de Google, en réponse à une requête HTTPS authentifiée
// par le secret client. OpenID Connect Core (3.1.3.7, point 6) admet alors que la validation TLS
// tienne lieu de vérification de signature. Toutes les autres vérifications sont faites ici.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { GoogleConfig } from '../../config/google.js';

export const GOOGLE_FLOW_TTL_MS = 10 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 5_000;
const CLOCK_TOLERANCE_SECONDS = 60;

/** Secrets d'une tentative : conservés dans la session côté serveur, jamais envoyés au navigateur. */
export type GoogleHandshake = { state: string; nonce: string; codeVerifier: string };

/**
 * `subject` est l'identifiant stable du compte Google. L'adresse sert à l'affichage et, si Google l'a
 * vérifiée (`emailVerified`), à une demande d'inscription.
 */
export type GoogleIdentity = { subject: string; email?: string; emailVerified: boolean };

/** `reason` est un motif court, sans donnée reçue de Google. */
export class GoogleSignInError extends Error {
  constructor(readonly reason: string) {
    super(`Connexion Google refusée : ${reason}`);
    this.name = 'GoogleSignInError';
  }
}

export function createHandshake(): GoogleHandshake {
  const random = () => randomBytes(32).toString('base64url');
  return { state: random(), nonce: random(), codeVerifier: random() };
}

export function sameSecret(left: string, right: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  azp: z.string().optional(),
  exp: z.number(),
  iat: z.number(),
  nonce: z.string(),
  sub: z.string().regex(/^[\x21-\x7e]{1,255}$/),
  email: z.string().max(254).optional(),
  email_verified: z.boolean().optional(),
});

export class GoogleClient {
  constructor(
    private readonly config: GoogleConfig,
    private readonly redirectUri: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  authorizationUrl({ state, nonce, codeVerifier }: GoogleHandshake): string {
    const url = new URL(this.config.authorizationEndpoint);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state,
      nonce,
      code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return url.toString();
  }

  async identify(code: string, handshake: GoogleHandshake): Promise<GoogleIdentity> {
    return this.readIdToken(await this.exchange(code, handshake.codeVerifier), handshake.nonce);
  }

  private async exchange(code: string, codeVerifier: string): Promise<string> {
    let body: unknown;
    try {
      const response = await fetch(this.config.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          redirect_uri: this.redirectUri,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      });
      if (!response.ok) throw new GoogleSignInError(`token_http_${response.status}`);
      body = await response.json();
    } catch (error) {
      throw error instanceof GoogleSignInError ? error : new GoogleSignInError('token_unreachable');
    }
    const idToken = z.object({ id_token: z.string().max(16_384) }).safeParse(body);
    if (!idToken.success) throw new GoogleSignInError('id_token_missing');
    return idToken.data.id_token;
  }

  private readIdToken(idToken: string, nonce: string): GoogleIdentity {
    const parts = idToken.split('.');
    let payload: unknown;
    try {
      payload = parts.length === 3 ? JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) : undefined;
    } catch {
      payload = undefined;
    }
    const parsed = claimsSchema.safeParse(payload);
    if (!parsed.success) throw new GoogleSignInError('id_token_malformed');
    const claims = parsed.data;
    const now = this.now().getTime() / 1000;
    if (!this.config.issuers.includes(claims.iss)) throw new GoogleSignInError('issuer_mismatch');
    if (claims.aud !== this.config.clientId || (claims.azp !== undefined && claims.azp !== this.config.clientId)) {
      throw new GoogleSignInError('audience_mismatch');
    }
    if (claims.exp <= now - CLOCK_TOLERANCE_SECONDS || claims.iat > now + CLOCK_TOLERANCE_SECONDS) throw new GoogleSignInError('token_expired');
    if (!sameSecret(claims.nonce, nonce)) throw new GoogleSignInError('nonce_mismatch');
    return { subject: claims.sub, ...(claims.email ? { email: claims.email } : {}), emailVerified: claims.email_verified === true };
  }
}
