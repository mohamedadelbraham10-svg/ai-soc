import type { AlertPriority, AlertStatus } from '../features/alerts/alertsApi';
import type { EventRecord } from '../features/events/eventsApi';
import type { ImportRecord } from '../features/imports/importsApi';

// Libellés français partagés : une valeur technique n'est jamais affichée telle quelle.

export const alertStatusLabels: Record<AlertStatus, string> = {
  open: 'Ouverte',
  investigating: 'En investigation',
  resolved: 'Résolue',
};

export const alertPriorityLabels: Record<AlertPriority, string> = {
  low: 'Faible',
  medium: 'Modérée',
  high: 'Élevée',
  critical: 'Critique',
};

export type EventSeverity = NonNullable<NonNullable<EventRecord['event']>['severity']>;

export const severityLabels: Record<EventSeverity, string> = {
  info: 'Info',
  low: 'Faible',
  medium: 'Moyenne',
  high: 'Élevée',
  critical: 'Critique',
};

export const importStatusLabels: Record<ImportRecord['status'], string> = {
  processing: 'En cours',
  completed: 'Terminé',
  completed_with_errors: 'Terminé avec des erreurs',
  failed: 'Échoué',
};
