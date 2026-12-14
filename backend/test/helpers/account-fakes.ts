// Mission AUTH-03 — doubles de test : demandes en mémoire (mêmes règles que le dépôt MongoDB) et
// messagerie qui capture les messages. Aucun e-mail n'est envoyé.
import type { ObjectId } from 'mongodb';
import type { AccountMailer, MailContent } from '../../src/modules/auth/account.mail.js';
import {
  EMAIL_CHANGE_MAX_ATTEMPTS, type AccountRequestStore, type EmailChangeRequest, type PasswordResetRequest,
} from '../../src/modules/auth/account.repository.js';

export class CapturingAccountMailer implements AccountMailer {
  readonly messages: (MailContent & { to: string })[] = [];
  failure: Error | undefined;

  async sendMail(to: string, content: MailContent): Promise<void> {
    if (this.failure) throw this.failure;
    this.messages.push({ to, ...content });
  }

  get lastCode(): string {
    return this.find(/: (\d{6})$/m);
  }

  get lastToken(): string {
    return this.find(/#token=([\w-]+)$/m);
  }

  private find(pattern: RegExp): string {
    const value = pattern.exec(this.messages.at(-1)?.text ?? '')?.[1];
    if (!value) throw new Error('Le dernier message ne contient pas la valeur attendue.');
    return value;
  }
}

export class MemoryAccountStore implements AccountRequestStore {
  readonly emailChanges = new Map<string, EmailChangeRequest>();
  readonly passwordResets = new Map<string, PasswordResetRequest>();

  async ensureIndexes(): Promise<void> {}

  async saveEmailChange(request: EmailChangeRequest): Promise<void> {
    this.emailChanges.set(request._id.toHexString(), { ...request });
  }

  async findEmailChange(userId: ObjectId, now: Date): Promise<EmailChangeRequest | null> {
    const request = this.emailChanges.get(userId.toHexString());
    return request && request.expiresAt > now && request.attempts < EMAIL_CHANGE_MAX_ATTEMPTS ? { ...request } : null;
  }

  async registerEmailChangeAttempt(userId: ObjectId, now: Date): Promise<EmailChangeRequest | null> {
    const request = this.emailChanges.get(userId.toHexString());
    if (!request || request.expiresAt <= now || request.attempts >= EMAIL_CHANGE_MAX_ATTEMPTS) return null;
    request.attempts += 1;
    return { ...request };
  }

  async takeEmailChange(userId: ObjectId, requestId: string, now: Date): Promise<boolean> {
    const request = this.emailChanges.get(userId.toHexString());
    return request !== undefined && request.requestId === requestId && request.expiresAt > now
      && this.emailChanges.delete(userId.toHexString());
  }

  async deleteEmailChange(userId: ObjectId): Promise<void> {
    this.emailChanges.delete(userId.toHexString());
  }

  async savePasswordReset(request: PasswordResetRequest): Promise<void> {
    this.passwordResets.set(request._id, { ...request });
  }

  async takePasswordReset(tokenHash: string, now: Date): Promise<PasswordResetRequest | null> {
    const request = this.passwordResets.get(tokenHash);
    if (!request || request.expiresAt <= now) return null;
    this.passwordResets.delete(tokenHash);
    return request;
  }

  async deletePasswordResets(userId: ObjectId): Promise<void> {
    for (const [key, request] of this.passwordResets) if (request.userId.equals(userId)) this.passwordResets.delete(key);
  }
}
