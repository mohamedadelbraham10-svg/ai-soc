// Mission AUTH-01 — code, configuration, message et règles du service OTP (sans MongoDB ni SMTP).
import { ObjectId } from 'mongodb';
import { beforeEach, describe, expect, it } from 'vitest';
import { readConfig } from '../src/config/env.js';
import type { UserDocument, UserStore } from '../src/db/users.js';
import { generateOtpCode, hashOtpCode, maskEmail, otpHashMatches } from '../src/modules/auth/otp.code.js';
import { buildOtpMail } from '../src/modules/auth/otp.mailer.js';
import { OtpService } from '../src/modules/auth/otp.service.js';
import { CapturingMailer, MemoryOtpStore, wrongCode } from './helpers/otp-fakes.js';
import { otpStoreContract } from './helpers/otp-store-contract.js';

const hmacKey = 'auth-01-otp-hmac-key-long-enough-for-tests';

describe('AUTH-01 — code à usage unique', () => {
  it('produit toujours 6 chiffres, zéros initiaux compris, sans répétition anormale', () => {
    const codes = Array.from({ length: 5_000 }, generateOtpCode);
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.some((code) => code.startsWith('0'))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(4_900);
  });

  it('l’empreinte dépend de la clé, du défi, du compte et du code, et ne contient pas le code', () => {
    const reference = hashOtpCode(hmacKey, 'defi', 'compte', '123456');
    expect(reference).toMatch(/^[a-f0-9]{64}$/);
    expect(otpHashMatches(reference, hashOtpCode(hmacKey, 'defi', 'compte', '123456'))).toBe(true);
    for (const other of [
      hashOtpCode(`${hmacKey}x`, 'defi', 'compte', '123456'),
      hashOtpCode(hmacKey, 'defi2', 'compte', '123456'),
      hashOtpCode(hmacKey, 'defi', 'compte2', '123456'),
      hashOtpCode(hmacKey, 'defi', 'compte', '123457'),
      '', 'zz',
    ]) expect(otpHashMatches(reference, other)).toBe(false);
  });

  it('masque l’adresse ; l’objet du message ne contient pas le code', () => {
    expect(maskEmail('analyste@example.test')).toBe('a•••@example.test');
    expect(maskEmail('invalide')).toBe('•••');
    const mail = buildOtpMail({ code: '048213', validityMinutes: 5 });
    expect(mail.subject).not.toContain('048213');
    expect(mail.text).toContain('048213');
    expect(mail.text).toContain('5 minutes');
  });
});

