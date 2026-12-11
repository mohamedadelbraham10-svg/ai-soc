import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeftIcon, ShieldIcon } from './icons';

// Composants de mise en page partagés par toutes les pages de l'application.

type PageHeaderProps = {
  /** Rubrique affichée au-dessus du titre (ex. « Supervision »). */
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  /** Boutons ou badges alignés à droite du titre. */
  actions?: ReactNode;
  /** Lien de retour vers la page parente (pages de détail). */
  back?: { to: string; label: string };
};

export function PageHeader({ eyebrow, title, description, actions, back }: PageHeaderProps) {
  return (
    <header className="relative border-b border-slate-800/80 pb-6 after:absolute after:-bottom-px after:left-0 after:h-px after:w-40 after:bg-gradient-to-r after:from-cyan-400/70 after:to-transparent">
      {back && <BackLink to={back.to}>{back.label}</BackLink>}
      <div className={`flex flex-wrap items-start justify-between gap-4 ${back ? 'mt-4' : ''}`}>
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-cyan-400 shadow-[0_0_8px_2px_rgb(34_211_238/0.6)]" />
            {eyebrow}
          </p>
          <h1 className="mt-2 break-words text-2xl font-bold tracking-tight text-white sm:text-3xl">{title}</h1>
          {description && <div className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">{description}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
      </div>
    </header>
  );
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      className="group inline-flex items-center gap-1.5 rounded-md text-sm font-medium text-slate-400 transition hover:text-cyan-300"
      to={to}
    >
      <ArrowLeftIcon className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" />
      {children}
    </Link>
  );
}

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-cyan-300 via-cyan-400 to-indigo-500 text-slate-950 shadow-lg shadow-cyan-500/30 ring-1 ring-white/20">
        <ShieldIcon className="h-5 w-5" />
      </span>
      {!compact && (
        <span className="leading-tight">
          <span className="text-gradient block text-sm font-bold tracking-wide">AI-SOC</span>
          <span className="block text-xs text-slate-400">Supervision réseau</span>
        </span>
      )}
    </span>
  );
}

/** Écran d'attente plein écran (vérification de la session). */
export function FullPageStatus({ children }: { children: ReactNode }) {
  return (
    <div className="login-backdrop grid min-h-screen place-items-center bg-slate-950 px-4 text-slate-300">
      <div className="flex items-center gap-3 text-sm" role="status">
        <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-slate-700 border-t-cyan-400" />
        {children}
      </div>
    </div>
  );
}
