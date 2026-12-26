// Mission AUTH-01 — configuration de la double authentification par e-mail.
//
// AI_SOC_AUTH_OTP=required active la 2FA ; « disabled » (défaut hors production) conserve la
// connexion par mot de passe seul et ne crée aucune collection. En production, « required » est
// obligatoire : le serveur refuse de démarrer sans.
import { z } from 'zod';

export const authOtpEnvironment = {
  AI_SOC_AUTH_OTP: z.enum(['required', 'disabled']).optional(),
  AI_SOC_OTP_HMAC_KEY: z.string().optional(),
  AI_SOC_SMTP_HOST: z.string().optional(),
  AI_SOC_SMTP_PORT: z.string().optional(),
  AI_SOC_SMTP_SECURITY: z.enum(['none', 'starttls', 'tls']).optional(),
  AI_SOC_SMTP_USER: z.string().optional(),
  AI_SOC_SMTP_PASSWORD: z.string().optional(),
  AI_SOC_SMTP_FROM: z.string().optional(),
  // Mission AUTH-07 : hors production, autorise explicitement un vrai serveur d'envoi.
  AI_SOC_SMTP_ALLOW_REMOTE: z.enum(['true', 'false']).optional(),
  // Mission DEPLOY-01 : Render gratuit bloque les ports SMTP sortants ; « brevo » envoie les e-mails
  // par l'API HTTPS de Brevo. L'expéditeur reste AI_SOC_SMTP_FROM (adresse validée chez Brevo).
  AI_SOC_MAIL_TRANSPORT: z.enum(['smtp', 'brevo']).optional(),
  AI_SOC_BREVO_API_KEY: z.string().optional(),
};

export type BrevoConfig = { apiKey: string; from: string };

export type SmtpConfig = {
  host: string;
  port: number;
  security: 'none' | 'starttls' | 'tls';
  from: string;
  user?: string;
  password?: string;
};

export type AuthOtpConfig =
  | { hmacKey: string; smtp: SmtpConfig; brevo?: undefined }
  | { hmacKey: string; brevo: BrevoConfig; smtp?: undefined };

type Values = {
  AI_SOC_AUTH_OTP?: 'required' | 'disabled' | undefined;
  AI_SOC_OTP_HMAC_KEY?: string | undefined;
  AI_SOC_SMTP_HOST?: string | undefined;
  AI_SOC_SMTP_PORT?: string | undefined;
  AI_SOC_SMTP_SECURITY?: 'none' | 'starttls' | 'tls' | undefined;
  AI_SOC_SMTP_USER?: string | undefined;
  AI_SOC_SMTP_PASSWORD?: string | undefined;
  AI_SOC_SMTP_FROM?: string | undefined;
  AI_SOC_SMTP_ALLOW_REMOTE?: 'true' | 'false' | undefined;
  AI_SOC_MAIL_TRANSPORT?: 'smtp' | 'brevo' | undefined;
  AI_SOC_BREVO_API_KEY?: string | undefined;
};

/** Mission DEPLOY-01 : envoi par l'API HTTPS de Brevo (clé et expéditeur seulement). */
function parseBrevoConfig(values: Values, otherSecrets: string[]): AuthOtpConfig {
  const apiKey = values.AI_SOC_BREVO_API_KEY?.trim() ?? '';
  const invalid = [
    ...((values.AI_SOC_OTP_HMAC_KEY?.length ?? 0) >= 32 ? [] : ['AI_SOC_OTP_HMAC_KEY (32 caractères au moins)']),
    ...(/^[\x21-\x7e]{20,200}$/.test(apiKey) ? [] : ['AI_SOC_BREVO_API_KEY']),
    ...(z.email().safeParse(values.AI_SOC_SMTP_FROM).success ? [] : ['AI_SOC_SMTP_FROM']),
  ];
  if (invalid.length > 0) throw new Error(`Double authentification mal configurée : ${invalid.join(', ')}`);
  if (otherSecrets.includes(values.AI_SOC_OTP_HMAC_KEY!)) {
    throw new Error('Double authentification mal configurée : AI_SOC_OTP_HMAC_KEY doit être différente des autres secrets');
  }
  return { hmacKey: values.AI_SOC_OTP_HMAC_KEY!, brevo: { apiKey, from: values.AI_SOC_SMTP_FROM! } };
}

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1']);

