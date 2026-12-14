// Mission 24 (clôture) : MONGODB_DB obligatoire en production (et en test) ; repli sur ai_soc_dev
// réservé au développement. Tests de configuration (readConfig) et de démarrage réel du serveur
// (src/server.ts), qui doit s'arrêter AVANT toute connexion MongoDB.
//
// Sécurité des tests de démarrage :
//   - DOTENV_CONFIG_PATH désigne un fichier vide temporaire : backend/.env n'est jamais lu ;
//   - MONGODB_URI vise un port local fermé (127.0.0.1:9) : aucune base réelle n'est joignable ;
//   - seuls des cas d'échec de configuration sont lancés ; aucun serveur ne reste actif.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVELOPMENT_DEFAULT_DATABASE, readConfig } from '../src/config/env.js';

const sessionSecret = 'session-secret-for-startup-test-' + 'x'.repeat(8);
const hmacKey = 'session-hmac-key-for-startup-test-' + 'y'.repeat(8);
const mlSecret = 'ml-shared-secret-for-startup-test-' + 'z'.repeat(8);
const base = { SESSION_SECRET: sessionSecret, SESSION_STORE_HMAC_KEY: hmacKey };
// Mission AUTH-01 : la double authentification est aussi obligatoire en production.
const production = {
  ...base, NODE_ENV: 'production', AI_SOC_TRUST_PROXY: 'loopback', AI_SOC_ML_SHARED_SECRET: mlSecret,
  AI_SOC_AUTH_OTP: 'required', AI_SOC_OTP_HMAC_KEY: 'o'.repeat(40), AI_SOC_SMTP_HOST: 'smtp.example.test',
  AI_SOC_SMTP_PORT: '587', AI_SOC_SMTP_SECURITY: 'starttls', AI_SOC_SMTP_FROM: 'noreply@example.test',
};

describe('MONGODB_DB — configuration', () => {
  it('développement : repli sur ai_soc_dev seulement si la variable est absente', () => {
    expect(DEVELOPMENT_DEFAULT_DATABASE).toBe('ai_soc_dev');
    expect(readConfig(base).mongoDb).toBe('ai_soc_dev');
    expect(readConfig({ ...base, NODE_ENV: 'development' }).mongoDb).toBe('ai_soc_dev');
    expect(readConfig({ ...base, MONGODB_DB: 'ma_base_locale' }).mongoDb).toBe('ma_base_locale');
  });

  it('production : refusée sans MONGODB_DB, sans recopier aucune valeur secrète', () => {
    let message = '';
    try {
      readConfig(production);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('Obligatoire en production');
    expect(message).toContain('MONGODB_DB');
    for (const secret of [sessionSecret, hmacKey, mlSecret]) expect(message).not.toContain(secret);
    expect(readConfig({ ...production, MONGODB_DB: 'ai_soc_prod' }).mongoDb).toBe('ai_soc_prod');
  });

  it('production : MONGODB_DB est listée avec les autres variables manquantes', () => {
    expect(() => readConfig({ ...base, NODE_ENV: 'production' }))
      .toThrow('Obligatoire en production : MONGODB_DB, AI_SOC_TRUST_PROXY=loopback, AI_SOC_ML_SHARED_SECRET');
  });

  it('test : aucun repli sur la base de développement', () => {
    expect(() => readConfig({ ...base, NODE_ENV: 'test' })).toThrow('MONGODB_DB');
    expect(readConfig({ ...base, NODE_ENV: 'test', MONGODB_DB: 'ai_soc_m21b_x_t_0' }).mongoDb).toBe('ai_soc_m21b_x_t_0');
  });

  it('valeur vide, blanche ou trop longue refusée', () => {
    expect(() => readConfig({ ...production, MONGODB_DB: '' })).toThrow('MONGODB_DB');
    expect(() => readConfig({ ...production, MONGODB_DB: '   ' })).toThrow('MONGODB_DB');
    expect(() => readConfig({ ...base, MONGODB_DB: 'b'.repeat(64) })).toThrow('MONGODB_DB');
  });
});

describe('MONGODB_DB — démarrage réel du serveur', () => {
  const backendRoot = fileURLToPath(new URL('..', import.meta.url));
  let emptyEnvDirectory: string;
  let emptyEnvFile: string;

  beforeAll(() => {
    emptyEnvDirectory = mkdtempSync(join(tmpdir(), 'ai-soc-startup-'));
    emptyEnvFile = join(emptyEnvDirectory, 'empty.env');
    writeFileSync(emptyEnvFile, '');
  });

  afterAll(() => {
    rmSync(emptyEnvDirectory, { recursive: true, force: true });
  });

  function startServer(environment: Record<string, string>) {
    const started = Date.now();
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: backendRoot,
      env: {
        PATH: process.env.PATH ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        DOTENV_CONFIG_PATH: emptyEnvFile,
        DOTENV_CONFIG_QUIET: 'true',
        MONGODB_URI: 'mongodb://127.0.0.1:9',
        PORT: '39999',
        ...environment,
      },
      encoding: 'utf8',
      timeout: 25_000,
    });
    return { ...result, durationMs: Date.now() - started, output: `${result.stdout}${result.stderr}` };
  }

  it.each([
    ['production', production],
    ['test', { ...base, NODE_ENV: 'test' }],
  ])('%s sans MONGODB_DB : le serveur refuse de démarrer, avant toute connexion', (_label, environment) => {
    const result = startServer(environment);
    expect(result.error).toBeUndefined(); // pas d'expiration du délai : le processus s'est arrêté seul
    expect(result.status).toBe(1);
    expect(result.output).toContain('MONGODB_DB');
    expect(result.output).not.toContain('API démarrée');
    for (const secret of [sessionSecret, hmacKey, mlSecret]) expect(result.output).not.toContain(secret);
  }, 30_000);
});
