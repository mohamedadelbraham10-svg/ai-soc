import type { ComponentType, ReactNode, SVGProps } from 'react';
import { CheckIcon, EmptyIcon, ErrorIcon, InfoIcon, RetryIcon, WarningIcon } from './icons';
import { buttonSecondarySmall } from './styles';

// États d'interface partagés par toutes les pages : message (succès, erreur, avertissement,
// information), chargement, absence de données et erreur avec nouvelle tentative.
// Accessibilité : le rôle ARIA (« alert » pour les erreurs, « status » sinon) est porté par le
// texte du message seul, jamais par les boutons voisins ; les icônes sont décoratives.

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
export type NoticeTone = 'success' | 'error' | 'warning' | 'info';

const noticeTones: Record<NoticeTone, { box: string; icon: string; Icon: Icon }> = {
  success: { box: 'border-emerald-500/30 bg-emerald-500/[0.07] text-emerald-200', icon: 'text-emerald-300', Icon: CheckIcon },
  error: { box: 'border-rose-500/35 bg-rose-500/[0.07] text-rose-200', icon: 'text-rose-300', Icon: ErrorIcon },
  warning: { box: 'border-amber-500/35 bg-amber-500/[0.07] text-amber-200', icon: 'text-amber-300', Icon: WarningIcon },
  info: { box: 'border-cyan-500/30 bg-cyan-500/[0.06] text-cyan-100', icon: 'text-cyan-300', Icon: InfoIcon },
};

type NoticeProps = {
  tone: NoticeTone;
  children: ReactNode;
  /** Marges et placement dans la grille (ex. « mt-4 », « md:col-span-2 »). */
  className?: string;
  /** Bouton ou lien affiché à droite du message (hors de la zone annoncée). */
  action?: ReactNode;
};

/** Message encadré avec icône. Erreur → role="alert" ; autres tons → role="status". */
export function Notice({ tone, children, className = '', action }: NoticeProps) {
  const { box, icon, Icon: ToneIcon } = noticeTones[tone];
  return (
    <div className={`flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border px-3.5 py-2.5 text-sm ${box} ${className}`}>
      <ToneIcon className={`mt-0.5 h-4 w-4 shrink-0 ${icon}`} />
      <div className="min-w-0 flex-1 leading-6" role={tone === 'error' ? 'alert' : 'status'}>{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** Erreur de chargement, avec bouton « Réessayer » lorsque la page sait recharger ses données. */
export function ErrorState({ children, onRetry, className = '' }: { children: ReactNode; onRetry?: () => void; className?: string }) {
  return (
    <Notice
      action={onRetry && (
        <button className={buttonSecondarySmall} onClick={onRetry} type="button">
          <RetryIcon className="h-3.5 w-3.5" />
          Réessayer
        </button>
      )}
      className={className}
      tone="error"
    >
      {children}
    </Notice>
  );
}

/** Chargement en cours (indicateur animé + texte annoncé). */
export function LoadingState({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p className={`flex items-center gap-2.5 text-sm text-slate-400 ${className}`} role="status">
      <span aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-slate-700 border-t-cyan-400" />
      {children}
    </p>
  );
}

type EmptyStateProps = {
  title: ReactNode;
  /** Explication : pourquoi la zone est vide et comment l'alimenter. */
  children?: ReactNode;
  icon?: Icon;
  /** Lien ou bouton menant à l'action utile (ex. importer des données). */
  action?: ReactNode;
  className?: string;
};

/** Zone sans données : icône, titre, explication, action facultative. */
export function EmptyState({ title, children, icon: StateIcon = EmptyIcon, action, className = '' }: EmptyStateProps) {
  return (
    <div className={`flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/70 bg-slate-950/30 px-6 py-8 text-center ${className}`}>
      <span className="grid h-11 w-11 place-items-center rounded-xl bg-slate-800/60 text-slate-300 ring-1 ring-inset ring-slate-700">
        <StateIcon className="h-5 w-5" />
      </span>
      <p className="mt-3 text-sm font-semibold text-slate-200">{title}</p>
      {children && <p className="mt-1 max-w-md text-sm leading-6 text-slate-400">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
