// Mission AUTH-01 — état temporaire de la double authentification, dans MongoDB.
//
// Chaque décision de sécurité (essai, renvoi, consommation, plafond par compte) est UNE opération
// atomique sur UN document : aucune transaction n'est nécessaire (MongoDB autonome) et des
// requêtes simultanées ne peuvent pas dépasser une limite. Les index TTL ne servent qu'au
// nettoyage : les dates sont toujours vérifiées dans les filtres.
import { randomUUID } from 'node:crypto';
import type { Collection, Db, ObjectId } from 'mongodb';

export const OTP_CODE_TTL_MS = 5 * 60 * 1000;
export const OTP_CHALLENGE_TTL_MS = 15 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
/** Envois par défi : le premier, puis 3 renvois. */
export const OTP_MAX_SENDS = 4;
export const OTP_FAILURE_SHORT_WINDOW_MS = 15 * 60 * 1000;
export const OTP_FAILURE_SHORT_LIMIT = 10;
export const OTP_FAILURE_LONG_WINDOW_MS = 24 * 60 * 60 * 1000;
export const OTP_FAILURE_LONG_LIMIT = 20;
export const OTP_SEND_WINDOW_MS = 60 * 60 * 1000;
export const OTP_SEND_LIMIT = 10;

export type OtpCodeSource = 'email' | 'recovery';

export interface OtpChallenge {
  /** Identifiant opaque, conservé dans la session côté serveur. */
  _id: string;
  userId: ObjectId;
  /** Empreinte du mot de passe au moment de la connexion : un changement invalide le défi. */
  credentialTag: string;
  codeHash: string;
  codeSource: OtpCodeSource;
  codeExpiresAt: Date;
  expiresAt: Date;
  attempts: number;
  sendCount: number;
  lastSentAt: Date;
  createdAt: Date;
  consumedAt?: Date;
}

interface OtpLimits {
  _id: ObjectId;
  failures: { id: string; at: Date }[];
  sends: { id: string; at: Date }[];
  granted: boolean;
  expiresAt: Date;
}

/** Trace durable d'une récupération d'urgence. Jamais de code ni d'empreinte. */
export interface RecoveryEvent {
  at: Date;
  outcome: 'issued' | 'refused' | 'password_reset';
  reason?: string;
  userId?: ObjectId;
  osUser: string;
  host: string;
}

export interface OtpStore {
  ensureIndexes(): Promise<void>;
  createChallenge(challenge: OtpChallenge): Promise<void>;
  findActive(id: string, now: Date): Promise<OtpChallenge | null>;
  /** Compte un essai ; null si le défi est absent, expiré, consommé ou épuisé. */
  registerAttempt(id: string, now: Date): Promise<OtpChallenge | null>;
  /** Une seule requête peut consommer un code, et seulement s'il n'a pas été remplacé. */
  consume(id: string, codeHash: string, now: Date): Promise<boolean>;
  /** Remplace le code (renvoi) ; null si le délai, le nombre d'envois ou l'état l'interdit. */
  replaceCode(id: string, codeHash: string, now: Date): Promise<OtpChallenge | null>;
  deleteChallenge(id: string): Promise<void>;
  /** Réserve un échec possible ; null si le plafond du compte est atteint. */
  reserveFailure(userId: ObjectId, now: Date): Promise<string | null>;
  releaseFailure(userId: ObjectId, reservation: string): Promise<void>;
  isFailureLocked(userId: ObjectId, now: Date): Promise<boolean>;
  reserveSend(userId: ObjectId, now: Date): Promise<string | null>;
}

export class OtpRepository implements OtpStore {
  private readonly challenges: Collection<OtpChallenge>;
  private readonly limits: Collection<OtpLimits>;
  private readonly recoveryEvents: Collection<RecoveryEvent>;

  constructor(db: Db) {
    this.challenges = db.collection<OtpChallenge>('auth_challenges');
    this.limits = db.collection<OtpLimits>('auth_otp_limits');
    this.recoveryEvents = db.collection<RecoveryEvent>('auth_recovery_events');
  }

  async ensureIndexes(): Promise<void> {
    await this.challenges.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.challenges.createIndex({ userId: 1, createdAt: -1 });
    await this.limits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  }

  async createChallenge(challenge: OtpChallenge): Promise<void> {
    await this.challenges.insertOne(challenge);
  }

  findActive(id: string, now: Date): Promise<OtpChallenge | null> {
    return this.challenges.findOne({
      _id: id, consumedAt: { $exists: false }, expiresAt: { $gt: now }, attempts: { $lt: OTP_MAX_ATTEMPTS },
    });
  }

