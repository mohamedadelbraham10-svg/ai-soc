import {
  mlPredictionResponseSchema,
  type AnalysisRequest,
  type MlPredictionResponse,
} from './analysis.schemas.js';

import { DEFAULT_ML_API_BASE_URL, parseMlApiBaseUrl } from '../../config/ml-api-url.js';

export const ML_PREDICT_URL = `${DEFAULT_ML_API_BASE_URL}/predict`;
const requestTimeoutMs = 5_000;

export interface AnalysisPredictionClient {
  predict(input: AnalysisRequest): Promise<MlPredictionResponse>;
}

export class MlApiUnavailableError extends Error {
  constructor() {
    super('Le service de prédiction ML est indisponible ou a renvoyé une réponse invalide.');
    this.name = 'MlApiUnavailableError';
  }
}

export class MlApiClient implements AnalysisPredictionClient {
  private readonly predictUrl: string;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    baseUrl: string = DEFAULT_ML_API_BASE_URL,
  ) {
    // Revalidation défensive : un appelant ne peut pas contourner la règle « bouclage local ».
    this.predictUrl = `${parseMlApiBaseUrl(baseUrl)}/predict`;
  }

  async predict(input: AnalysisRequest): Promise<MlPredictionResponse> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.predictUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch {
      throw new MlApiUnavailableError();
    }

    if (!response.ok) {
      throw new MlApiUnavailableError();
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new MlApiUnavailableError();
    }

    const parsed = mlPredictionResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new MlApiUnavailableError();
    }
    return parsed.data;
  }
}
