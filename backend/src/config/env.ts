import { z } from 'zod';
import { authOtpEnvironment, parseAuthOtpConfig, type AuthOtpConfig } from './auth-otp.js';
import { geminiEnvironment, parseGeminiConfig, type GeminiConfig } from './gemini.js';
import { googleEnvironment, parseGoogleConfig, type GoogleConfig } from './google.js';
import { parseMlApiBaseUrl } from './ml-api-url.js';
import { parseMongoUri } from './mongodb-uri.js';

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  // Mission MONGODB-05 : serveur local uniquement (voir mongodb-uri.ts).
  MONGODB_URI: z.string().optional(),
  // Mission 24 (clôture) : pas de valeur par défaut ici. Le repli sur ai_soc_dev n'existe qu'en
  // développement (voir resolveMongoDatabase) ; en production et en test, la base est explicite.
  MONGODB_DB: z.string().trim().min(1).max(63).optional(),
  FRONTEND_ORIGIN: z.url().default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(32),
  SESSION_STORE_HMAC_KEY: z.string().min(32),
  AI_SOC_ML_API_URL: z.string().optional(),
  // Mission 24C : seules deux valeurs. L'API n'écoute que sur 127.0.0.1, donc un proxy de
  // confiance est forcément local ; « true », un nombre ou une liste sont refusés.
  AI_SOC_TRUST_PROXY: z.enum(['false', 'loopback']).default('false'),
  // Mission DEPLOY-01 : mode hébergé (Render + MongoDB Atlas + Vercel). Absent : tout reste local.
  AI_SOC_HOSTING: z.enum(['render']).optional(),
  // Nombre exact de proxys devant l'API en mode hébergé : Vercel, Cloudflare puis deux relais Render.
  // À vérifier sur le déploiement réel (adresse « ip » des journaux de sécurité).
  AI_SOC_TRUST_PROXY_HOPS: z.enum(['1', '2', '3', '4', '5']).optional(),
  // Secret partagé Express ↔ FastAPI (signature HMAC des requêtes et des réponses).
  AI_SOC_ML_SHARED_SECRET: z.string().min(32).max(256).optional(),
  // Empreinte SHA-256 attendue du modèle servi par FastAPI (facultative).
  AI_SOC_ML_MODEL_SHA256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // Mission AUTH-01 : double authentification par e-mail (voir auth-otp.ts).
  ...authOtpEnvironment,
  // Mission AUTH-02 : connexion avec Google (voir google.ts).
  ...googleEnvironment,
  // Mission ASSIST-01 : assistant conversationnel Gemini (voir gemini.ts).
  ...geminiEnvironment,
});

export type AppConfig = {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  mongoUri: string;
  mongoDb: string;
  frontendOrigin: string;
  sessionSecret: string;
  sessionStoreHmacKey: string;
  isProduction: boolean;
  /** Origine du service FastAPI, validée par parseMlApiBaseUrl (bouclage local uniquement). */
  mlApiBaseUrl?: string;
  /** Mission 24C : proxy HTTPS de confiance. Absent ou false : X-Forwarded-* est ignoré. */
  trustProxy?: 'loopback' | number | false;
  /** Mission DEPLOY-01 : interface d'écoute. Absente : 127.0.0.1 ; 0.0.0.0 en mode hébergé seulement. */
  listenHost?: '127.0.0.1' | '0.0.0.0';
  /** Mission DEPLOY-01 : mode hébergé (Render). Absent : déploiement local. */
  hosting?: 'render';
  /** Mission 24C : secret de signature HMAC partagé avec FastAPI. */
  mlSharedSecret?: string;
  /** Mission 24C : empreinte SHA-256 attendue du modèle (refus si différente). */
  mlExpectedModelSha256?: string;
  /** Mission AUTH-01 : double authentification par e-mail. Absent : désactivée (hors production). */
  authOtp?: AuthOtpConfig;
  /** Mission AUTH-02 : connexion avec Google. Absent : désactivée. */
  google?: GoogleConfig;
  /** Mission ASSIST-01 : assistant Gemini. Absent : désactivé. */
  gemini?: GeminiConfig;
};

