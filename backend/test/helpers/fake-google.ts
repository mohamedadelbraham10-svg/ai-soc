// Mission AUTH-02 — faux serveur Google local, qui applique les mêmes contrôles que le vrai : code à
// usage unique, secret client, adresse de retour et PKCE. Aucune connexion vers Internet.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { GoogleConfig } from '../../src/config/google.js';

export const fakeGoogleClient = { clientId: 'client-de-test', clientSecret: 'secret-client-de-test' };

type Pending = { challenge: string; nonce: string; redirectUri: string };

export class FakeGoogle {
  /** Compte Google « choisi » par l'utilisateur. */
  subject = '100000000000000000001';
  email: string | undefined = 'personne@gmail.test';
  /** Remplace des champs du jeton d'identité (undefined : champ retiré). */
  claims: Record<string, unknown> = {};
  /** Remplace entièrement la réponse du point d'accès aux jetons. */
  tokenResponse: { status: number; body: string } | undefined;
  tokenRequests = 0;
  now = () => Date.now();
  private readonly pending = new Map<string, Pending>();
  private server: Server | undefined;
  origin = '';

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', this.origin);
      if (req.method === 'GET' && url.pathname === '/authorize') {
        res.writeHead(302, { Location: this.approve(url.toString()) }).end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const { status, body: answer } = this.token(new URLSearchParams(body));
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(answer);
      });
    });
    await new Promise<void>((resolve) => { this.server!.listen(port, '127.0.0.1', resolve); });
    this.origin = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  config(): GoogleConfig {
    return { ...fakeGoogleClient, authorizationEndpoint: `${this.origin}/authorize`, tokenEndpoint: `${this.origin}/token`, issuers: [this.origin] };
  }

  /** L'utilisateur accepte : renvoie l'adresse de retour, avec le code et le state. */
  approve(authorizationUrl: string): string {
    const query = new URL(authorizationUrl).searchParams;
    const required = { client_id: fakeGoogleClient.clientId, response_type: 'code', scope: 'openid email', code_challenge_method: 'S256' };
    for (const [name, value] of Object.entries(required)) if (query.get(name) !== value) throw new Error(`Paramètre ${name} inattendu.`);
    const code = randomBytes(16).toString('hex');
    this.pending.set(code, { challenge: query.get('code_challenge')!, nonce: query.get('nonce')!, redirectUri: query.get('redirect_uri')! });
    return `${query.get('redirect_uri')}?${new URLSearchParams({ state: query.get('state')!, code })}`;
  }

  private token(form: URLSearchParams): { status: number; body: string } {
    this.tokenRequests += 1;
    if (this.tokenResponse) return this.tokenResponse;
    const code = form.get('code') ?? '';
    const pending = this.pending.get(code);
    this.pending.delete(code);
    const valid = pending !== undefined
      && form.get('grant_type') === 'authorization_code'
      && form.get('client_id') === fakeGoogleClient.clientId
      && form.get('client_secret') === fakeGoogleClient.clientSecret
      && form.get('redirect_uri') === pending.redirectUri
      && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === pending.challenge;
    if (!valid) return { status: 400, body: JSON.stringify({ error: 'invalid_grant' }) };
    const issuedAt = Math.floor(this.now() / 1000);
    const claims = {
      iss: this.origin, aud: fakeGoogleClient.clientId, azp: fakeGoogleClient.clientId, sub: this.subject, email: this.email, email_verified: true,
      nonce: pending.nonce, iat: issuedAt, exp: issuedAt + 3600, ...this.claims,
    };
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return { status: 200, body: JSON.stringify({ access_token: 'inutilise', id_token: `${encode({ alg: 'RS256' })}.${encode(claims)}.signature` }) };
  }
}
