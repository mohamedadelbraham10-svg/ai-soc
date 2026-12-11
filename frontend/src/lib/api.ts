export class ApiError extends Error {
  readonly status: number;
  /** Code d'erreur renvoyé par l'API (champ error.code), ou SERVER_UNREACHABLE côté client. */
  readonly code?: string;

  constructor(
    message: string,
    status: number,
    code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

type ApiErrorBody = {
  error?: { code?: string; message?: string };
};

/** Code attribué côté client quand le serveur AI-SOC ne répond pas (réseau, proxy). */
export const SERVER_UNREACHABLE = 'SERVER_UNREACHABLE';
export const SERVER_UNREACHABLE_MESSAGE = 'Le serveur AI-SOC est injoignable. Vérifiez que le backend est démarré, puis réessayez.';

/** Vrai si l'erreur signifie que le serveur n'a pas pu être joint (et non une erreur métier). */
export function isServerUnreachable(error: unknown): boolean {
  return error instanceof ApiError && error.code === SERVER_UNREACHABLE;
}

// Expiration de session : seules les réponses 401 « UNAUTHENTICATED » d'une requête authentifiée
// la signalent. La vérification initiale de session (/auth/me) et la connexion (/auth/login, dont
// l'échec renvoie INVALID_CREDENTIALS) sont exclues : leur 401 est un résultat normal.
const SESSION_PROBE_PATHS = new Set(['/auth/me', '/auth/login']);
let sessionExpiredHandler: (() => void) | null = null;

/** Enregistré par le fournisseur de session tant qu'un utilisateur est connecté. */
export function setSessionExpiredHandler(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers.set('X-CSRF-Guard', '1');
  }

  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      ...init,
      method,
      headers,
      credentials: 'same-origin',
      // Mission 24C (M24A-04) : les réponses de l'API ne sont jamais conservées dans le cache HTTP
      // du navigateur (l'API envoie aussi Cache-Control: no-store).
      cache: 'no-store',
    });
  } catch (error) {
    // Requête annulée volontairement (démontage d'un composant) : l'appelant l'ignore.
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    // Échec réseau : serveur arrêté, connexion refusée.
    throw new ApiError(SERVER_UNREACHABLE_MESSAGE, 0, SERVER_UNREACHABLE);
  }

  if (response.status === 204) return undefined as T;

  const body = (await response.json().catch(() => ({}))) as ApiErrorBody & T;
  if (!response.ok) {
    // Passerelle sans réponse de l'API (proxy de développement ou nginx devant un backend arrêté) :
    // aucune erreur JSON de l'API dans le corps. Une 503 émise par l'API elle-même garde son message.
    if ([502, 503, 504].includes(response.status) && !body.error?.message) {
      throw new ApiError(SERVER_UNREACHABLE_MESSAGE, response.status, SERVER_UNREACHABLE);
    }
    const code = body.error?.code;
    if (response.status === 401 && code === 'UNAUTHENTICATED' && !SESSION_PROBE_PATHS.has(path)) {
      sessionExpiredHandler?.();
    }
    const message = body.error?.message ?? 'La requête a échoué.';
    throw new ApiError(message, response.status, code);
  }
  return body;
}