describe('AUTH-01 — configuration', () => {
  const base = { SESSION_SECRET: 's'.repeat(32), SESSION_STORE_HMAC_KEY: 'k'.repeat(32) };
  const otp = {
    AI_SOC_AUTH_OTP: 'required', AI_SOC_OTP_HMAC_KEY: 'o'.repeat(32), AI_SOC_SMTP_HOST: '127.0.0.1', AI_SOC_SMTP_PORT: '1025',
    AI_SOC_SMTP_SECURITY: 'none', AI_SOC_SMTP_FROM: 'noreply@ai-soc.test',
  };
  const production = {
    ...base, ...otp, NODE_ENV: 'production', MONGODB_DB: 'ai_soc_prod', AI_SOC_TRUST_PROXY: 'loopback', AI_SOC_ML_SHARED_SECRET: 'm'.repeat(32),
    AI_SOC_SMTP_HOST: 'smtp.example.test', AI_SOC_SMTP_PORT: '587', AI_SOC_SMTP_SECURITY: 'starttls',
  };

  it('désactivée par défaut hors production, active seulement avec « required »', () => {
    expect(readConfig(base).authOtp).toBeUndefined();
    expect(readConfig({ ...base, ...otp, AI_SOC_AUTH_OTP: 'disabled' }).authOtp).toBeUndefined();
    expect(readConfig({ ...base, ...otp }).authOtp).toEqual({
      hmacKey: 'o'.repeat(32), smtp: { host: '127.0.0.1', port: 1025, security: 'none', from: 'noreply@ai-soc.test' },
    });
  });

  it('obligatoire en production, avec chiffrement SMTP', () => {
    expect(readConfig(production).authOtp?.smtp?.security).toBe('starttls');
    for (const value of [undefined, 'disabled']) {
      expect(() => readConfig({ ...production, AI_SOC_AUTH_OTP: value })).toThrow('AI_SOC_AUTH_OTP=required');
    }
    expect(() => readConfig({ ...production, AI_SOC_SMTP_SECURITY: 'none' })).toThrow('interdit en production');
  });

  it('hors production, refuse tout serveur SMTP distant (aucun véritable e-mail)', () => {
    for (const host of ['smtp.gmail.com', '10.0.0.5', '127.0.0.1.example.com']) {
      expect(() => readConfig({ ...base, ...otp, AI_SOC_SMTP_HOST: host })).toThrow('doit être local');
    }
  });

  it('refuse une configuration incomplète ou une clé réutilisée, sans recopier de valeur', () => {
    expect(() => readConfig({ ...base, AI_SOC_AUTH_OTP: 'required' })).toThrow(/AI_SOC_OTP_HMAC_KEY.*AI_SOC_SMTP_HOST.*AI_SOC_SMTP_PORT.*AI_SOC_SMTP_SECURITY.*AI_SOC_SMTP_FROM/);
    expect(() => readConfig({ ...base, ...otp, AI_SOC_OTP_HMAC_KEY: base.SESSION_SECRET })).toThrow('différente');
    let message = '';
    try {
      readConfig({ ...base, ...otp, AI_SOC_OTP_HMAC_KEY: 'cle-trop-courte', AI_SOC_SMTP_PASSWORD: 'mot-de-passe-smtp' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('AI_SOC_OTP_HMAC_KEY');
    expect(message).toContain('AI_SOC_SMTP_USER');
    expect(message).not.toMatch(/cle-trop-courte|mot-de-passe-smtp/);
    expect(() => readConfig({ ...base, ...otp, AI_SOC_AUTH_OTP: 'oui' })).toThrow('AI_SOC_AUTH_OTP');
  });
});

describe('AUTH-01 — stockage en mémoire', () => {
  const store = new MemoryOtpStore();
  otpStoreContract(() => store);
});

describe('AUTH-01 — règles du service', () => {
  let store: MemoryOtpStore;
  let mailer: CapturingMailer;
  let user: UserDocument;
  let clock: number;
  let service: OtpService;
  const minute = 60_000;

  beforeEach(() => {
    store = new MemoryOtpStore();
    mailer = new CapturingMailer();
    clock = Date.parse('2026-12-14T10:00:00Z');
    user = {
      _id: new ObjectId(), emailNormalized: 'analyst@example.test', displayName: 'Analyste', passwordHash: 'hash-1', role: 'analyst',
      active: true, createdAt: new Date(), updatedAt: new Date(),
    };
    const users = { findById: async (id: string) => (id === user._id.toHexString() ? user : null) } as unknown as UserStore;
    service = new OtpService({ store, users, mailer, hmacKey, now: () => new Date(clock) });
  });

  async function started() {
    const result = await service.start(user);
    if (result.outcome !== 'started') throw new Error(result.outcome);
    return result;
  }

  it('stocke une empreinte, jamais le code', async () => {
    const { challengeId, status } = await started();
    const stored = JSON.stringify(store.challenges.get(challengeId));
    expect(stored).not.toContain(`"${mailer.lastCode}"`);
    expect(store.challenges.get(challengeId)!.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(status)).not.toContain(challengeId);
    expect(status).toMatchObject({ maskedEmail: 'a•••@example.test', codeExpiresInSeconds: 300, resendInSeconds: 60 });
  });

  it('valide un bon code une seule fois', async () => {
    const { challengeId } = await started();
    expect(await service.verify(challengeId, mailer.lastCode)).toMatchObject({ outcome: 'verified', source: 'email' });
    expect(await service.verify(challengeId, mailer.lastCode)).toEqual({ outcome: 'restart_required' });
  });

  it('bon code envoyé 10 fois en même temps : une seule réussite', async () => {
    const { challengeId } = await started();
    const results = await Promise.all(Array.from({ length: 10 }, () => service.verify(challengeId, mailer.lastCode)));
    expect(results.filter((result) => result.outcome === 'verified')).toHaveLength(1);
  });

  it('refuse un code expiré après 5 minutes ; un renvoi en donne un nouveau', async () => {
    const { challengeId } = await started();
    const first = mailer.lastCode;
    clock += 5 * minute;
    expect(await service.verify(challengeId, first)).toMatchObject({ outcome: 'invalid' });
    expect(await service.resend(challengeId)).toMatchObject({ outcome: 'resent', delivery: 'sent' });
    expect(await service.verify(challengeId, mailer.lastCode)).toMatchObject({ outcome: 'verified' });
  });

  it('un renvoi invalide l’ancien code et ne redonne pas d’essais', async () => {
    const { challengeId } = await started();
    const first = mailer.lastCode;
    expect(await service.verify(challengeId, wrongCode(first))).toMatchObject({ outcome: 'invalid', attemptsRemaining: 4 });
    expect(await service.resend(challengeId)).toMatchObject({ outcome: 'too_soon' });
    clock += minute;
    await service.resend(challengeId);
    if (first !== mailer.lastCode) {
      expect(await service.verify(challengeId, first)).toMatchObject({ outcome: 'invalid', attemptsRemaining: 3 });
    }
  });

  it('3 renvois au plus par connexion', async () => {
    const { challengeId } = await started();
    for (let index = 0; index < 3; index += 1) {
      clock += minute;
      expect((await service.resend(challengeId)).outcome).toBe('resent');
    }
    clock += minute;
    expect((await service.resend(challengeId)).outcome).toBe('resend_limit');
    expect((await service.status(challengeId))?.resendInSeconds).toBeNull();
    expect(mailer.messages).toHaveLength(4);
  });

  it('5 essais au plus : ensuite, même le bon code est refusé', async () => {
    const { challengeId } = await started();
    for (let index = 1; index <= 4; index += 1) {
      expect((await service.verify(challengeId, wrongCode(mailer.lastCode, index))).outcome).toBe('invalid');
    }
    expect((await service.verify(challengeId, wrongCode(mailer.lastCode, 5))).outcome).toBe('restart_required');
    expect((await service.verify(challengeId, mailer.lastCode)).outcome).toBe('restart_required');
  });

  it('plafond par compte : se reconnecter ne redonne pas un nombre illimité d’essais', async () => {
    for (let round = 0; round < 2; round += 1) {
      const { challengeId } = await started();
      for (let index = 1; index <= 5; index += 1) await service.verify(challengeId, wrongCode(mailer.lastCode, index));
    }
    expect((await service.start(user)).outcome).toBe('rate_limited');
    clock += 15 * minute + 1;
    const { challengeId } = await started();
    // Les réussites ne sont pas comptées comme des échecs.
    expect((await service.verify(challengeId, mailer.lastCode)).outcome).toBe('verified');
  });

  it('un compte désactivé ou un mot de passe changé entre-temps bloque la validation et le renvoi', async () => {
    const first = await started();
    user.active = false;
    expect(await service.status(first.challengeId)).toBeNull();
    expect((await service.verify(first.challengeId, mailer.lastCode)).outcome).toBe('restart_required');
    user.active = true;
    const second = await started();
    user.passwordHash = 'hash-2';
    clock += minute;
    expect((await service.resend(second.challengeId)).outcome).toBe('restart_required');
    expect((await service.verify(second.challengeId, mailer.lastCode)).outcome).toBe('restart_required');
  });

  it('panne SMTP : défi conservé, code d’erreur court seulement', async () => {
    mailer.failure = Object.assign(new Error('échec pour analyst@example.test'), { code: 'ECONNREFUSED' });
    const result = await started();
    expect(result).toMatchObject({ delivery: 'failed', deliveryError: 'ECONNREFUSED' });
    expect(await service.status(result.challengeId)).not.toBeNull();
    mailer.failure = new Error('détail sensible');
    clock += minute;
    expect(await service.resend(result.challengeId)).toMatchObject({ outcome: 'resent', delivery: 'failed', deliveryError: 'UNKNOWN' });
  });
});
