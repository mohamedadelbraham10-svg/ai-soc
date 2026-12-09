// Mission 24C — Lot 1 (M24A-06) : interopérabilité de la signature HMAC avec le vrai FastAPI.
// Exécutée seulement avec AI_SOC_E2E=1 et AI_SOC_E2E_ML_SHARED_SECRET (même valeur que
// AI_SOC_ML_SHARED_SECRET côté FastAPI, qui doit déjà écouter sur 127.0.0.1:8000).
// Aucune base de données.
import { describe, expect, it } from 'vitest';
import { MlApiClient, MlApiUnavailableError } from '../src/modules/analysis/ml-api.client.js';

const sharedSecret = process.env.AI_SOC_E2E_ML_SHARED_SECRET;
const testSuite = process.env.AI_SOC_E2E === '1' && sharedSecret ? describe : describe.skip;
const input = {
  contract: 'ai-soc-flow-v1' as const,
  features: { source_port: 52_341, destination_port: 443, bytes: 1_400, packets: 12, duration_ms: 82.5, protocol: 'tcp' },
};

testSuite('Mission 24C — E2E : Express et FastAPI partagent le secret HMAC', () => {
  it('le vrai FastAPI accepte la requête signée et sa réponse signée est acceptée, empreinte comprise', async () => {
    const health = await (await fetch('http://127.0.0.1:8000/health')).json() as { model_sha256: string };
    const client = new MlApiClient(fetch, undefined, { sharedSecret: sharedSecret!, expectedModelSha256: health.model_sha256 });
    const result = await client.predict(input);
    expect(result.model_sha256).toBe(health.model_sha256);
    expect(result.prediction.score).toBeGreaterThan(0);
  });

  it('un client sans secret ou avec un autre secret est refusé', async () => {
    await expect(new MlApiClient(fetch).predict(input)).rejects.toBeInstanceOf(MlApiUnavailableError);
    await expect(new MlApiClient(fetch, undefined, { sharedSecret: 'autre-secret-' + 'z'.repeat(24) }).predict(input))
      .rejects.toBeInstanceOf(MlApiUnavailableError);
  });

  it('la documentation n’est pas exposée', async () => {
    // Désactivée (404) et, avec un secret, déjà refusée par l'authentification interne (401).
    for (const path of ['/docs', '/redoc', '/openapi.json']) {
      const response = await fetch(`http://127.0.0.1:8000${path}`);
      expect([401, 404]).toContain(response.status);
      expect((await response.text()).toLowerCase()).not.toContain('openapi');
    }
  });
});
