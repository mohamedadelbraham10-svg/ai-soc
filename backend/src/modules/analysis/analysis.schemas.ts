import { z } from 'zod';

export const analysisRequestSchema = z.object({
  eventId: z.string().regex(/^[a-f\d]{24}$/i),
}).strict();

const optionalNonNegativeInteger = z.number().int().nonnegative().nullable();
const optionalPort = z.number().int().min(0).max(65_535).nullable();

export const mlAnalysisRequestSchema = z.object({
  contract: z.literal('ai-soc-flow-v1'),
  features: z.object({
    source_port: optionalPort,
    destination_port: optionalPort,
    bytes: optionalNonNegativeInteger,
    packets: optionalNonNegativeInteger,
    duration_ms: z.number().finite().nonnegative().nullable(),
    protocol: z.string().nullable(),
  }).strict(),
}).strict();

export const mlPredictionResponseSchema = z.object({
  contract: z.literal('ai-soc-flow-v1'),
  model: z.literal('isolation-forest-v1'),
  // Mission 25B : identité de l'artefact réellement chargé par FastAPI.
  model_name: z.literal('isolation-forest'),
  model_version: z.literal('v1'),
  model_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  // Mission 24C (M24A-06) : valeurs vérifiées, pas seulement le format. Le score Isolation Forest
  // (2^(-E(h)/c(n))) est dans ]0, 1], le seuil dans ]0, 1[, et le service décide
  // « anomalie » exactement quand score > seuil (predictor.py) : toute incohérence est refusée.
  prediction: z.object({
    anomaly: z.boolean(),
    score: z.number().finite().min(0).max(1),
    threshold: z.number().finite().gt(0).lt(1),
  }).strict().refine(
    (prediction) => prediction.anomaly === (prediction.score > prediction.threshold),
    { message: 'Décision incohérente avec le score et le seuil.' },
  ),
}).strict();

export type AnalysisRequest = z.infer<typeof mlAnalysisRequestSchema>;
export type MlPredictionResponse = z.infer<typeof mlPredictionResponseSchema>;
