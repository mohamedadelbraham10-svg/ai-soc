// Mission AUTH-07 — hors production, un vrai serveur d'envoi n'est accepté que sur demande explicite,
// chiffré et avec identifiants. Aucune connexion réseau : seule la configuration est lue.
import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config/env.js';

const base = { SESSION_SECRET: 's'.repeat(32), SESSION_STORE_HMAC_KEY: 'k'.repeat(32) };
const gmail = {
  AI_SOC_AUTH_OTP: 'required', AI_SOC_OTP_HMAC_KEY: 'o'.repeat(32), AI_SOC_SMTP_HOST: 'smtp.gmail.com', AI_SOC_SMTP_PORT: '465',
  AI_SOC_SMTP_SECURITY: 'tls', AI_SOC_SMTP_FROM: 'expediteur@gmail.test', AI_SOC_SMTP_USER: 'expediteur@gmail.test',
  AI_SOC_SMTP_PASSWORD: 'mot-de-passe-application', AI_SOC_SMTP_ALLOW_REMOTE: 'true',
};

function message(values: Record<string, string | undefined>): string {
  try {
    readConfig({ ...base, ...values });
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

describe('AUTH-07 — serveur d’envoi réel hors production', () => {
  it('accepté avec AI_SOC_SMTP_ALLOW_REMOTE=true, chiffrement et identifiants', () => {
    expect(readConfig({ ...base, ...gmail }).authOtp?.smtp).toEqual({
      host: 'smtp.gmail.com', port: 465, security: 'tls', from: 'expediteur@gmail.test',
      user: 'expediteur@gmail.test', password: 'mot-de-passe-application',
    });
    expect(readConfig({ ...base, ...gmail, AI_SOC_SMTP_PORT: '587', AI_SOC_SMTP_SECURITY: 'starttls' }).authOtp?.smtp?.security).toBe('starttls');
  });

  it.each([
    ['sans autorisation explicite', { AI_SOC_SMTP_ALLOW_REMOTE: undefined }, 'doit être local'],
    ['autorisation à « false »', { AI_SOC_SMTP_ALLOW_REMOTE: 'false' }, 'doit être local'],
    ['sans chiffrement', { AI_SOC_SMTP_SECURITY: 'none' }, 'exige AI_SOC_SMTP_SECURITY'],
    ['sans identifiants', { AI_SOC_SMTP_USER: undefined, AI_SOC_SMTP_PASSWORD: undefined }, 'exige AI_SOC_SMTP_SECURITY'],
  ])('refusé %s, sans recopier de secret', (_label, change, expected) => {
    const text = message({ ...gmail, ...change });
    expect(text).toContain(expected);
    expect(text).not.toContain('mot-de-passe-application');
    expect(text).not.toContain('expediteur@gmail.test');
  });

  it('valeur inconnue refusée', () => {
    expect(message({ ...gmail, AI_SOC_SMTP_ALLOW_REMOTE: 'oui' })).not.toBe('');
  });

  it('serveur local toujours accepté sans autorisation', () => {
    expect(readConfig({
      ...base, ...gmail, AI_SOC_SMTP_HOST: '127.0.0.1', AI_SOC_SMTP_PORT: '1025', AI_SOC_SMTP_SECURITY: 'none',
      AI_SOC_SMTP_USER: undefined, AI_SOC_SMTP_PASSWORD: undefined, AI_SOC_SMTP_ALLOW_REMOTE: undefined,
    }).authOtp?.smtp?.host).toBe('127.0.0.1');
  });
});
