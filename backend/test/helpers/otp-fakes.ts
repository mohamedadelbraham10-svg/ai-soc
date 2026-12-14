// Mission AUTH-01 — doubles de test : stockage OTP en mémoire (mêmes règles que le dépôt MongoDB)
// et messagerie qui capture les codes. Aucun e-mail n'est envoyé.
import { randomUUID } from 'node:crypto';
import type { ObjectId } from 'mongodb';
import type { OtpMailer, OtpMessage } from '../../src/modules/auth/otp.mailer.js';
import {
  codeExpiry, OTP_FAILURE_LONG_LIMIT, OTP_FAILURE_LONG_WINDOW_MS, OTP_FAILURE_SHORT_LIMIT, OTP_FAILURE_SHORT_WINDOW_MS,
  OTP_MAX_ATTEMPTS, OTP_MAX_SENDS, OTP_RESEND_COOLDOWN_MS, OTP_SEND_LIMIT, OTP_SEND_WINDOW_MS,
  type OtpChallenge, type OtpStore,
} from '../../src/modules/auth/otp.repository.js';

export class CapturingMailer implements OtpMailer {
  readonly messages: OtpMessage[] = [];
  failure: Error | undefined;

  async sendCode(message: OtpMessage): Promise<void> {
    if (this.failure) throw this.failure;
    this.messages.push(message);
  }

  get lastCode(): string {
    const last = this.messages.at(-1);
    if (!last) throw new Error('Aucun code envoyé.');
    return last.code;
  }
}

/** Un code de 6 chiffres différent de celui fourni. */
export function wrongCode(code: string, offset = 1): string {
  return ((Number(code) + offset) % 1_000_000).toString().padStart(6, '0');
}

type Entry = { id: string; at: number };

export class MemoryOtpStore implements OtpStore {
  readonly challenges = new Map<string, OtpChallenge>();
  readonly limits = new Map<string, { failures: Entry[]; sends: Entry[] }>();

  async ensureIndexes(): Promise<void> {}

  async createChallenge(challenge: OtpChallenge): Promise<void> {
    this.challenges.set(challenge._id, { ...challenge });
  }

  async findActive(id: string, now: Date): Promise<OtpChallenge | null> {
    return this.active(id, now);
  }

  /** Synchrone : aucune autre requête ne peut s'intercaler entre la lecture et l'écriture. */
  private active(id: string, now: Date): OtpChallenge | null {
    const challenge = this.challenges.get(id);
    return challenge && !challenge.consumedAt && challenge.expiresAt > now && challenge.attempts < OTP_MAX_ATTEMPTS
      ? { ...challenge } : null;
  }

  async registerAttempt(id: string, now: Date): Promise<OtpChallenge | null> {
    if (!this.active(id, now)) return null;
    const challenge = this.challenges.get(id)!;
    challenge.attempts += 1;
    return { ...challenge };
  }

  async consume(id: string, codeHash: string, now: Date): Promise<boolean> {
    const challenge = this.challenges.get(id);
    if (!challenge || challenge.consumedAt || challenge.codeHash !== codeHash || challenge.codeExpiresAt <= now || challenge.expiresAt <= now) return false;
    challenge.consumedAt = now;
    return true;
  }

  async replaceCode(id: string, codeHash: string, now: Date): Promise<OtpChallenge | null> {
    const current = this.active(id, now);
    if (!current || current.sendCount >= OTP_MAX_SENDS || current.lastSentAt.getTime() > now.getTime() - OTP_RESEND_COOLDOWN_MS) return null;
    const updated: OtpChallenge = {
      ...current, codeHash, codeSource: 'email', codeExpiresAt: codeExpiry(now, current.expiresAt), lastSentAt: now, sendCount: current.sendCount + 1,
    };
    this.challenges.set(id, updated);
    return { ...updated };
  }

  async deleteChallenge(id: string): Promise<void> {
    this.challenges.delete(id);
  }

  async reserveFailure(userId: ObjectId, now: Date): Promise<string | null> {
    if (this.locked(userId, now)) return null;
    const entry = { id: randomUUID(), at: now.getTime() };
    this.entries(userId).failures.push(entry);
    return entry.id;
  }

  async releaseFailure(userId: ObjectId, reservation: string): Promise<void> {
    const entries = this.entries(userId);
    entries.failures = entries.failures.filter((entry) => entry.id !== reservation);
  }

  async isFailureLocked(userId: ObjectId, now: Date): Promise<boolean> {
    return this.locked(userId, now);
  }

  private locked(userId: ObjectId, now: Date): boolean {
    const since = (windowMs: number) => this.entries(userId).failures.filter((entry) => entry.at > now.getTime() - windowMs).length;
    return since(OTP_FAILURE_SHORT_WINDOW_MS) >= OTP_FAILURE_SHORT_LIMIT || since(OTP_FAILURE_LONG_WINDOW_MS) >= OTP_FAILURE_LONG_LIMIT;
  }

  async reserveSend(userId: ObjectId, now: Date): Promise<string | null> {
    const { sends } = this.entries(userId);
    if (sends.filter((entry) => entry.at > now.getTime() - OTP_SEND_WINDOW_MS).length >= OTP_SEND_LIMIT) return null;
    const entry = { id: randomUUID(), at: now.getTime() };
    sends.push(entry);
    return entry.id;
  }

  private entries(userId: ObjectId) {
    const key = userId.toHexString();
    const existing = this.limits.get(key) ?? { failures: [], sends: [] };
    this.limits.set(key, existing);
    return existing;
  }
}
