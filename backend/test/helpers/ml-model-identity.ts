/**
 * Identité de modèle renvoyée par le FastAPI simulé dans les tests (Mission 25B).
 * L'empreinte est une valeur factice de test : en production, elle est calculée par FastAPI
 * à partir de l'artefact réellement chargé.
 */
export const testModelIdentity = {
  model_name: 'isolation-forest',
  model_version: 'v1',
  model_sha256: 'd'.repeat(64),
} as const;
