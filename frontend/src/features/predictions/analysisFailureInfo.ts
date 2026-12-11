import { ApiError } from '../../lib/api';

/** Échec d'une demande d'analyse, avec la cause utile à l'utilisateur. */
export type AnalysisFailureInfo = { message: string; mlUnavailable: boolean };

/** Code renvoyé par l'API quand le service ML ne répond pas (réponse 503 réelle du backend). */
const ML_SERVICE_UNAVAILABLE = 'ML_SERVICE_UNAVAILABLE';

export function analysisFailureFrom(error: unknown, fallback: string): AnalysisFailureInfo {
  if (error instanceof ApiError) {
    return { message: error.message, mlUnavailable: error.code === ML_SERVICE_UNAVAILABLE };
  }
  return { message: fallback, mlUnavailable: false };
}
