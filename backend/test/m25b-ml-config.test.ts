import { describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config/env.js';
import { DEFAULT_ML_API_BASE_URL, parseMlApiBaseUrl } from '../src/config/ml-api-url.js';
import { MlApiClient, MlApiUnavailableError } from '../src/modules/analysis/ml-api.client.js';
import { testModelIdentity } from './helpers/ml-model-identity.js';

const baseEnvironment = {
  SESSION_SECRET: 's'.repeat(32),
  SESSION_STORE_HMAC_KEY: 'k'.repeat(32),
};

const request = {
  contract: 'ai-soc-flow-v1' as const,
  features: { source_port: 1, destination_port: 2, bytes: 3, packets: 4, duration_ms: 5, protocol: 'tcp' },
};

const validResponse = {
  contract: 'ai-soc-flow-v1',
  model: 'isolation-forest-v1',
  ...testModelIdentity,
  prediction: { anomaly: false, score: 0.4, threshold: 0.55 },
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('Mission 25B — configuration AI_SOC_ML_API_URL', () => {
  it('utilise http://127.0.0.1:8000 par défaut', () => {
    expect(parseMlApiBaseUrl(undefined)).toBe('http://127.0.0.1:8000');
    expect(DEFAULT_ML_API_BASE_URL).toBe('http://127.0.0.1:8000');
    expect(readConfig(baseEnvironment).mlApiBaseUrl).toBe('http://127.0.0.1:8000');
  });

  it.each([
    ['http://127.0.0.1:8000', 'http://127.0.0.1:8000'],
    ['  http://127.0.0.1:9001/  ', 'http://127.0.0.1:9001'],
    ['http://localhost:8000', 'http://localhost:8000'],
    ['http://[::1]:8000', 'http://[::1]:8000'],
  ])('accepte l’origine locale %s', (raw, expected) => {
    expect(parseMlApiBaseUrl(raw)).toBe(expected);
    expect(readConfig({ ...baseEnvironment, AI_SOC_ML_API_URL: raw }).mlApiBaseUrl).toBe(expected);
  });

  it.each([
    ['', 'valeur vide'],
    ['   ', 'valeur vide'],
    ['pas une url', 'illisible'],
    ['https://127.0.0.1:8000', 'schéma'],
    ['ftp://127.0.0.1:8000', 'schéma'],
    ['http://0.0.0.0:8000', 'interface locale'],
    ['http://192.168.1.20:8000', 'interface locale'],
    ['http://ml.example.com:8000', 'interface locale'],
    ['http://127.0.0.1.nip.io:8000', 'interface locale'],
    ['http://user:secret@127.0.0.1:8000', 'identifiants'],
    ['http://127.0.0.1:8000/predict', 'origine'],
    ['http://127.0.0.1:8000/?x=1', 'origine'],
    ['http://127.0.0.1:8000/#frag', 'origine'],
    ['http://127.0.0.1:8000?', 'origine'],
    [`http://127.0.0.1:8000/${'a'.repeat(200)}`, 'trop longue'],
  ])('refuse %j (%s)', (raw, reason) => {
    expect(() => parseMlApiBaseUrl(raw)).toThrow(reason);
  });

  it('fait échouer readConfig sans afficher d’autre variable', () => {
    expect(() => readConfig({ ...baseEnvironment, AI_SOC_ML_API_URL: 'http://10.0.0.5:8000' }))
      .toThrow(/^Configuration invalide\. AI_SOC_ML_API_URL invalide/);
    try {
      readConfig({ ...baseEnvironment, AI_SOC_ML_API_URL: 'http://10.0.0.5:8000' });
    } catch (error) {
      expect(String(error)).not.toContain(baseEnvironment.SESSION_SECRET);
    }
  });
});

describe('Mission 25B — client ML configurable et traçable', () => {
  it('appelle /predict sur l’origine configurée', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(validResponse));
    const client = new MlApiClient(fetchMock as unknown as typeof fetch, 'http://localhost:9001');

    await expect(client.predict(request)).resolves.toMatchObject({ model_sha256: testModelIdentity.model_sha256 });
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:9001/predict', expect.objectContaining({ method: 'POST' }));
  });

  it('refuse une origine non locale même passée directement au constructeur', () => {
    expect(() => new MlApiClient(fetch, 'http://203.0.113.7:8000')).toThrow('interface locale');
  });

  it.each([
    ['sans empreinte', { ...validResponse, model_sha256: undefined }],
    ['empreinte mal formée', { ...validResponse, model_sha256: 'ABC' }],
    ['empreinte en majuscules', { ...validResponse, model_sha256: 'D'.repeat(64) }],
    ['version inattendue', { ...validResponse, model_version: 'v2' }],
    ['nom inattendu', { ...validResponse, model_name: 'autre-modele' }],
  ])('traite une réponse %s comme un service indisponible (aucune prédiction non traçable)', async (_label, body) => {
    const client = new MlApiClient(vi.fn(async () => jsonResponse(body)) as unknown as typeof fetch);
    await expect(client.predict(request)).rejects.toBeInstanceOf(MlApiUnavailableError);
  });
});
