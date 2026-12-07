/**
 * Adresse du service FastAPI (Mission 25B), lue dans la variable AI_SOC_ML_API_URL.
 *
 * Le service ML n'a pas d'authentification : il ne doit être joignable que sur la machine
 * locale. La configuration n'accepte donc qu'une origine HTTP de bouclage (127.0.0.1, localhost
 * ou [::1]), avec un port facultatif, sans chemin, paramètres, fragment ni identifiants.
 * Toute autre valeur fait échouer le démarrage au lieu d'envoyer des flux vers un hôte réseau.
 */
export const DEFAULT_ML_API_BASE_URL = 'http://127.0.0.1:8000';

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

export class MlApiUrlConfigurationError extends Error {
  constructor(reason: string) {
    super(`AI_SOC_ML_API_URL invalide : ${reason}`);
    this.name = 'MlApiUrlConfigurationError';
  }
}

/** Valide la valeur et renvoie l'origine normalisée (ex. « http://127.0.0.1:8000 »). */
export function parseMlApiBaseUrl(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_ML_API_BASE_URL;
  const value = raw.trim();
  if (value === '') throw new MlApiUrlConfigurationError('valeur vide.');
  if (value.length > 200) throw new MlApiUrlConfigurationError('valeur trop longue.');

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MlApiUrlConfigurationError('URL illisible.');
  }

  if (url.protocol !== 'http:') throw new MlApiUrlConfigurationError('seul le schéma http:// local est accepté.');
  if (url.username || url.password) throw new MlApiUrlConfigurationError('les identifiants dans l’URL sont interdits.');
  if (!loopbackHosts.has(url.hostname)) {
    throw new MlApiUrlConfigurationError('le service ML doit rester sur l’interface locale (127.0.0.1, localhost ou [::1]).');
  }
  if (url.pathname !== '/' || url.search || url.hash || value.includes('?') || value.includes('#')) {
    throw new MlApiUrlConfigurationError('indiquer seulement l’origine, sans chemin, paramètre ni fragment.');
  }
  return url.origin;
}
