import type { AlertPriority } from './alerts.types.js';

export function getAlertPriority(score: number, threshold: number): AlertPriority {
  const margin = Math.round((score - threshold) * 1_000_000_000_000) / 1_000_000_000_000;
  if (margin >= 0.5) return 'critical';
  if (margin >= 0.25) return 'high';
  if (margin >= 0.1) return 'medium';
  return 'low';
}
