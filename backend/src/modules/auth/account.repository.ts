// Mission AUTH-03 — demandes temporaires de changement d'adresse e-mail et de réinitialisation du
// mot de passe. Comme pour AUTH-01, chaque décision est UNE opération atomique sur UN document et
// les dates sont vérifiées dans les filtres : les index TTL ne servent qu'au nettoyage.
import type { Collection, Db, ObjectId } from 'mongodb';

export const EMAIL_CHANGE_TTL_MS = 15 * 60 * 1000;
export const EMAIL_CHANGE_MAX_ATTEMPTS = 5;
export const PASSWORD_RESET_TTL_MS = 15 * 60 * 1000;

/** Une seule demande par compte : une nouvelle demande remplace la précédente. */
export interface EmailChangeRequest {
  /** Identifiant du compte. */
  _id: ObjectId;
  requestId: string;
  newEmail: string;
  /** État du compte au moment de la demande : un changement entre-temps l'annule. */
  credentialTag: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
}

export interface PasswordResetRequest {
  /** Empreinte du jeton : le jeton lui-même n'existe que dans l'e-mail. */
  _id: string;
  userId: ObjectId;
  credentialTag: string;
  expiresAt: Date;
}

export interface AccountRequestStore {
  ensureIndexes(): Promise<void>;
  saveEmailChange(request: EmailChangeRequest): Promise<void>;
  findEmailChange(userId: ObjectId, now: Date): Promise<EmailChangeRequest | null>;
  /** Compte un essai ; null si la demande est absente, expirée ou épuisée. */
  registerEmailChangeAttempt(userId: ObjectId, now: Date): Promise<EmailChangeRequest | null>;
  /** Supprime cette demande précise ; une seule requête obtient true. */
  takeEmailChange(userId: ObjectId, requestId: string, now: Date): Promise<boolean>;
  deleteEmailChange(userId: ObjectId): Promise<void>;
  savePasswordReset(request: PasswordResetRequest): Promise<void>;
  /** Lit et supprime le jeton en une opération : usage unique. */
  takePasswordReset(tokenHash: string, now: Date): Promise<PasswordResetRequest | null>;
  deletePasswordResets(userId: ObjectId): Promise<void>;
}

export class AccountRequestRepository implements AccountRequestStore {
  private readonly emailChanges: Collection<EmailChangeRequest>;
  private readonly passwordResets: Collection<PasswordResetRequest>;

  constructor(db: Db) {
    this.emailChanges = db.collection<EmailChangeRequest>('auth_email_changes');
    this.passwordResets = db.collection<PasswordResetRequest>('auth_password_resets');
  }

  async ensureIndexes(): Promise<void> {
    await this.emailChanges.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.passwordResets.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.passwordResets.createIndex({ userId: 1 });
  }

  async saveEmailChange(request: EmailChangeRequest): Promise<void> {
    const { _id, ...fields } = request;
    await this.emailChanges.replaceOne({ _id }, fields, { upsert: true });
  }

  findEmailChange(userId: ObjectId, now: Date): Promise<EmailChangeRequest | null> {
    return this.emailChanges.findOne(activeEmailChange(userId, now));
  }

  registerEmailChangeAttempt(userId: ObjectId, now: Date): Promise<EmailChangeRequest | null> {
    return this.emailChanges.findOneAndUpdate(activeEmailChange(userId, now), { $inc: { attempts: 1 } }, { returnDocument: 'after' });
  }

  async takeEmailChange(userId: ObjectId, requestId: string, now: Date): Promise<boolean> {
    const result = await this.emailChanges.deleteOne({ _id: userId, requestId, expiresAt: { $gt: now } });
    return result.deletedCount === 1;
  }

  async deleteEmailChange(userId: ObjectId): Promise<void> {
    await this.emailChanges.deleteOne({ _id: userId });
  }

  async savePasswordReset(request: PasswordResetRequest): Promise<void> {
    await this.passwordResets.insertOne(request);
  }

  takePasswordReset(tokenHash: string, now: Date): Promise<PasswordResetRequest | null> {
    return this.passwordResets.findOneAndDelete({ _id: tokenHash, expiresAt: { $gt: now } });
  }

  async deletePasswordResets(userId: ObjectId): Promise<void> {
    await this.passwordResets.deleteMany({ userId });
  }
}

function activeEmailChange(userId: ObjectId, now: Date) {
  return { _id: userId, expiresAt: { $gt: now }, attempts: { $lt: EMAIL_CHANGE_MAX_ATTEMPTS } };
}
