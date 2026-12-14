import { useEffect, useRef, useState, type ComponentType, type ReactNode, type SVGProps } from 'react';
import { formatScore } from '../lib/format';
import { ArrowRightIcon, CheckIcon, CopyIcon, ErrorIcon } from './icons';
import { sectionTitleClass } from './styles';

// Composants des fiches de détail (événement, prédiction, alerte). Ils n'affichent que des valeurs
// enregistrées : une donnée absente est signalée comme telle, jamais remplacée.

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** Section d'une fiche : pictogramme, titre (h2), action facultative. */
export function DetailSection({ id, title, icon: SectionIcon, action, children, className = '' }: {
  id: string;
  title: string;
  icon: Icon;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} className={`surface p-5 sm:p-6 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-cyan-400/10 text-cyan-300 ring-1 ring-inset ring-cyan-400/20">
            <SectionIcon className="h-[18px] w-[18px]" />
          </span>
          <h2 className={sectionTitleClass} id={id}>{title}</h2>
        </div>
        {action}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** Liste de propriétés : une ligne par champ, libellé à gauche et valeur à droite (empilés sur mobile). */
export function FieldList({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-slate-800/80 text-sm">{children}</dl>;
}

/** `copy` : valeur copiable ; `stacked` : valeur sous le libellé (colonne étroite). */
export function Field({ label, children, copy, stacked = false }: { label: string; children: ReactNode; copy?: string; stacked?: boolean }) {
  return (
    <div className={`grid gap-1 py-3 first:pt-0 last:pb-0 ${stacked ? '' : 'sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4'}`}>
      <dt className="text-slate-400">{label}</dt>
      <dd className="flex min-w-0 items-start justify-between gap-2 text-slate-100">
        <span className="min-w-0 break-words">{children}</span>
        {copy && <CopyButton label={label} value={copy} />}
      </dd>
    </div>
  );
}

/** Copie d'un identifiant ; l'échec (presse-papiers refusé par le navigateur) est indiqué. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    let next: 'copied' | 'failed' = 'copied';
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      next = 'failed';
    }
    setState(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  }

  const text = state === 'copied' ? 'Copié' : state === 'failed' ? 'Copie impossible' : `Copier : ${label}`;
  const StateIcon = state === 'copied' ? CheckIcon : state === 'failed' ? ErrorIcon : CopyIcon;
  const color = state === 'copied' ? 'text-emerald-300' : state === 'failed' ? 'text-rose-300' : 'text-slate-400 hover:bg-slate-800 hover:text-cyan-200';
  return (
    <button
      aria-label={text}
      className={`-my-1 grid h-7 w-7 shrink-0 place-items-center rounded-md outline-none transition focus-visible:ring-2 focus-visible:ring-cyan-400 ${color}`}
      onClick={() => void copy()}
      title={text}
      type="button"
    >
      <StateIcon className="h-4 w-4" />
    </button>
  );
}

/** Mesure chiffrée d'un flux ; `hint` donne la même valeur dans une unité plus lisible. */
export function Metric({ label, value, hint, icon: MetricIcon }: { label: string; value: string | null; hint?: string | null; icon: Icon }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4">
      <dt className="flex items-center gap-2 text-xs text-slate-400"><MetricIcon className="h-4 w-4 text-cyan-300/80" />{label}</dt>
      <dd className="mt-2">
        {value === null
          ? <span className="text-sm text-slate-400">Non enregistré</span>
          : <span className="text-xl font-semibold tabular-nums text-white">{value}</span>}
        {value !== null && hint && <span className="mt-0.5 block text-xs text-slate-400">{hint}</span>}
      </dd>
    </div>
  );
}

type Endpoint = { ip: string; port?: number };

function EndpointCard({ label, endpoint }: { label: string; endpoint?: Endpoint }) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-800 bg-slate-950/50 px-4 py-3.5">
      <p className="text-xs text-slate-400">{label}</p>
      <p className={`mt-1 break-all ${endpoint ? 'font-mono text-base font-semibold text-white' : 'text-sm text-slate-400'}`}>
        {endpoint ? `${endpoint.ip}${endpoint.port === undefined ? '' : `:${endpoint.port}`}` : 'Non enregistrée'}
      </p>
    </div>
  );
}

/** Trajet du flux : source → protocole → destination. */
export function FlowPath({ source, destination, protocol }: { source?: Endpoint; destination?: Endpoint; protocol?: string }) {
  return (
    <div className="grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <EndpointCard endpoint={source} label="Source" />
      <div className="flex items-center justify-center gap-2 text-cyan-300">
        <span className="rounded-full border border-cyan-400/30 bg-cyan-400/10 px-3 py-1 text-xs font-semibold tracking-wide">{protocol?.toUpperCase() ?? 'Protocole non enregistré'}</span>
        <ArrowRightIcon className="h-5 w-5 rotate-90 md:rotate-0" />
      </div>
      <EndpointCard endpoint={destination} label="Destination" />
    </div>
  );
}

/**
 * Position du score par rapport au seuil, sur l'échelle 0–1 du modèle (Isolation Forest).
 * Le score n'est pas une probabilité : aucun pourcentage n'est affiché.
 */
export function ScoreGauge({ score, threshold, anomaly }: { score: number; threshold: number; anomaly: boolean }) {
  const at = (value: number) => 10 + Math.min(Math.max(value, 0), 1) * 380;
  const scoreX = at(score);
  const thresholdX = at(threshold);
  const gap = score - threshold;
  const gapText = gap !== 0 && Math.abs(gap) < 0.0001 ? '< 0,0001' : `${gap > 0 ? '+' : ''}${formatScore(gap)}`;
  const labelX = Math.min(Math.max(thresholdX, 50), 350);
  return (
    <div
      aria-label={`Score ${formatScore(score)}, seuil ${formatScore(threshold)}, sur une échelle de 0 à 1`}
      className="w-full max-w-xl"
      role="img"
    >
      <div aria-hidden="true" className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <p className={`text-3xl font-bold tabular-nums tracking-tight ${anomaly ? 'text-amber-300' : 'text-emerald-300'}`}>{formatScore(score)}</p>
        <p className="text-sm text-slate-400">Écart au seuil : <span className="font-semibold tabular-nums text-slate-200">{gapText}</span></p>
      </div>
      <svg aria-hidden="true" className="mt-2 block w-full" viewBox="0 0 400 46">
        <rect className="fill-slate-800" height="10" rx="5" width="380" x="10" y="8" />
        <rect className={anomaly ? 'fill-amber-400' : 'fill-emerald-400'} height="10" rx="5" width={Math.max(scoreX - 10, 3)} x="10" y="8" />
        <rect className="fill-white" height="20" rx="1" width="2" x={thresholdX - 1} y="3" />
        <text className="fill-slate-300 text-[11px]" textAnchor="middle" x={labelX} y="39">{`Seuil ${formatScore(threshold)}`}</text>
        <text className="fill-slate-400 text-[11px]" x="10" y="39">0</text>
        <text className="fill-slate-400 text-[11px]" textAnchor="end" x="390" y="39">1</text>
      </svg>
    </div>
  );
}

/** Chronologie verticale. */
export function Timeline({ children }: { children: ReactNode }) {
  return <ol className="relative space-y-5 before:absolute before:bottom-2 before:left-[15px] before:top-2 before:w-px before:bg-slate-800">{children}</ol>;
}

export function TimelineItem({ icon: ItemIcon, children }: { icon: Icon; children: ReactNode }) {
  return (
    <li className="relative flex gap-4 text-sm">
      <span className="relative grid h-8 w-8 shrink-0 place-items-center rounded-full border border-slate-700 bg-slate-900 text-cyan-300">
        <ItemIcon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1 pt-1">{children}</div>
    </li>
  );
}
