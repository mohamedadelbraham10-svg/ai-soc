import { z } from 'zod';
import { parseMlApiBaseUrl } from './ml-api-url.js';

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017'),
  MONGODB_DB: z.string().min(1).default('ai_soc_dev'),
  FRONTEND_ORIGIN: z.url().default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(32),
  SESSION_STORE_HMAC_KEY: z.string().min(32),
  AI_SOC_ML_API_URL: z.string().optional(),
  // Mission 24C : seules deux valeurs. L'API n'écoute que sur 127.0.0.1, donc un proxy de
  // confiance est forcément local ; « true », un nombre ou une liste sont refusés.
  AI_SOC_TRUST_PROXY: z.enum(['false', 'loopback']).default('false'),
  // Secret partagé Express ↔ FastAPI (signature HMAC des requêtes et des réponses).
  AI_SOC_ML_SHARED_SECRET: z.string().min(32).max(256).optional(),
  // Empreinte SHA-256 attendue du modèle servi par FastAPI (facultative).
  AI_SOC_ML_MODEL_SHA256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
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
  trustProxy?: 'loopback' | false;
  /** Mission 24C : secret de signature HMAC partagé avec FastAPI. */
  mlSharedSecret?: string;
  /** Mission 24C : empreinte SHA-256 attendue du modèle (refus si différente). */
  mlExpectedModelSha256?: string;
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

  // Mission 24C : en production, l'API (HTTP sur 127.0.0.1) est forcément derrière un proxy HTTPS
  // local, et le service ML doit être authentifié. Sans cela, le démarrage est refusé.
  if (values.NODE_ENV === 'production') {
    const missing = [
      ...(values.AI_SOC_TRUST_PROXY === 'loopback' ? [] : ['AI_SOC_TRUST_PROXY=loopback']),
      ...(values.AI_SOC_ML_SHARED_SECRET ? [] : ['AI_SOC_ML_SHARED_SECRET']),
    ];
    if (missing.length > 0) {
      throw new Error(`Configuration invalide. Obligatoire en production : ${missing.join(', ')}`);
    }
  }

  return {
    nodeEnv: values.NODE_ENV,
    port: values.PORT,
    mongoUri: values.MONGODB_URI,
    mongoDb: values.MONGODB_DB,
    frontendOrigin: values.FRONTEND_ORIGIN,
    sessionSecret: values.SESSION_SECRET,
    sessionStoreHmacKey: values.SESSION_STORE_HMAC_KEY,
    isProduction: values.NODE_ENV === 'production',
    mlApiBaseUrl,
    trustProxy: values.AI_SOC_TRUST_PROXY === 'loopback' ? 'loopback' : false,
    ...(values.AI_SOC_ML_SHARED_SECRET ? { mlSharedSecret: values.AI_SOC_ML_SHARED_SECRET } : {}),
    ...(values.AI_SOC_ML_MODEL_SHA256 ? { mlExpectedModelSha256: values.AI_SOC_ML_MODEL_SHA256 } : {}),
  };
}
