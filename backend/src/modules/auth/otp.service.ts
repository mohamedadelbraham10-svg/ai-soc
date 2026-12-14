// Mission AUTH-01 — double authentification par e-mail : règles de création, de renvoi et de
// validation d'un code. Aucune session n'est ouverte ici : le routeur le fait seulement après
// une validation réussie.
import type { UserDocument, UserStore } from '../../db/users.js';
import { credentialTagFor } from '../../middleware/auth.js';
import { generateChallengeId, generateOtpCode, hashOtpCode, maskEmail, otpHashMatches } from './otp.code.js';
import type { OtpMailer } from './otp.mailer.js';
import {
  codeExpiry, OTP_CHALLENGE_TTL_MS, OTP_CODE_TTL_MS, OTP_MAX_ATTEMPTS, OTP_MAX_SENDS, OTP_RESEND_COOLDOWN_MS,
  type OtpChallenge, type OtpStore,
} from './otp.repository.js';

/**
 * Ce que le navigateur peut savoir du défi. Ni identifiant, ni empreinte, ni adresse complète.
 * Des durées plutôt que des dates : l'horloge du poste client peut être décalée.
 */
export type OtpStatus = {
  otpRequired: true;
  maskedEmail: string;
  codeExpiresInSeconds: number;
  /** null : plus aucun renvoi possible pour cette connexion. */
  resendInSeconds: number | null;
};

type Delivery = { delivery: 'sent' | 'failed'; deliveryError?: string };

export type StartResult = ({ outcome: 'started'; challengeId: string; status: OtpStatus } & Delivery) | { outcome: 'rate_limited' };
export type ResendResult =
  | ({ outcome: 'resent'; status: OtpStatus; userId: string } & Delivery)
  | { outcome: 'too_soon' | 'resend_limit' | 'rate_limited' | 'restart_required'; userId?: string };
export type VerifyResult =
  | { outcome: 'verified'; user: UserDocument; source: OtpChallenge['codeSource'] }
  | { outcome: 'invalid'; userId: string; attemptsRemaining: number }
  | { outcome: 'rate_limited' | 'restart_required'; userId?: string };

export type OtpServiceOptions = {
  store: OtpStore;
  users: UserStore;
  mailer: OtpMailer;
  hmacKey: string;
  now?: () => Date;
};

export class OtpService {
  private readonly now: () => Date;

