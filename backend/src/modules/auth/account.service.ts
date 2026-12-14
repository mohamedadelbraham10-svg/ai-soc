// Mission AUTH-03 — changement d'adresse e-mail et mot de passe oublié : règles, sans HTTP.
import { createHash, randomBytes } from 'node:crypto';
import type { ObjectId } from 'mongodb';
import { normalizeEmail, type UserDocument, type UserStore } from '../../db/users.js';
import { credentialTagFor } from '../../middleware/auth.js';
import {
  emailAlreadyUsedMail, emailChangeCodeMail, emailChangedMail, passwordResetDoneMail, passwordResetMail,
  type AccountMailer, type MailContent,
} from './account.mail.js';
import {
  EMAIL_CHANGE_MAX_ATTEMPTS, EMAIL_CHANGE_TTL_MS, PASSWORD_RESET_TTL_MS, type AccountRequestStore,
} from './account.repository.js';
import { generateChallengeId, generateOtpCode, hashOtpCode, maskEmail, otpHashMatches } from './otp.code.js';
import type { OtpStore } from './otp.repository.js';
import { mailErrorCode } from './otp.service.js';
import { hashPassword } from './passwords.js';

export type EmailChangeStatus = { maskedEmail: string; expiresInSeconds: number };
export type Delivery = { delivery: 'sent' | 'failed'; deliveryError?: string };

export type EmailChangeStart =
  | ({ outcome: 'started'; status: EmailChangeStatus } & Delivery)
  | { outcome: 'rate_limited' | 'unchanged' };
export type EmailChangeConfirm =
  | ({ outcome: 'changed'; user: UserDocument } & Delivery)
  | { outcome: 'invalid'; attemptsRemaining: number }
  | { outcome: 'rate_limited' | 'restart_required' | 'email_taken' };
export type ResetRequest =
  | { outcome: 'ignored'; reason: string; userId?: string }
  | ({ outcome: 'issued'; userId: string } & Delivery);
export type ResetConfirm =
  | ({ outcome: 'reset'; userId: string } & Delivery)
  | { outcome: 'invalid'; userId?: string };

export type AccountServiceOptions = {
  store: AccountRequestStore;
  /** Plafonds d'envois et d'échecs par compte, partagés avec la connexion (AUTH-01). */
  limits: Pick<OtpStore, 'reserveSend' | 'reserveFailure' | 'releaseFailure'>;
  users: UserStore;
  mailer: AccountMailer;
  hmacKey: string;
  /** Origine configurée du frontend : jamais déduite de la requête (en-tête Host falsifiable). */
  frontendOrigin: string;
  now?: () => Date;
};

export class AccountService {
  private readonly now: () => Date;

