import { useEffect, useId, useState, type ComponentType, type ReactNode, type SVGProps } from 'react';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiError } from '../../lib/api';
import { fetchDashboardSummary, type DashboardSummaryData } from './dashboardApi';
import { AlertPriorityBadge, AlertStatusBadge, PredictionResultBadge } from '../../components/badges';
import { panelClass, tableClass, tableHeadRowClass, thClass, tableRowClass } from '../../components/styles';
import {
  ActivityIcon,
  AlertIcon,
  AreaChartIcon,
  ArrowRightIcon,
  BarChartIcon,
  CheckIcon,
  DatabaseIcon,
  InvestigateIcon,
  PieChartIcon,
  WarningIcon,
} from '../../components/icons';
import { EmptyState, ErrorState, LoadingState, Notice } from '../../components/states';
import { formatDateTime, formatInteger as formatCount, formatPercent } from '../../lib/format';

// Palette des graphiques, validée (contraste ≥ 3:1 sur la surface #0f172a, séparation daltonisme
// ΔE ≥ 17) : bleu = analyses normales / alertes en investigation, ambre = signaux d'anomalie /
// alertes ouvertes, émeraude = alertes résolues. Mêmes teintes que les badges correspondants.
const colors = {
  normal: '#0ea5e9',
  anomaly: '#d97706',
  open: '#d97706',
  investigating: '#0ea5e9',
  resolved: '#059669',
  protocol: '#0ea5e9',
  grid: '#1e293b',
  axis: '#94a3b8',
  surface: '#0f172a',
} as const;

const axisTick = { fill: colors.axis, fontSize: 11 };

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger la synthèse.';
}

function validSummary(data: DashboardSummaryData): boolean {
  const counts = [
    data.totalEvents,
    data.totalAnalyzedFlows,
    data.totalPredictions,
    data.anomalySignals,
    data.normalPredictions,
  ];
  return counts.every((value) => Number.isSafeInteger(value) && value >= 0)
    && Array.isArray(data.anomalyTrend)
    && Array.isArray(data.protocolDistribution)
    && Array.isArray(data.recentAnalyses)
    && data.alerts?.available === true
    && Object.values(data.alerts.counts).every((value) => Number.isSafeInteger(value) && value >= 0)
    && Array.isArray(data.alerts.recent);
}

/** Jour « AAAA-MM-JJ » (UTC) affiché « JJ/MM ». */
function formatDay(value: string): string {
  const [, month, day] = value.split('-');
  return day && month ? `${day}/${month}` : value;
}

function formatEndpoint(endpoint?: { ip?: string; port?: number }): string {
  if (!endpoint?.ip) return 'Non renseignée';
  return endpoint.port === undefined ? endpoint.ip : `${endpoint.ip}:${endpoint.port}`;
}

// --- Infobulle commune à tous les graphiques -------------------------------------------------

type TooltipEntry = { name?: string | number; value?: number | string | ReadonlyArray<number | string>; color?: string; payload?: { fill?: string } };