  registerAttempt(id: string, now: Date): Promise<OtpChallenge | null> {
    return this.challenges.findOneAndUpdate(
      { _id: id, consumedAt: { $exists: false }, expiresAt: { $gt: now }, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    );
  }

  async consume(id: string, codeHash: string, now: Date): Promise<boolean> {
    const result = await this.challenges.updateOne(
      { _id: id, codeHash, consumedAt: { $exists: false }, codeExpiresAt: { $gt: now }, expiresAt: { $gt: now } },
      { $set: { consumedAt: now } },
    );
    return result.modifiedCount === 1;
  }

  async replaceCode(id: string, codeHash: string, now: Date): Promise<OtpChallenge | null> {
    const current = await this.findActive(id, now);
    if (!current) return null;
    return this.challenges.findOneAndUpdate(
      {
        _id: id,
        consumedAt: { $exists: false },
        expiresAt: { $gt: now },
        attempts: { $lt: OTP_MAX_ATTEMPTS },
        sendCount: { $lt: OTP_MAX_SENDS },
        lastSentAt: { $lte: new Date(now.getTime() - OTP_RESEND_COOLDOWN_MS) },
      },
      {
        $set: { codeHash, codeSource: 'email', codeExpiresAt: codeExpiry(now, current.expiresAt), lastSentAt: now },
        $inc: { sendCount: 1 },
      },
      { returnDocument: 'after' },
    );
  }

  async deleteChallenge(id: string): Promise<void> {
    await this.challenges.deleteOne({ _id: id });
  }

  reserveFailure(userId: ObjectId, now: Date): Promise<string | null> {
    return this.reserve('failures', userId, now, [
      { windowMs: OTP_FAILURE_SHORT_WINDOW_MS, limit: OTP_FAILURE_SHORT_LIMIT },
      { windowMs: OTP_FAILURE_LONG_WINDOW_MS, limit: OTP_FAILURE_LONG_LIMIT },
    ]);
  }

  async releaseFailure(userId: ObjectId, reservation: string): Promise<void> {
    await this.limits.updateOne({ _id: userId }, { $pull: { failures: { id: reservation } } });
  }

  async isFailureLocked(userId: ObjectId, now: Date): Promise<boolean> {
    const document = await this.limits.findOne({ _id: userId });
    const failures = document?.failures ?? [];
    const since = (windowMs: number) => failures.filter((entry) => entry.at.getTime() > now.getTime() - windowMs).length;
    return since(OTP_FAILURE_SHORT_WINDOW_MS) >= OTP_FAILURE_SHORT_LIMIT
      || since(OTP_FAILURE_LONG_WINDOW_MS) >= OTP_FAILURE_LONG_LIMIT;
  }

  reserveSend(userId: ObjectId, now: Date): Promise<string | null> {
    return this.reserve('sends', userId, now, [{ windowMs: OTP_SEND_WINDOW_MS, limit: OTP_SEND_LIMIT }]);
  }

  // --- Récupération d'urgence (commande locale uniquement, jamais appelée par une route) --------

  countActiveForUser(userId: ObjectId, now: Date): Promise<number> {
    return this.challenges.countDocuments({ userId, consumedAt: { $exists: false }, expiresAt: { $gt: now } });
  }

  findLatestForUser(userId: ObjectId, credentialTag: string, now: Date): Promise<OtpChallenge | null> {
    return this.challenges.findOne(
      { userId, credentialTag, consumedAt: { $exists: false }, expiresAt: { $gt: now } },
      { sort: { createdAt: -1 } },
    );
  }

  /** Installe un code de récupération sur un défi en attente, avec un nouveau quota d'essais. */
  async installRecoveryCode(id: string, codeHash: string, now: Date): Promise<boolean> {
    const result = await this.challenges.updateOne(
      { _id: id, consumedAt: { $exists: false }, expiresAt: { $gt: now } },
      {
        $set: {
          codeHash,
          codeSource: 'recovery',
          codeExpiresAt: new Date(now.getTime() + OTP_CODE_TTL_MS),
          expiresAt: new Date(now.getTime() + OTP_CODE_TTL_MS),
          attempts: 0,
          lastSentAt: now,
        },
      },
    );
    return result.modifiedCount === 1;
  }

  async clearLimits(userId: ObjectId): Promise<void> {
    await this.limits.deleteOne({ _id: userId });
  }

  async recordRecoveryEvent(event: RecoveryEvent): Promise<void> {
    await this.recoveryEvents.insertOne(event);
  }

  /**
   * Fenêtres glissantes exactes : purge des entrées anciennes, contrôle des plafonds et ajout
   * éventuel dans une seule mise à jour atomique. `granted` est le résultat de CETTE opération.
   */
  private async reserve(
    field: 'failures' | 'sends',
    userId: ObjectId,
    now: Date,
    rules: { windowMs: number; limit: number }[],
  ): Promise<string | null> {
    const reservation = randomUUID();
    const other = field === 'failures' ? 'sends' : 'failures';
    const longest = Math.max(...rules.map((rule) => rule.windowMs));
    const within = (windowMs: number) => ({
      $filter: {
        input: { $ifNull: [`$${field}`, []] },
        as: 'entry',
        cond: { $gt: ['$$entry.at', new Date(now.getTime() - windowMs)] },
      },
    });
    const pipeline = [
      { $set: { [field]: within(longest), [other]: { $ifNull: [`$${other}`, []] } } },
      { $set: { granted: { $and: rules.map((rule) => ({ $lt: [{ $size: within(rule.windowMs) }, rule.limit] })) } } },
      {
        $set: {
          [field]: { $cond: ['$granted', { $concatArrays: [`$${field}`, [{ id: { $literal: reservation }, at: now }]] }, `$${field}`] },
          // La plus longue fenêtre couvre les deux compteurs du document.
          expiresAt: new Date(now.getTime() + OTP_FAILURE_LONG_WINDOW_MS),
        },
      },
    ];
    for (let attempt = 0; ; attempt += 1) {
      try {
        const document = await this.limits.findOneAndUpdate({ _id: userId }, pipeline, { upsert: true, returnDocument: 'after' });
        return document?.granted === true ? reservation : null;
      } catch (error) {
        // Deux premières réservations simultanées du même compte : l'upsert perdant recommence.
        if (attempt >= 5 || !isDuplicateKey(error)) throw error;
      }
    }
  }
}

/** Un code ne survit jamais à son défi. */
export function codeExpiry(now: Date, challengeExpiresAt: Date): Date {
  return new Date(Math.min(now.getTime() + OTP_CODE_TTL_MS, challengeExpiresAt.getTime()));
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