export function readConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = environmentSchema.safeParse(source);

  if (!parsed.success) {
    const invalidKeys = parsed.error.issues
      .map((issue) => issue.path.join('.'))
      .filter(Boolean)
      .join(', ');

    throw new Error(`Configuration invalide. Vérifie les variables : ${invalidKeys}`);
  }

  const values = parsed.data;
  let mlApiBaseUrl: string;
  try {
    mlApiBaseUrl = parseMlApiBaseUrl(values.AI_SOC_ML_API_URL);
  } catch (error) {
    throw new Error(`Configuration invalide. ${error instanceof Error ? error.message : 'AI_SOC_ML_API_URL'}`, { cause: error });
  }

  let mongoUri: string;
  try {
    mongoUri = parseMongoUri(values.MONGODB_URI, { allowAtlas: values.AI_SOC_HOSTING === 'render' });
  } catch (error) {
    throw new Error(`Configuration invalide. ${error instanceof Error ? error.message : 'MONGODB_URI'}`, { cause: error });
  }

  // Mission DEPLOY-01 : en mode hébergé, la confiance est un nombre exact de proxys (Vercel, Render),
  // jamais « loopback » (aucun proxy local) ; hors de ce mode, le nombre de proxys est refusé.
  const hosted = values.AI_SOC_HOSTING === 'render';
  if (hosted && (values.NODE_ENV !== 'production' || values.AI_SOC_TRUST_PROXY !== 'false' || !values.AI_SOC_TRUST_PROXY_HOPS)) {
    throw new Error('Configuration invalide. En mode hébergé : NODE_ENV=production et AI_SOC_TRUST_PROXY_HOPS obligatoires, AI_SOC_TRUST_PROXY absent');
  }
  if (!hosted && values.AI_SOC_TRUST_PROXY_HOPS) {
    throw new Error('Configuration invalide. AI_SOC_TRUST_PROXY_HOPS est réservé au mode hébergé (AI_SOC_HOSTING=render)');
  }

  // Mission 24C : en production, l'API (HTTP sur 127.0.0.1) est forcément derrière un proxy HTTPS
  // local, et le service ML doit être authentifié. Sans cela, le démarrage est refusé.
  // Mission 24 (clôture) : la base MongoDB doit aussi y être désignée explicitement.
  if (values.NODE_ENV === 'production') {
    const missing = [
      ...(values.MONGODB_DB ? [] : ['MONGODB_DB']),
      ...(values.AI_SOC_TRUST_PROXY === 'loopback' || hosted ? [] : ['AI_SOC_TRUST_PROXY=loopback']),
      ...(values.AI_SOC_ML_SHARED_SECRET ? [] : ['AI_SOC_ML_SHARED_SECRET']),
      ...(values.AI_SOC_AUTH_OTP === 'required' ? [] : ['AI_SOC_AUTH_OTP=required']),
    ];
    if (missing.length > 0) {
      throw new Error(`Configuration invalide. Obligatoire en production : ${missing.join(', ')}`);
    }
  }

  let authOtp: AuthOtpConfig | undefined;
  try {
    authOtp = parseAuthOtpConfig(values, values.NODE_ENV === 'production', [
      values.SESSION_SECRET,
      values.SESSION_STORE_HMAC_KEY,
      ...(values.AI_SOC_ML_SHARED_SECRET ? [values.AI_SOC_ML_SHARED_SECRET] : []),
    ]);
  } catch (error) {
    throw new Error(`Configuration invalide. ${error instanceof Error ? error.message : 'AI_SOC_AUTH_OTP'}`, { cause: error });
  }

  let google: GoogleConfig | undefined;
  try {
    google = parseGoogleConfig(values, values.NODE_ENV === 'production');
  } catch (error) {
    throw new Error(`Configuration invalide. ${error instanceof Error ? error.message : 'AI_SOC_GOOGLE_CLIENT_ID'}`, { cause: error });
  }

  let gemini: GeminiConfig | undefined;
  try {
    gemini = parseGeminiConfig(values);
  } catch (error) {
    throw new Error(`Configuration invalide. ${error instanceof Error ? error.message : 'AI_SOC_GEMINI_API_KEY'}`, { cause: error });
  }

  return {
    nodeEnv: values.NODE_ENV,
    port: values.PORT,
    mongoUri,
    mongoDb: resolveMongoDatabase(values.NODE_ENV, values.MONGODB_DB),
    frontendOrigin: values.FRONTEND_ORIGIN,
    sessionSecret: values.SESSION_SECRET,
    sessionStoreHmacKey: values.SESSION_STORE_HMAC_KEY,
    isProduction: values.NODE_ENV === 'production',
    mlApiBaseUrl,
    trustProxy: hosted
      ? Number(values.AI_SOC_TRUST_PROXY_HOPS)
      : values.AI_SOC_TRUST_PROXY === 'loopback' ? 'loopback' : false,
    ...(hosted ? { hosting: 'render' as const, listenHost: '0.0.0.0' as const } : {}),
    ...(values.AI_SOC_ML_SHARED_SECRET ? { mlSharedSecret: values.AI_SOC_ML_SHARED_SECRET } : {}),
    ...(values.AI_SOC_ML_MODEL_SHA256 ? { mlExpectedModelSha256: values.AI_SOC_ML_MODEL_SHA256 } : {}),
    ...(authOtp ? { authOtp } : {}),
    ...(google ? { google } : {}),
    ...(gemini ? { gemini } : {}),
  };
}

/** Base de développement utilisée seulement si MONGODB_DB est absent et NODE_ENV=development. */
export const DEVELOPMENT_DEFAULT_DATABASE = 'ai_soc_dev';

/**
 * Mission 24 (clôture) : base MongoDB visée par l'application. Le repli sur ai_soc_dev est
 * réservé au développement local. En test, aucun repli : une suite ne doit jamais atteindre la
 * base de développement par défaut. (La production est déjà refusée plus haut sans MONGODB_DB.)
 */
function resolveMongoDatabase(nodeEnv: AppConfig['nodeEnv'], configured: string | undefined): string {
  if (configured) return configured;
  if (nodeEnv === 'development') return DEVELOPMENT_DEFAULT_DATABASE;
  throw new Error('Configuration invalide. Obligatoire hors développement : MONGODB_DB');
}