function ChartTooltip({ active, payload, label, labelFormatter }: {
  active?: boolean;
  payload?: ReadonlyArray<TooltipEntry>;
  label?: string | number;
  labelFormatter?: (label: string) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const title = label === undefined || label === '' ? null : labelFormatter ? labelFormatter(String(label)) : String(label);
  return (
    <div className="min-w-36 rounded-lg border border-slate-700/80 bg-slate-950/95 px-3 py-2 text-xs shadow-xl shadow-black/50 backdrop-blur">
      {title && <p className="mb-1.5 font-semibold text-slate-200">{title}</p>}
      <ul className="space-y-1">
        {payload.map((entry) => (
          <li className="flex items-center justify-between gap-4" key={String(entry.name)}>
            <span className="flex items-center gap-2 text-slate-400">
              <Swatch color={entry.payload?.fill ?? entry.color ?? colors.axis} />
              {entry.name}
            </span>
            <span className="font-semibold tabular-nums text-slate-100">{formatCount(Number(entry.value))}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Pastille de couleur : identifie une série à côté de son libellé (jamais seule). */
function Swatch({ color }: { color: string }) {
  return (
    <svg aria-hidden="true" className="h-2.5 w-2.5 shrink-0" viewBox="0 0 10 10">
      <rect fill={color} height="10" rx="3" width="10" />
    </svg>
  );
}

// --- Indicateurs --------------------------------------------------------------------------------

type Tone = 'cyan' | 'amber' | 'sky' | 'emerald' | 'slate';

const toneClasses: Record<Tone, { chip: string; glow: string }> = {
  cyan: { chip: 'bg-cyan-400/10 text-cyan-300 ring-cyan-400/25', glow: 'from-cyan-400/15' },
  amber: { chip: 'bg-amber-400/10 text-amber-300 ring-amber-400/25', glow: 'from-amber-400/15' },
  sky: { chip: 'bg-sky-400/10 text-sky-300 ring-sky-400/25', glow: 'from-sky-400/15' },
  emerald: { chip: 'bg-emerald-400/10 text-emerald-300 ring-emerald-400/25', glow: 'from-emerald-400/15' },
  slate: { chip: 'bg-slate-400/10 text-slate-300 ring-slate-400/25', glow: 'from-slate-400/10' },
};

function Kpi({ label, value, hint, icon: Icon, tone, valueClass = 'text-white', children }: {
  label: string;
  value: number;
  hint: ReactNode;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  tone: Tone;
  valueClass?: string;
  children?: ReactNode;
}) {
  const t = toneClasses[tone];
  return (
    <div className="surface surface-hover group overflow-hidden p-5 hover:-translate-y-0.5">
      <div aria-hidden="true" className={`pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-gradient-to-br ${t.glow} to-transparent blur-2xl opacity-70 transition-opacity duration-300 group-hover:opacity-100`} />
      <div className="relative flex items-start justify-between gap-3">
        <dt className="text-sm font-medium text-slate-400">{label}</dt>
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ring-1 ring-inset ${t.chip} transition-transform duration-300 group-hover:scale-110`}>
          <Icon className="h-[18px] w-[18px]" />
        </span>
      </div>
      <dd className="relative mt-2">
        <span className={`block text-3xl font-bold tracking-tight ${valueClass}`}>{formatCount(value)}</span>
        <span className="mt-1 block text-xs text-slate-400">{hint}</span>
        {children && <span className="mt-3 block">{children}</span>}
      </dd>
    </div>
  );
}

/** Mini-courbe décorative : la valeur exacte est dans l'indicateur et dans le graphique détaillé. */
function Sparkline({ data, dataKey, color }: { data: ReadonlyArray<Record<string, number | string>>; dataKey: string; color: string }) {
  const gradientId = `spark-${useId().replace(/:/g, '')}`;
  if (data.length < 2 || data.every((point) => Number(point[dataKey]) === 0)) return null;
  return (
    <div aria-hidden="true" className="h-10">
      <ResponsiveContainer height="100%" width="100%">
        <AreaChart data={data as Record<string, number | string>[]} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.45} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area dataKey={dataKey} fill={`url(#${gradientId})`} isAnimationActive={false} stroke={color} strokeWidth={2} type="monotone" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Jauge de proportion (ex. part des signaux d'anomalie). Affichée seulement si le total est non nul. */
function ShareBar({ part, total, color, label }: { part: number; total: number; color: string; label: string }) {
  const text = formatPercent(part, total);
  if (text === null) return null;
  const width = (part / total) * 100;
  return (
    <span className="block">
      <span className="flex items-center justify-between text-xs">
        <span className="text-slate-400">{label}</span>
        <span className="font-semibold tabular-nums text-slate-200">{text}</span>
      </span>
      <svg aria-hidden="true" className="mt-1.5 block h-1.5 w-full" preserveAspectRatio="none" viewBox="0 0 100 6">
        <rect className="fill-slate-800" height="6" rx="3" width="100" />
        <rect fill={color} height="6" rx="3" width={part > 0 ? Math.max(width, 3) : 0} />
      </svg>
    </span>
  );
}

// --- Panneaux ---------------------------------------------------------------------------------

function Panel({ id, title, subtitle, action, children, className = '' }: {
  id: string;
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} className={`${panelClass} ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-white" id={id}>{title}</h3>
          {subtitle && <p className="mt-1 text-xs text-slate-400">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function PanelLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link className="group inline-flex items-center gap-1 rounded-md text-sm font-medium text-cyan-300 transition hover:text-cyan-200" to={to}>
      {children}
      <ArrowRightIcon className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

/** Légende : couleur + libellé + valeur, pour que l'identité ne repose jamais sur la couleur seule. */
function Legend({ items }: { items: Array<{ label: string; color: string; value: number; total: number }> }) {
  return (
    <ul className="space-y-2.5 text-sm">
      {items.map((item) => {
        const percent = formatPercent(item.value, item.total);
        return (
          <li className="flex items-center justify-between gap-4" key={item.label}>
            <span className="flex min-w-0 items-center gap-2 text-slate-300"><Swatch color={item.color} />{item.label}</span>
            <span className="whitespace-nowrap tabular-nums text-slate-400">
              {`${formatCount(item.value)}${percent === null ? '' : ` · ${percent}`}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Donut({ data, centerLabel, centerValue }: {
  data: Array<{ label: string; value: number; color: string }>;
  centerLabel: string;
  centerValue: string;
}) {
  return (
    <div className="relative h-44 w-44 shrink-0">
      <ResponsiveContainer height="100%" width="100%">
        <PieChart>
          <Tooltip content={<ChartTooltip />} />
          <Pie
            cornerRadius={4}
            data={data.filter((entry) => entry.value > 0)}
            dataKey="value"
            innerRadius="70%"
            nameKey="label"
            outerRadius="100%"
            paddingAngle={2}
            stroke={colors.surface}
            strokeWidth={2}
          >
            {data.filter((entry) => entry.value > 0).map((entry) => <Cell fill={entry.color} key={entry.label} />)}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-content-center text-center">
        {/* Rendu par CSS (pseudo-élément) : décoratif, la valeur figure déjà dans la légende et le sous-titre. */}
        <span className="text-2xl font-bold tabular-nums text-white before:content-[attr(data-value)]" data-value={centerValue} />
        <span className="text-[11px] uppercase tracking-wider text-slate-400 before:content-[attr(data-value)]" data-value={centerLabel} />
      </div>
    </div>
  );
}

// --- Composant principal ----------------------------------------------------------------------

export default function DashboardSummary() {
  const [summary, setSummary] = useState<DashboardSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const gradientBase = useId().replace(/:/g, '');

  useEffect(() => {
    let active = true;
    fetchDashboardSummary()
      .then((data) => {
        if (!validSummary(data)) {
          throw new Error('Réponse de synthèse invalide.');
        }
        if (active) setSummary(data);
      })
      .catch((requestError: unknown) => {
        if (active) setError(errorMessage(requestError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [reloadKey]);

  function retry() {
    setError('');
    setLoading(true);
    setReloadKey((key) => key + 1);
  }

  const trend = summary?.anomalyTrend.map((day) => ({ ...day, total: day.anomalies + day.normalPredictions })) ?? [];
  const alertTotal = summary ? summary.alerts.counts.open + summary.alerts.counts.investigating + summary.alerts.counts.resolved : 0;
  const hasTrend = trend.some((day) => day.total > 0);
  const normalGradient = `${gradientBase}-normal`;
  const anomalyGradient = `${gradientBase}-anomaly`;
  const protocolGradient = `${gradientBase}-protocol`;

  return (
    <section aria-labelledby="dashboard-summary-title" className="mt-8 space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">Indicateurs</p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-white" id="dashboard-summary-title">Vue d’ensemble SOC</h2>
        </div>
        <PanelLink to="/predictions">Historique des analyses</PanelLink>
      </header>
      {loading && (
        <div className="space-y-5">
          <LoadingState>Chargement de la synthèse…</LoadingState>
          <div aria-hidden="true" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => <div className="surface h-32 animate-pulse" key={index} />)}
          </div>
        </div>
      )}
      {!loading && error && <ErrorState onRetry={retry}>{error}</ErrorState>}
      {!loading && !error && summary && (
        <>
          {summary.totalEvents === 0 && summary.totalPredictions === 0 && (
            <Notice tone="info">
              Aucune donnée disponible. Importez des flux puis lancez une analyse pour alimenter le tableau de bord.
            </Notice>
          )}

          <dl className="stagger grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <Kpi hint="Flux et événements importés" icon={DatabaseIcon} label="Événements stockés" tone="cyan" value={summary.totalEvents} />
            <Kpi hint={`${formatCount(summary.totalPredictions)} analyses enregistrées`} icon={ActivityIcon} label="Flux analysés" tone="sky" value={summary.totalAnalyzedFlows}>
              <Sparkline color={colors.normal} data={trend} dataKey="total" />
            </Kpi>
            <Kpi hint="Pas une confirmation d’attaque" icon={WarningIcon} label="Signaux d’anomalie" tone="amber" value={summary.anomalySignals} valueClass="text-amber-300">
              <ShareBar color={colors.anomaly} label="Part des analyses" part={summary.anomalySignals} total={summary.totalPredictions} />
            </Kpi>
            <Kpi hint="Signalements à examiner" icon={AlertIcon} label="Alertes ouvertes" tone="amber" value={summary.alerts.counts.open} />
            <Kpi hint="Alertes prises en charge" icon={InvestigateIcon} label="En investigation" tone="sky" value={summary.alerts.counts.investigating} />
            <Kpi hint="Alertes traitées" icon={CheckIcon} label="Alertes résolues" tone="emerald" value={summary.alerts.counts.resolved}>
              <ShareBar color={colors.resolved} label="Taux de résolution" part={summary.alerts.counts.resolved} total={alertTotal} />
            </Kpi>
          </dl>

          <div className="stagger grid gap-5 xl:grid-cols-5">
            <Panel
              className="xl:col-span-3"
              id="anomaly-trend-title"
              subtitle="Analyses enregistrées par jour (UTC) — un signal d’anomalie n’est pas une attaque confirmée"
              title="Activité des 14 derniers jours"
            >
              {!hasTrend ? (
                <EmptyState className="mt-4 h-[18.5rem]" icon={AreaChartIcon} title="Aucune analyse sur les 14 derniers jours">
                  La courbe apparaîtra dès que des flux importés auront été analysés depuis la page Événements.
                </EmptyState>
              ) : (<>
              <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-300">
                <span className="flex items-center gap-2"><Swatch color={colors.normal} />Normales</span>
                <span className="flex items-center gap-2"><Swatch color={colors.anomaly} />Signaux d’anomalie</span>
              </div>
              <div className="mt-3 h-64">
                <ResponsiveContainer height="100%" width="100%">
                  <AreaChart data={trend} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                    <defs>
                      <linearGradient id={normalGradient} x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0%" stopColor={colors.normal} stopOpacity={0.35} />
                        <stop offset="100%" stopColor={colors.normal} stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id={anomalyGradient} x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0%" stopColor={colors.anomaly} stopOpacity={0.4} />
                        <stop offset="100%" stopColor={colors.anomaly} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke={colors.grid} strokeDasharray="3 3" vertical={false} />
                    <XAxis axisLine={false} dataKey="date" tick={axisTick} tickFormatter={formatDay} tickLine={false} />
                    <YAxis allowDecimals={false} axisLine={false} tick={axisTick} tickFormatter={formatCount} tickLine={false} />
                    <Tooltip content={<ChartTooltip labelFormatter={formatDay} />} cursor={{ stroke: '#475569', strokeDasharray: '4 4' }} />
                    {/* Pointillés sur les signaux : deux valeurs égales se superposent, la courbe bleue reste visible. */}
                    <Area activeDot={{ r: 4, strokeWidth: 2, stroke: colors.surface }} dataKey="normalPredictions" fill={`url(#${normalGradient})`} name="Normales" stroke={colors.normal} strokeWidth={2} type="monotone" />
                    <Area activeDot={{ r: 4, strokeWidth: 2, stroke: colors.surface }} dataKey="anomalies" fill={`url(#${anomalyGradient})`} name="Signaux d’anomalie" stroke={colors.anomaly} strokeDasharray="6 4" strokeWidth={2} type="monotone" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              </>)}
            </Panel>

            <Panel
              className="xl:col-span-2"
              id="protocol-title"
              subtitle="Flux réseau importés, indépendamment de leur analyse"
              title="Flux par protocole"
            >
              {summary.protocolDistribution.length === 0
                ? (
                  <EmptyState className="mt-4 h-[17.5rem]" icon={BarChartIcon} title="Aucun flux réseau disponible.">
                    Importez un fichier au profil « Flux réseau » pour voir la répartition par protocole.
                  </EmptyState>
                )
                : (
                  <div className="mt-4 h-[17.5rem]">
                    <ResponsiveContainer height="100%" width="100%">
                      <BarChart data={summary.protocolDistribution} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }}>
                        <defs>
                          <linearGradient id={protocolGradient} x1="0" x2="1" y1="0" y2="0">
                            <stop offset="0%" stopColor={colors.protocol} stopOpacity={0.55} />
                            <stop offset="100%" stopColor={colors.protocol} stopOpacity={1} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid horizontal={false} stroke={colors.grid} strokeDasharray="3 3" />
                        <XAxis allowDecimals={false} axisLine={false} tick={axisTick} tickFormatter={formatCount} tickLine={false} type="number" />
                        <YAxis axisLine={false} dataKey="protocol" tick={{ ...axisTick, fontSize: 12 }} tickFormatter={(value: string) => value.toUpperCase()} tickLine={false} type="category" width={56} />
                        <Tooltip content={<ChartTooltip labelFormatter={(value) => value.toUpperCase()} />} cursor={{ fill: 'rgb(148 163 184 / 0.06)' }} />
                        <Bar barSize={18} dataKey="count" fill={`url(#${protocolGradient})`} name="Flux" radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
            </Panel>

            <Panel
              className="xl:col-span-2"
              id="prediction-split-title"
              subtitle={`${formatCount(summary.normalPredictions)} normales · ${formatCount(summary.anomalySignals)} signaux d’anomalie, sans interprétation de gravité`}
              title="Résultats des analyses"
            >
              {summary.totalPredictions === 0
                ? (
                  <EmptyState className="mt-5" icon={PieChartIcon} title="Aucune analyse enregistrée.">
                    Les résultats du modèle (normal ou signal d’anomalie) s’afficheront après la première analyse.
                  </EmptyState>
                )
                : (
                  <div className="mt-5 flex flex-col items-center gap-6 sm:flex-row xl:flex-col 2xl:flex-row">
                    <Donut
                      centerLabel="analyses"
                      centerValue={formatCount(summary.totalPredictions)}
                      data={[
                        { label: 'Normales', value: summary.normalPredictions, color: colors.normal },
                        { label: 'Signaux d’anomalie', value: summary.anomalySignals, color: colors.anomaly },
                      ]}
                    />
                    <div className="w-full flex-1">
                      <Legend items={[
                        { label: 'Normales', color: colors.normal, value: summary.normalPredictions, total: summary.totalPredictions },
                        { label: 'Signaux d’anomalie', color: colors.anomaly, value: summary.anomalySignals, total: summary.totalPredictions },
                      ]} />
                    </div>
                  </div>
                )}
            </Panel>

            <Panel
              className="xl:col-span-3"
              id="alert-status-title"
              subtitle="Ouvertes · en investigation · résolues"
              title="Alertes par statut"
            >
              {alertTotal === 0
                ? (
                  <EmptyState className="mt-5" icon={PieChartIcon} title="Aucune alerte enregistrée.">
                    Une alerte est créée lorsqu’une analyse produit un signal d’anomalie.
                  </EmptyState>
                )
                : (
                  <div className="mt-5 flex flex-col items-center gap-6 sm:flex-row">
                    <Donut
                      centerLabel="alertes"
                      centerValue={formatCount(alertTotal)}
                      data={[
                        { label: 'Ouvertes', value: summary.alerts.counts.open, color: colors.open },
                        { label: 'En investigation', value: summary.alerts.counts.investigating, color: colors.investigating },
                        { label: 'Résolues', value: summary.alerts.counts.resolved, color: colors.resolved },
                      ]}
                    />
                    <div className="w-full flex-1">
                      <Legend items={[
                        { label: 'Ouvertes', color: colors.open, value: summary.alerts.counts.open, total: alertTotal },
                        { label: 'En investigation', color: colors.investigating, value: summary.alerts.counts.investigating, total: alertTotal },
                        { label: 'Résolues', color: colors.resolved, value: summary.alerts.counts.resolved, total: alertTotal },
                      ]} />
                    </div>
                  </div>
                )}
            </Panel>
          </div>

          <Panel
            action={<PanelLink to="/predictions">Voir l’historique</PanelLink>}
            id="recent-analyses-title"
            subtitle="Détails affichés uniquement lorsqu’ils sont enregistrés"
            title="Dernières analyses"
          >
            {summary.recentAnalyses.length === 0
              ? <EmptyState className="mt-4" title="Aucune analyse récente." />
              : (
                <div className="mt-4 overflow-x-auto">
                  <table aria-labelledby="recent-analyses-title" className={`${tableClass} min-w-[760px]`}>
                    <thead><tr className={tableHeadRowClass}>
                      <th className={thClass} scope="col">Date</th><th className={thClass} scope="col">Source</th>
                      <th className={thClass} scope="col">Destination</th><th className={thClass} scope="col">Protocole</th>
                      <th className={thClass} scope="col">Score</th><th className={thClass} scope="col">Résultat</th>
                    </tr></thead>
                    <tbody>
                      {summary.recentAnalyses.map((analysis) => (
                        <tr className={tableRowClass} key={analysis.id}>
                          <td className="whitespace-nowrap px-3 py-3 text-slate-300">{formatDateTime(analysis.createdAt)}</td>
                          <td className="px-3 py-3 font-mono text-xs text-slate-300">{formatEndpoint(analysis.source)}</td>
                          <td className="px-3 py-3 font-mono text-xs text-slate-300">{formatEndpoint(analysis.destination)}</td>
                          <td className="px-3 py-3 uppercase text-slate-300">{analysis.protocol ?? '—'}</td>
                          <td className="px-3 py-3 font-mono text-slate-300">{analysis.result.score.toFixed(4)}</td>
                          <td className="px-3 py-3">
                            <Link className="inline-block rounded-full transition hover:scale-105 hover:brightness-125" to={`/predictions/${encodeURIComponent(analysis.id)}`}>
                              <PredictionResultBadge anomaly={analysis.result.anomaly} />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </Panel>

          <Panel action={<PanelLink to="/alerts">Gérer les alertes</PanelLink>} id="recent-alerts-title" title="Alertes récentes">
            {summary.alerts.recent.length === 0
              ? <EmptyState className="mt-4" icon={AlertIcon} title="Aucune alerte enregistrée." />
              : <ul className="mt-3 space-y-2">
                {summary.alerts.recent.map((alert) => (
                  <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-950/40 px-4 py-3 text-sm transition hover:border-cyan-400/30 hover:bg-slate-900/60" key={alert.id}>
                    <Link className="font-medium text-cyan-300 underline-offset-4 hover:underline" to={`/alerts/${encodeURIComponent(alert.id)}`}>{alert.title}</Link>
                    <span className="flex flex-wrap items-center gap-2 text-slate-400"><AlertPriorityBadge priority={alert.priority} /><AlertStatusBadge status={alert.status} /><span className="whitespace-nowrap text-xs">{formatDateTime(alert.createdAt)}</span></span>
                  </li>
                ))}
              </ul>}
          </Panel>
        </>
      )}
    </section>
  );
}
