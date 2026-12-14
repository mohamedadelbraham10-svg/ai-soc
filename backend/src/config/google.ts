// Mission AUTH-02 — configuration de la connexion avec Google (OpenID Connect).
//
// Désactivée tant que l'identifiant client et le secret sont absents. Les adresses de Google sont
// fixes. AI_SOC_GOOGLE_TEST_ORIGIN les remplace par un faux serveur de ce poste, pour les tests :
// elle est refusée en production.
import { z } from 'zod';

export const googleEnvironment = {
  AI_SOC_GOOGLE_CLIENT_ID: z.string().optional(),
  AI_SOC_GOOGLE_CLIENT_SECRET: z.string().optional(),
  AI_SOC_GOOGLE_TEST_ORIGIN: z.string().optional(),
};

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  /** Valeurs acceptées pour l'émetteur du jeton (Google documente les deux formes). */
  issuers: string[];
};

type Values = {
  AI_SOC_GOOGLE_CLIENT_ID?: string | undefined;
  AI_SOC_GOOGLE_CLIENT_SECRET?: string | undefined;
  AI_SOC_GOOGLE_TEST_ORIGIN?: string | undefined;
};

/** undefined : connexion Google désactivée. Les messages citent les variables, jamais leurs valeurs. */
export function parseGoogleConfig(values: Values, isProduction: boolean): GoogleConfig | undefined {
  const clientId = values.AI_SOC_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = values.AI_SOC_GOOGLE_CLIENT_SECRET?.trim();
  const testOrigin = values.AI_SOC_GOOGLE_TEST_ORIGIN?.trim();
  if (testOrigin && isProduction) throw new Error('AI_SOC_GOOGLE_TEST_ORIGIN est interdite en production');
  if (!clientId && !clientSecret) return undefined;
  if (!clientId || !clientSecret) {
    throw new Error('AI_SOC_GOOGLE_CLIENT_ID et AI_SOC_GOOGLE_CLIENT_SECRET doivent être définies ensemble');
  }
  if (testOrigin) {
    if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(testOrigin)) {
      throw new Error('AI_SOC_GOOGLE_TEST_ORIGIN doit être de la forme http://127.0.0.1:port');
    }
    return { clientId, clientSecret, authorizationEndpoint: `${testOrigin}/authorize`, tokenEndpoint: `${testOrigin}/token`, issuers: [testOrigin] };
  }
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new Error('AI_SOC_GOOGLE_CLIENT_ID doit se terminer par .apps.googleusercontent.com');
  }
  return {
    clientId,
    clientSecret,
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
  };
}