/** undefined : 2FA désactivée. Les messages citent les variables, jamais leurs valeurs. */
export function parseAuthOtpConfig(values: Values, isProduction: boolean, otherSecrets: string[]): AuthOtpConfig | undefined {
  if (values.AI_SOC_AUTH_OTP !== 'required') return undefined;
  if (values.AI_SOC_MAIL_TRANSPORT === 'brevo') {
    // Comme un serveur SMTP distant (AUTH-07) : de vrais e-mails hors production seulement sur accord explicite.
    if (!isProduction && values.AI_SOC_SMTP_ALLOW_REMOTE !== 'true') {
      throw new Error('Double authentification mal configurée : hors production, AI_SOC_MAIL_TRANSPORT=brevo exige AI_SOC_SMTP_ALLOW_REMOTE=true');
    }
    return parseBrevoConfig(values, otherSecrets);
  }

  const port = Number(values.AI_SOC_SMTP_PORT);
  const security = values.AI_SOC_SMTP_SECURITY;
  const host = values.AI_SOC_SMTP_HOST?.trim();
  const invalid = [
    ...((values.AI_SOC_OTP_HMAC_KEY?.length ?? 0) >= 32 ? [] : ['AI_SOC_OTP_HMAC_KEY (32 caractères au moins)']),
    ...(host ? [] : ['AI_SOC_SMTP_HOST']),
    ...(Number.isInteger(port) && port >= 1 && port <= 65_535 ? [] : ['AI_SOC_SMTP_PORT']),
    ...(security ? [] : ['AI_SOC_SMTP_SECURITY']),
    ...(z.email().safeParse(values.AI_SOC_SMTP_FROM).success ? [] : ['AI_SOC_SMTP_FROM']),
    ...(Boolean(values.AI_SOC_SMTP_USER) === Boolean(values.AI_SOC_SMTP_PASSWORD) ? [] : ['AI_SOC_SMTP_USER et AI_SOC_SMTP_PASSWORD (ensemble)']),
  ];
  if (invalid.length > 0) throw new Error(`Double authentification mal configurée : ${invalid.join(', ')}`);

  if (otherSecrets.includes(values.AI_SOC_OTP_HMAC_KEY!)) {
    throw new Error('Double authentification mal configurée : AI_SOC_OTP_HMAC_KEY doit être différente des autres secrets');
  }
  if (isProduction && security === 'none') {
    throw new Error('Double authentification mal configurée : AI_SOC_SMTP_SECURITY=none est interdit en production');
  }
  // Hors production, aucun véritable e-mail par défaut : seul un serveur de ce poste (Mailpit) est
  // accepté. Mission AUTH-07 : AI_SOC_SMTP_ALLOW_REMOTE=true autorise un vrai serveur (Gmail, par
  // exemple), seulement chiffré et avec identifiants.
  if (!isProduction && !loopbackHosts.has(host!.toLowerCase())) {
    if (values.AI_SOC_SMTP_ALLOW_REMOTE !== 'true') {
      throw new Error('Double authentification mal configurée : hors production, AI_SOC_SMTP_HOST doit être local (Mailpit), sauf avec AI_SOC_SMTP_ALLOW_REMOTE=true');
    }
    if (security === 'none' || !values.AI_SOC_SMTP_USER) {
      throw new Error('Double authentification mal configurée : un serveur SMTP distant exige AI_SOC_SMTP_SECURITY=tls ou starttls, AI_SOC_SMTP_USER et AI_SOC_SMTP_PASSWORD');
    }
  }

  return {
    hmacKey: values.AI_SOC_OTP_HMAC_KEY!,
    smtp: {
      host: host!,
      port,
      security: security!,
      from: values.AI_SOC_SMTP_FROM!,
      ...(values.AI_SOC_SMTP_USER ? { user: values.AI_SOC_SMTP_USER, password: values.AI_SOC_SMTP_PASSWORD! } : {}),
    },
  };
}
