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
  };
}
