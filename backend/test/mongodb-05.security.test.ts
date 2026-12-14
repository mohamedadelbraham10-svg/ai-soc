// Mission MONGODB-05 — MongoDB local uniquement, et aucun secret dans les messages d'arrêt.
// Aucune base n'est contactée : les démarrages réels visent un port local fermé (127.0.0.1:9)
// ou sont refusés avant toute connexion ; backend/.env n'est jamais lu.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient, MongoParseError, MongoServerError } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readConfig } from '../src/config/env.js';
import { DEFAULT_MONGODB_URI, MongoUriConfigurationError, parseMongoUri } from '../src/config/mongodb-uri.js';
import { assertMigrationTarget } from '../src/db/migrations/m21b-idempotency.js';
import { describeFatalError, maskSecrets } from '../src/shared/fatal-error.js';

const user = 'compte-a-cacher';
const secret = 'secret-a-cacher';
const base = { SESSION_SECRET: 's'.repeat(40), SESSION_STORE_HMAC_KEY: 'k'.repeat(40) };

function messageOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('Une erreur était attendue.');
}

describe('MONGODB_URI — serveur local uniquement', () => {
  it.each([
    'mongodb://127.0.0.1:27017',
    'mongodb://127.0.0.1:27017/',
    'mongodb://localhost:27018',
    'mongodb://[::1]:27017',
    'mongodb://127.0.0.1',
    `mongodb://${user}:${secret}@127.0.0.1:27017/?authSource=admin`,
    'mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=3000',
  ])('acceptée, et le pilote vise bien ce seul hôte local : %s', (uri) => {
    expect(parseMongoUri(`  ${uri} `)).toBe(uri);
    const { hosts, srvHost, proxyHost } = new MongoClient(uri).options;
    expect(hosts).toHaveLength(1);
    expect(['127.0.0.1', 'localhost', '::1']).toContain(hosts[0]!.host);
    expect([srvHost, proxyHost]).toEqual([undefined, undefined]);
  });

  it.each([
    ['vide', '   '],
    ['SRV', `mongodb+srv://${user}:${secret}@127.0.0.1`],
    ['autre schéma', 'http://127.0.0.1:27017'],
    ['schéma en majuscules', 'MONGODB://127.0.0.1:27017'],
    ['sans schéma', '127.0.0.1:27017'],
    ['hôte distant', `mongodb://${user}:${secret}@db.example.test:27017`],
    ['adresse du réseau', 'mongodb://192.168.1.20:27017'],
    ['toutes les interfaces', 'mongodb://0.0.0.0:27017'],
    ['nom trompeur', 'mongodb://localhost.example.test:27017'],
    ['hôte local placé en identifiant', 'mongodb://127.0.0.1:27017@db.example.test'],
    ['hôte encodé', 'mongodb://127.0.0.1%2Cdb.example.test'],
    ['socket', 'mongodb://%2Ftmp%2Fmongodb-27017.sock'],
    ['plusieurs hôtes', 'mongodb://127.0.0.1:27017,db.example.test:27017'],
    ['plusieurs hôtes locaux', 'mongodb://127.0.0.1:27017,127.0.0.1:27018'],
    ['nom de base', `mongodb://${user}:${secret}@127.0.0.1:27017/ai_soc_dev`],
    ['fragment', 'mongodb://127.0.0.1:27017/#x'],
    ['proxy', 'mongodb://127.0.0.1:27017/?proxyHost=proxy.example.test'],
    ['proxy, autre casse', 'mongodb://127.0.0.1:27017/?PROXYHOST=proxy.example.test'],
    ['option après une option admise', 'mongodb://127.0.0.1:27017/?authSource=admin&replicaSet=rs0'],
    ['retour à la ligne', 'mongodb://127.0.0.1:27017\n.example.test'],
    ['port illisible', `mongodb://${user}:${secret}@127.0.0.1:port`],
    ['trop longue', `mongodb://127.0.0.1/?authSource=${'a'.repeat(500)}`],
  ])('refusée sans recopier la valeur : %s', (_label, uri) => {
    expect(() => parseMongoUri(uri)).toThrow(MongoUriConfigurationError);
    const message = messageOf(() => readConfig({ ...base, MONGODB_URI: uri }));
    expect(message).toContain('Configuration invalide. MONGODB_URI invalide');
    for (const hidden of [user, secret, 'example.test', '192.168.1.20']) expect(message).not.toContain(hidden);
  });

  it('valeur par défaut locale ; même politique en production', () => {
    expect(readConfig(base).mongoUri).toBe(DEFAULT_MONGODB_URI);
    expect(() => readConfig({ ...base, NODE_ENV: 'production', MONGODB_URI: 'mongodb://db.example.test' })).toThrow('interface locale');
  });

  it('scripts m21b : proxy refusé aussi, cible locale simple acceptée', () => {
    expect(() => assertMigrationTarget('mongodb://127.0.0.1:27017/?proxyHost=proxy.example.test', 'base_test')).toThrow('option non autorisée');
    expect(assertMigrationTarget('mongodb://127.0.0.1:27017', 'base_test').host).toBe('127.0.0.1:27017');
  });
});

