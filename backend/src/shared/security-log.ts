// Mission 24C — Lot 2 (M24A-08) : journal de sécurité structuré.
//
// Une ligne JSON par événement (`"type":"ai_soc_security"`), écrite sur la sortie standard
// (console.info) ou d'erreur (console.warn) selon le niveau. Le collecteur de journaux du
// déploiement (journald, fichier redirigé, SIEM) se charge de la conservation.
//
// Règles :
//   - jamais de mot de passe, de code à usage unique, d'empreinte de mot de passe, de cookie, d'identifiant de session ni
//     de corps de requête : seuls les champs typés ci-dessous existent ;
//   - les chaînes sont débarrassées des caractères de contrôle et tronquées (pas d'injection de
//     fausses lignes, pas de ligne démesurée) ;
//   - une panne de la sortie ne doit jamais faire échouer la requête.
import type { Request } from 'express';

export type SecurityLogLevel = 'info' | 'warn';

export type SecurityEventName =
  | 'auth.login.success'
  | 'auth.login.failure'
  | 'auth.login.rate_limited'
  | 'auth.login.https_required'
  | 'auth.logout'
  | 'auth.otp.sent'
  | 'auth.otp.send_failed'
  | 'auth.otp.failure'
  | 'auth.otp.rate_limited'
  | 'auth.otp.cancelled'
  | 'auth.recovery.issued'
  | 'auth.recovery.refused'
  | 'auth.recovery.password_reset'
  | 'auth.email.change_requested'
  | 'auth.email.change_failed'
  | 'auth.email.changed'
  | 'auth.reset.requested'
  | 'auth.reset.ignored'
  | 'auth.reset.failure'
  | 'auth.reset.completed'
  | 'auth.reset.rate_limited'
  | 'auth.google.linked'
  | 'auth.google.unlinked'
  | 'auth.google.failure'
  | 'auth.google.notice_failed'
  | 'auth.google.signup_requested'
  | 'auth.signup.requested'
  | 'auth.signup.ignored'
  | 'auth.signup.rate_limited'
  | 'auth.session.expired'
  | 'auth.session.revoked'
  | 'auth.password.changed'
  | 'auth.password.first_set'
  | 'auth.password.change_failed'
  | 'auth.password.rate_limited'
  | 'admin.user.created'
  | 'admin.user.role_changed'
  | 'admin.user.active_changed'
  | 'admin.user.signup_reviewed'
  | 'admin.user.password_reset'
  | 'admin.user.update_refused'
  | 'access.forbidden'
  | 'access.csrf_rejected'
  | 'imports.rate_limited'
  | 'alerts.rate_limited'
  | 'alerts.status_changed'
  | 'alerts.assignment_changed'
  | 'alerts.commented'
  | 'alerts.reopened'
  | 'alerts.modification_refused'
  | 'predictions.deleted'
  | 'assistant.chat'
  | 'assistant.failure'
  | 'assistant.rate_limited';

export type SecurityLogFields = {
  level: SecurityLogLevel;
  ip?: string;
  method?: string;
  path?: string;
  userId?: string;
  role?: string;
  actorId?: string;
  targetId?: string;
  email?: string;
  reason?: string;
  scope?: string;
  previousRole?: string;
  previousActive?: boolean;
  active?: boolean;
  /** Mission 24 (V-04) : modifications d'alertes (statut et analyste affecté avant et après). */
  operation?: string;
  previousAlertStatus?: string;
  alertStatus?: string;
  previousAssigneeId?: string | null;
  assigneeId?: string | null;
};

export type SecurityLogEntry = SecurityLogFields & {
  timestamp: string;
  event: SecurityEventName;
};

export type SecurityLogSink = (entry: SecurityLogEntry) => void;

const MAX_FIELD_LENGTH = 256;
// Caractères de contrôle C0/C1 et séparateurs de ligne Unicode (U+2028, U+2029).
// eslint-disable-next-line no-control-regex -- recherche volontaire des caractères de contrôle.
const CONTROL_CHARACTERS = new RegExp('[\u0000-\u001f\u007f-\u009f\u2028\u2029]', 'g');

function sanitize(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const cleaned = value.replace(CONTROL_CHARACTERS, '?');
  return cleaned.length > MAX_FIELD_LENGTH ? `${cleaned.slice(0, MAX_FIELD_LENGTH - 1)}…` : cleaned;
}

/** Ligne JSON unique, champs nettoyés ; `type` permet de filtrer ces lignes dans les journaux. */
export function formatSecurityLogLine(entry: SecurityLogEntry): string {
  const line: Record<string, unknown> = { type: 'ai_soc_security' };
  for (const [key, value] of Object.entries(entry)) {
    if (value !== undefined) line[key] = sanitize(value);
  }
  return JSON.stringify(line);
}

const consoleSink: SecurityLogSink = (entry) => {
  const line = formatSecurityLogLine(entry);
  if (entry.level === 'warn') console.warn(line);
  else console.info(line);
};

let currentSink: SecurityLogSink = consoleSink;

/** Remplace la sortie (tests, collecteur dédié). Renvoie une fonction qui rétablit la précédente. */
export function setSecurityLogSink(sink: SecurityLogSink): () => void {
  const previous = currentSink;
  currentSink = sink;
  return () => {
    currentSink = previous;
  };
}

export function logSecurityEvent(event: SecurityEventName, fields: SecurityLogFields): void {
  try {
    currentSink({ timestamp: new Date().toISOString(), event, ...fields });
  } catch {
    // Le journal ne doit jamais interrompre le traitement de la requête.
  }
}

/** Contexte réseau d'une requête : adresse (req.ip, qui respecte « trust proxy »), méthode, chemin demandé sans requête. */
export function requestContext(req: Request): Pick<SecurityLogFields, 'ip' | 'method' | 'path'> {
  return {
    ...(req.ip ? { ip: req.ip } : {}),
    method: req.method,
    // Chemin demandé par le client, sans la chaîne de requête (qui peut contenir des données).
    path: req.originalUrl.split('?', 1)[0] ?? '',
  };
}
