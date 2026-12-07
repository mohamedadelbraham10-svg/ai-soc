import { apiRequest } from '../../lib/api';

export type PredictionRecord = {
  id: string;
  eventId: string;
  importId: string;
  model: string;
  modelVersion: string;
  preprocessingVersion: string;
  /** SHA-256 de l'artefact du modèle ; null pour une prédiction antérieure à la Mission 25B. */
  modelSha256?: string | null;
  result: { anomaly: boolean; score: number; threshold: number };
  createdAt: string;
  triggeredBy: string;
};

export type PredictionFilters = {
  eventId?: string;
  importId?: string;
  anomaly?: 'true' | 'false';
  from?: string;
  to?: string;
};

export type PredictionPage = { items: PredictionRecord[]; nextCursor: string | null };

export async function fetchPredictions(filters: PredictionFilters = {}, before?: string): Promise<PredictionPage> {
  const params = new URLSearchParams({ limit: '20' });
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  if (before) params.set('before', before);
  return apiRequest<PredictionPage>(`/predictions?${params.toString()}`);
}

export async function fetchPrediction(predictionId: string): Promise<PredictionRecord> {
  const response = await apiRequest<{ prediction: PredictionRecord }>(`/predictions/${encodeURIComponent(predictionId)}`);
  return response.prediction;
}

export async function createPrediction(eventId: string): Promise<PredictionRecord> {
  const response = await apiRequest<{ prediction: PredictionRecord }>('/analysis', {
    method: 'POST',
    body: JSON.stringify({ eventId }),
  });
  return response.prediction;
}

export async function deletePrediction(predictionId: string): Promise<void> {
  await apiRequest<{ prediction: PredictionRecord; deleted: true }>(
    `/predictions/${encodeURIComponent(predictionId)}`,
    { method: 'DELETE' },
  );
}
