import type { ReactNode } from 'react';
import type { AlertPriority, AlertStatus } from '../features/alerts/alertsApi';
import type { ImportRecord } from '../features/imports/importsApi';
import {
  alertPriorityLabels,
  alertStatusLabels,
  importStatusLabels,
  severityLabels,
  type EventSeverity,
} from '../lib/labels';

// Badges d'état. La couleur n'est jamais la seule information : le libellé est toujours écrit,
// et la pastille est décorative (masquée aux lecteurs d'écran).

export type BadgeTone = 'neutral' | 'info' | 'progress' | 'success' | 'warning' | 'orange' | 'danger';

const toneClasses: Record<BadgeTone, string> = {
  neutral: 'bg-slate-500/10 text-slate-300 ring-slate-500/30',
  info: 'bg-cyan-400/10 text-cyan-200 ring-cyan-400/30',
  progress: 'bg-violet-400/10 text-violet-200 ring-violet-400/30',
  success: 'bg-emerald-400/10 text-emerald-200 ring-emerald-400/30',
  warning: 'bg-amber-400/10 text-amber-200 ring-amber-400/30',
  orange: 'bg-orange-400/10 text-orange-200 ring-orange-400/30',
  danger: 'bg-rose-500/10 text-rose-200 ring-rose-500/40',
};

const dotClasses: Record<BadgeTone, string> = {
  neutral: 'bg-slate-400',
  info: 'bg-cyan-300',
  progress: 'bg-violet-300',
  success: 'bg-emerald-300',
  warning: 'bg-amber-300',
  orange: 'bg-orange-300',
  danger: 'bg-rose-400',
};

type BadgeProps = { tone?: BadgeTone; size?: 'sm' | 'md'; children: ReactNode };

export function Badge({ tone = 'neutral', size = 'sm', children }: BadgeProps) {
  const sizeClass = size === 'md' ? 'gap-2 px-3 py-1 text-sm' : 'gap-1.5 px-2 py-0.5 text-xs';
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full font-medium ring-1 ring-inset ${sizeClass} ${toneClasses[tone]}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClasses[tone]}`} />
      {children}
    </span>
  );
}

const alertStatusTones: Record<AlertStatus, BadgeTone> = { open: 'warning', investigating: 'progress', resolved: 'success' };
const alertPriorityTones: Record<AlertPriority, BadgeTone> = { low: 'info', medium: 'warning', high: 'orange', critical: 'danger' };
const severityTones: Record<EventSeverity, BadgeTone> = { info: 'neutral', low: 'info', medium: 'warning', high: 'orange', critical: 'danger' };
const importStatusTones: Record<ImportRecord['status'], BadgeTone> = {
  processing: 'info',
  completed: 'success',
  completed_with_errors: 'warning',
  failed: 'danger',
};

export function AlertStatusBadge({ status, size }: { status: AlertStatus; size?: BadgeProps['size'] }) {
  return <Badge size={size} tone={alertStatusTones[status]}>{alertStatusLabels[status]}</Badge>;
}

/** `withPrefix` : « Priorité Élevée » (en-tête d'un dossier d'alerte). */
export function AlertPriorityBadge({ priority, size, withPrefix = false }: { priority: AlertPriority; size?: BadgeProps['size']; withPrefix?: boolean }) {
  return (
    <Badge size={size} tone={alertPriorityTones[priority]}>
      {withPrefix ? `Priorité ${alertPriorityLabels[priority]}` : alertPriorityLabels[priority]}
    </Badge>
  );
}

export function SeverityBadge({ severity }: { severity: EventSeverity }) {
  return <Badge tone={severityTones[severity]}>{severityLabels[severity]}</Badge>;
}

/** Résultat du modèle : un signal d'anomalie n'est pas une confirmation d'attaque (couleur ambre, pas rouge). */
export function PredictionResultBadge({ anomaly }: { anomaly: boolean }) {
  return <Badge tone={anomaly ? 'warning' : 'success'}>{anomaly ? 'Signal d’anomalie' : 'Normal'}</Badge>;
}

export function ImportStatusBadge({ status }: { status: ImportRecord['status'] }) {
  return <Badge tone={importStatusTones[status]}>{importStatusLabels[status]}</Badge>;
}

export function AccountStatusBadge({ active, pending = false }: { active: boolean; pending?: boolean }) {
  if (pending) return <Badge tone="warning">En attente</Badge>;
  return <Badge tone={active ? 'success' : 'neutral'}>{active ? 'Actif' : 'Désactivé'}</Badge>;
}