  constructor(private readonly options: AccountServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async emailChangeStatus(userId: ObjectId): Promise<EmailChangeStatus | null> {
    const now = this.now();
    const request = await this.options.store.findEmailChange(userId, now);
    return request ? toStatus(request.newEmail, request.expiresAt, now) : null;
  }

  /**
   * Appelé après vérification du mot de passe actuel. Une adresse déjà utilisée donne la même
   * réponse : la demande existe, mais le message envoyé ne contient pas de code.
   */
  async startEmailChange(user: UserDocument, requestedEmail: string): Promise<EmailChangeStart> {
    const { store, limits, users, hmacKey } = this.options;
    const newEmail = normalizeEmail(requestedEmail);
    if (newEmail === user.emailNormalized) return { outcome: 'unchanged' };
    const now = this.now();
    if (!(await limits.reserveSend(user._id, now))) return { outcome: 'rate_limited' };

    const requestId = generateChallengeId();
    const code = generateOtpCode();
    const expiresAt = new Date(now.getTime() + EMAIL_CHANGE_TTL_MS);
    await store.saveEmailChange({
      _id: user._id,
      requestId,
      newEmail,
      credentialTag: credentialTagFor(user),
      codeHash: hashOtpCode(hmacKey, requestId, user._id.toHexString(), code),
      attempts: 0,
      expiresAt,
    });
    const taken = await users.findByEmail(newEmail);
    const delivery = await this.deliver(newEmail, taken ? emailAlreadyUsedMail() : emailChangeCodeMail(code, EMAIL_CHANGE_TTL_MS / 60_000));
    return { outcome: 'started', status: toStatus(newEmail, expiresAt, now), ...delivery };
  }

  /** L'essai est compté avant la comparaison, pour la demande puis pour le compte. */
  async confirmEmailChange(user: UserDocument, code: string): Promise<EmailChangeConfirm> {
    const { store, limits, users, hmacKey } = this.options;
    const now = this.now();
    const request = await store.registerEmailChangeAttempt(user._id, now);
    if (!request) return { outcome: 'restart_required' };
    const reservation = await limits.reserveFailure(user._id, now);
    if (!reservation) {
      await store.deleteEmailChange(user._id);
      return { outcome: 'rate_limited' };
    }

    if (!otpHashMatches(request.codeHash, hashOtpCode(hmacKey, request.requestId, user._id.toHexString(), code))) {
      const attemptsRemaining = EMAIL_CHANGE_MAX_ATTEMPTS - request.attempts;
      if (attemptsRemaining > 0) return { outcome: 'invalid', attemptsRemaining };
      await store.deleteEmailChange(user._id);
      return { outcome: 'restart_required' };
    }
    await limits.releaseFailure(user._id, reservation);
    if (!(await store.takeEmailChange(user._id, request.requestId, now))) return { outcome: 'restart_required' };
    if (credentialTagFor(user) !== request.credentialTag || !users.updateEmail) return { outcome: 'restart_required' };

    const result = await users.updateEmail(user, request.newEmail);
    if (result === 'email_taken') return { outcome: 'email_taken' };
    if (result === 'stale') return { outcome: 'restart_required' };
    // Les liens déjà envoyés à l'ancienne adresse sont déjà invalides (état du compte modifié).
    await store.deletePasswordResets(user._id);
    const delivery = await this.deliver(user.emailNormalized, emailChangedMail(maskEmail(request.newEmail)));
    return { outcome: 'changed', user: result, ...delivery };
  }

  async cancelEmailChange(userId: ObjectId): Promise<void> {
    await this.options.store.deleteEmailChange(userId);
  }

  /**
   * Les administrateurs sont exclus : le code de connexion arrive dans la même boîte, qui
   * suffirait donc à prendre leur compte. Ils utilisent la commande locale `auth:reset-admin`.
   */
  async requestPasswordReset(email: string): Promise<ResetRequest> {
    const { store, users, frontendOrigin } = this.options;
    const user = await users.findByEmail(email);
    if (!user) return { outcome: 'ignored', reason: 'unknown_account' };
    const userId = user._id.toHexString();
    if (!user.active) return { outcome: 'ignored', reason: 'inactive_account', userId };
    if (user.role === 'admin') return { outcome: 'ignored', reason: 'admin_account', userId };

    const token = randomBytes(32).toString('base64url');
    await store.savePasswordReset({
      _id: hashResetToken(token),
      userId: user._id,
      credentialTag: credentialTagFor(user),
      expiresAt: new Date(this.now().getTime() + PASSWORD_RESET_TTL_MS),
    });
    // Le jeton est dans le fragment (#) : il n'est envoyé ni au serveur web, ni dans Referer.
    const link = `${frontendOrigin}/reset-password#token=${token}`;
    const delivery = await this.deliver(user.emailNormalized, passwordResetMail(link, PASSWORD_RESET_TTL_MS / 60_000));
    return { outcome: 'issued', userId, ...delivery };
  }

  /** N'ouvre aucune session : l'utilisateur se connecte ensuite normalement, code compris. */
  async confirmPasswordReset(token: string, newPassword: string): Promise<ResetConfirm> {
    const { store, users } = this.options;
    const request = await store.takePasswordReset(hashResetToken(token), this.now());
    if (!request) return { outcome: 'invalid' };
    const userId = request.userId.toHexString();
    const user = await users.findById(userId);
    if (!user || !user.active || user.role === 'admin' || credentialTagFor(user) !== request.credentialTag || !users.updatePassword) {
      return { outcome: 'invalid', userId };
    }
    if (!(await users.updatePassword(userId, await hashPassword(newPassword), user.passwordHash))) return { outcome: 'invalid', userId };
    await store.deletePasswordResets(user._id);
    return { outcome: 'reset', userId, ...(await this.deliver(user.emailNormalized, passwordResetDoneMail())) };
  }

  private async deliver(to: string, content: MailContent): Promise<Delivery> {
    try {
      await this.options.mailer.sendMail(to, content);
      return { delivery: 'sent' };
    } catch (error) {
      return { delivery: 'failed', deliveryError: mailErrorCode(error) };
    }
  }
}

/** Le jeton a 256 bits aléatoires : une empreinte simple suffit (contrairement à un code à 6 chiffres). */
function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toStatus(newEmail: string, expiresAt: Date, now: Date): EmailChangeStatus {
  return { maskedEmail: maskEmail(newEmail), expiresInSeconds: Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / 1000)) };
}
