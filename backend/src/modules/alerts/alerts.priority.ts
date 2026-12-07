import type { AlertPriority } from './alerts.types.js';

/**
 * Priorité de triage d'une alerte (Mission 25B).
 *
 * Le score d'Isolation Forest (`-score_samples`) appartient à l'intervalle ]0, 1]. Une alerte
 * n'existe que si `score > threshold` : la plage utile est donc ]threshold, 1]. La priorité
 * indique où se situe le score dans cette plage, découpée en quatre parts égales.
 *
 * C'est une heuristique de triage, pas une mesure de gravité validée : aucun jeu de données
 * étiqueté ne permet de relier ces niveaux à l'impact réel d'un incident. Le score et le seuil
 * du modèle ne sont pas modifiés.
 */
export const ALERT_SCORE_MAX = 1;

/** Bornes inférieures, en part de la plage ]threshold, 1] (0 = seuil, 1 = score maximal). */
export const ALERT_PRIORITY_BANDS = {
  medium: 0.25,
  high: 0.5,
  critical: 0.75,
} as const;

export function getAlertPriority(score: number, threshold: number): AlertPriority {
  if (!Number.isFinite(score) || !Number.isFinite(threshold) || threshold >= ALERT_SCORE_MAX) return 'low';
  const position = (Math.min(score, ALERT_SCORE_MAX) - threshold) / (ALERT_SCORE_MAX - threshold);
  // Arrondi à 1e-12 : une borne exacte (ex. score au milieu de la plage) ne doit pas basculer
  // de niveau à cause d'une erreur d'arrondi binaire.
  const rounded = Math.round(position * 1_000_000_000_000) / 1_000_000_000_000;
  if (rounded >= ALERT_PRIORITY_BANDS.critical) return 'critical';
  if (rounded >= ALERT_PRIORITY_BANDS.high) return 'high';
  if (rounded >= ALERT_PRIORITY_BANDS.medium) return 'medium';
  return 'low';
}