describe('messages d’arrêt — aucun secret', () => {
  const leak = `mongodb://${user}:${secret}@127.0.0.1:27017`;

  it('messages rédigés par le projet : conservés, adresses et identifiants masqués', () => {
    expect(describeFatalError(new Error('Un administrateur actif existe déjà.'), 'Échec.')).toBe('Un administrateur actif existe déjà.');
    expect(describeFatalError(new Error(`Argument inconnu : --uri=${leak}`), 'Échec.')).toBe('Argument inconnu : --uri=[adresse masquée]');
    expect(maskSecrets(`vers ${user}:${secret}@127.0.0.1 refusé`)).toBe('vers [identifiants masqués] refusé');
    expect(maskSecrets('Seules les URI mongodb:// locales sont acceptées.')).toBe('Seules les URI mongodb:// locales sont acceptées.');
    expect(describeFatalError(new MongoUriConfigurationError('valeur vide.'), 'Échec.')).toContain('valeur vide');
  });

  it('erreurs du pilote, du système et valeurs inconnues : texte d’origine jamais recopié', () => {
    const duplicate = new MongoServerError({ message: `E11000 duplicate key { email: "${user}" }`, code: 11000 });
    const cases: [unknown, string][] = [
      [new MongoParseError(`invalide : ${leak}`), 'Adresse ou options MongoDB invalides.'],
      [duplicate, 'code 11000'],
      [new MongoServerError({ message: `auth ${user}`, code: 18 }), 'refusé l’accès'],
      [Object.assign(new Error(`open ${secret}`), { code: 'ENOENT' }), 'Échec. (ENOENT)'],
      [Object.assign(new Error('x'), { code: `${user} ${secret}` }), 'Échec. (erreur système)'],
      [new TypeError(`Invalid URL ${leak}`), 'Échec.'],
      [leak, 'Échec.'],
    ];
    for (const [error, expected] of cases) {
      const message = describeFatalError(error, 'Échec.');
      expect(message).toContain(expected);
      expect(message).not.toContain(user);
      expect(message).not.toContain(secret);
    }
  });
});

describe('processus réels', () => {
  const backendRoot = fileURLToPath(new URL('..', import.meta.url));
  let directory: string;
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'ai-soc-mongodb05-'));
    writeFileSync(join(directory, 'empty.env'), '');
  });
  afterAll(() => { rmSync(directory, { recursive: true, force: true }); });

  function run(script: string, environment: Record<string, string>, args: string[] = []) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', script, ...args], {
      cwd: backendRoot,
      env: {
        PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        DOTENV_CONFIG_PATH: join(directory, 'empty.env'), DOTENV_CONFIG_QUIET: 'true',
        ...base, MONGODB_DB: 'ai_soc_mongodb05_absente', PORT: '39998', ...environment,
      },
      encoding: 'utf8',
      timeout: 50_000,
    });
    expect(result.error).toBeUndefined();
    const output = `${result.stdout}${result.stderr}`;
    for (const hidden of [user, secret, base.SESSION_SECRET, base.SESSION_STORE_HMAC_KEY]) expect(output).not.toContain(hidden);
    return { status: result.status, output };
  }

  it.each(['src/server.ts', 'src/scripts/create-admin.ts'])('%s : hôte distant refusé avant toute connexion', (script) => {
    const { status, output } = run(script, { MONGODB_URI: `mongodb://${user}:${secret}@db.example.test:27017` });
    expect(status).toBe(1);
    expect(output).toContain('MONGODB_URI invalide');
    expect(output).not.toContain('example.test');
  }, 60_000);

  it('serveur local arrêté : message clair, sans adresse ni identifiants', () => {
    const { status, output } = run('src/server.ts', {
      MONGODB_URI: `mongodb://${user}:${secret}@127.0.0.1:9/?serverSelectionTimeoutMS=1000`,
    });
    expect(status).toBe(1);
    expect(output.trim()).toBe('MongoDB est injoignable. Vérifie que le serveur local est démarré et que l’adresse est correcte.');
  }, 60_000);

  it.each(['migrate', 'rollback'])('script %s m21b : un argument mal écrit ne révèle pas l’adresse', (name) => {
    const { status, output } = run(`src/scripts/${name}-m21b-idempotency.ts`, {}, [`--uri=mongodb://${user}:${secret}@127.0.0.1:9`]);
    expect(status).toBe(1);
    expect(output).toContain('Argument inconnu : --uri=[adresse masquée]');
  }, 60_000);
});