  constructor(private readonly options: OtpServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Après un mot de passe correct : crée le défi et envoie le premier code. */
  async start(user: UserDocument): Promise<StartResult> {
    const { store, hmacKey } = this.options;
    const now = this.now();
    if (await store.isFailureLocked(user._id, now)) return { outcome: 'rate_limited' };
    if (!(await store.reserveSend(user._id, now))) return { outcome: 'rate_limited' };

    const id = generateChallengeId();
    const code = generateOtpCode();
    const expiresAt = new Date(now.getTime() + OTP_CHALLENGE_TTL_MS);
    const challenge: OtpChallenge = {
      _id: id,
      userId: user._id,
      credentialTag: credentialTagFor(user.passwordHash),
      codeHash: hashOtpCode(hmacKey, id, user._id.toHexString(), code),
      codeSource: 'email',
      codeExpiresAt: codeExpiry(now, expiresAt),
      expiresAt,
      attempts: 0,
      sendCount: 1,
      lastSentAt: now,
      createdAt: now,
    };
    await store.createChallenge(challenge);
    return { outcome: 'started', challengeId: id, status: toStatus(challenge, user, now), ...(await this.deliver(user, code)) };
  }

  /** null : aucun défi en attente (absent, expiré, consommé, compte ou mot de passe modifié). */
  async status(challengeId: string): Promise<OtpStatus | null> {
    const now = this.now();
    const challenge = await this.options.store.findActive(challengeId, now);
    if (!challenge) return null;
    const user = await this.eligibleUser(challenge);
    return user ? toStatus(challenge, user, now) : null;
  }

  /** Nouveau code ; l'ancien est remplacé, donc invalide. Le nombre d'essais n'est pas remis à zéro. */
  async resend(challengeId: string): Promise<ResendResult> {
    const { store, hmacKey } = this.options;
    const now = this.now();
    const challenge = await store.findActive(challengeId, now);
    if (!challenge) return { outcome: 'restart_required' };
    const userId = challenge.userId.toHexString();
    const user = await this.eligibleUser(challenge);
    if (!user) {
      await store.deleteChallenge(challengeId);
      return { outcome: 'restart_required', userId };
    }
    const refusal = resendRefusal(challenge, now);
    if (refusal) return { outcome: refusal, userId };
    if (await store.isFailureLocked(user._id, now)) return { outcome: 'rate_limited', userId };
    if (!(await store.reserveSend(user._id, now))) return { outcome: 'rate_limited', userId };

    const code = generateOtpCode();
    const updated = await store.replaceCode(challengeId, hashOtpCode(hmacKey, challengeId, userId, code), now);
    // Une autre demande de renvoi simultanée a gagné : un seul message part.
    if (!updated) return { outcome: 'too_soon', userId };
    return { outcome: 'resent', userId, status: toStatus(updated, user, now), ...(await this.deliver(user, code)) };
  }

  /**
   * L'essai est compté AVANT la comparaison, au niveau du défi puis du compte : des requêtes
   * simultanées ne peuvent pas obtenir plus d'essais que prévu.
   */
  async verify(challengeId: string, code: string): Promise<VerifyResult> {
    const { store, hmacKey } = this.options;
    const now = this.now();
    const challenge = await store.registerAttempt(challengeId, now);
    if (!challenge) return { outcome: 'restart_required' };
    const userId = challenge.userId.toHexString();

    const reservation = await store.reserveFailure(challenge.userId, now);
    if (!reservation) {
      await store.deleteChallenge(challengeId);
      return { outcome: 'rate_limited', userId };
    }

    const matches = otpHashMatches(challenge.codeHash, hashOtpCode(hmacKey, challengeId, userId, code));
    if (matches && await store.consume(challengeId, challenge.codeHash, now)) {
      await store.releaseFailure(challenge.userId, reservation);
      await store.deleteChallenge(challengeId);
      const user = await this.eligibleUser(challenge);
      return user
        ? { outcome: 'verified', user, source: challenge.codeSource }
        : { outcome: 'restart_required', userId };
    }

    const attemptsRemaining = OTP_MAX_ATTEMPTS - challenge.attempts;
    if (attemptsRemaining <= 0) {
      await store.deleteChallenge(challengeId);
      return { outcome: 'restart_required', userId };
    }
    return { outcome: 'invalid', userId, attemptsRemaining };
  }

  async cancel(challengeId: string): Promise<void> {
    await this.options.store.deleteChallenge(challengeId);
  }

  /** Compte toujours actif, avec le mot de passe qui a ouvert ce défi. */
  private async eligibleUser(challenge: OtpChallenge): Promise<UserDocument | null> {
    const user = await this.options.users.findById(challenge.userId.toHexString());
    return user && user.active && credentialTagFor(user.passwordHash) === challenge.credentialTag ? user : null;
  }

  /**
   * Un envoi en échec ne supprime pas le défi : l'utilisateur peut redemander un code, et la
   * commande de récupération locale reste utilisable. Seul le code d'erreur technique remonte.
   */
  private async deliver(user: UserDocument, code: string): Promise<Delivery> {
    try {
      await this.options.mailer.sendCode({ to: user.emailNormalized, code, validityMinutes: OTP_CODE_TTL_MS / 60_000 });
      return { delivery: 'sent' };
    } catch (error) {
      return { delivery: 'failed', deliveryError: mailErrorCode(error) };
    }
  }
}

function resendRefusal(challenge: OtpChallenge, now: Date): 'too_soon' | 'resend_limit' | null {
  if (challenge.sendCount >= OTP_MAX_SENDS) return 'resend_limit';
  if (challenge.lastSentAt.getTime() > now.getTime() - OTP_RESEND_COOLDOWN_MS) return 'too_soon';
  return null;
}

function toStatus(challenge: OtpChallenge, user: UserDocument, now: Date): OtpStatus {
  const secondsUntil = (time: number) => Math.max(0, Math.ceil((time - now.getTime()) / 1000));
  return {
    otpRequired: true,
    maskedEmail: maskEmail(user.emailNormalized),
    codeExpiresInSeconds: secondsUntil(challenge.codeExpiresAt.getTime()),
    resendInSeconds: challenge.sendCount >= OTP_MAX_SENDS ? null : secondsUntil(challenge.lastSentAt.getTime() + OTP_RESEND_COOLDOWN_MS),
  };
}

/** Code court (ECONNREFUSED, EAUTH…), jamais le message : il peut citer l'adresse ou le serveur. */
function mailErrorCode(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[A-Z_0-9]{2,40}$/.test(code) ? code : 'UNKNOWN';
}
