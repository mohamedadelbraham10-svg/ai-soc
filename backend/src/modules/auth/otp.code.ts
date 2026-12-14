// Mission AUTH-01 — génération et empreinte des codes à usage unique (OTP) envoyés par e-mail.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const OTP_CODE_LENGTH = 6;

/** Code de 6 chiffres, uniforme (randomInt rejette le biais de modulo), zéros initiaux compris. */
export function generateOtpCode(): string {
  return randomInt(0, 10 ** OTP_CODE_LENGTH).toString().padStart(OTP_CODE_LENGTH, '0');
}

/** Identifiant opaque d'un défi (256 bits) : conservé côté serveur, jamais envoyé au client. */
export function generateChallengeId(): string {
  return randomBytes(32).toString('hex');
}

/**
 * HMAC-SHA256 avec une clé dédiée du serveur. Un simple SHA-256 serait inutile : un million de
 * codes se teste instantanément. Le défi et le compte font partie du message : une empreinte
 * copiée vers un autre défi n'est pas valide.
 */
export function hashOtpCode(key: string, challengeId: string, userId: string, code: string): string {
  return createHmac('sha256', key).update(`ai-soc-otp-v1\n${challengeId}\n${userId}\n${code}`).digest('hex');
}

export function otpHashMatches(expectedHex: string, actualHex: string): boolean {
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(actualHex, 'hex');
  return expected.length === actual.length && expected.length > 0 && timingSafeEqual(expected, actual);
}

/** Adresse partiellement masquée : « a•••@example.test ». La longueur réelle n'est pas révélée. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${email.slice(0, 1)}•••${email.slice(at)}`;
}
