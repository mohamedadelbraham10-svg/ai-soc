import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatInteger as formatCount, formatPercent } from '../../lib/format';

// Activité des 14 derniers jours : une barre par jour (des comptes discrets, pas une courbe
// continue), analyses normales en bas, signaux d'anomalie au-dessus, total écrit sur la barre.
// Couleurs validées sur la surface #0f172a (contraste ≥ 3:1, séparation daltonisme ΔE ≥ 26).

export type ActivityDay = { date: string; normalPredictions: number; anomalies: number; total: number };
type Colors = { normal: string; anomaly: string; grid: string; axis: string; surface: string };

const RADIUS = 4;

/** Jour « AAAA-MM-JJ » (UTC) affiché « JJ/MM ». */
function formatDay(value: string): string {
  const [, month, day] = value.split('-');
  return day && month ? `${day}/${month}` : value;
}

/** Jour complet pour l'infobulle et le tableau : « lundi 14 décembre ». */
function formatLongDay(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(date);
}

function Swatch({ color }: { color: string }) {
  return (
    <svg aria-hidden="true" className="h-2.5 w-2.5 shrink-0" viewBox="0 0 10 10">
      <rect fill={color} height="10" rx="3" width="10" />
    </svg>
  );
}

/** Segment de barre : coins arrondis seulement en haut de la pile, base droite posée sur l'axe. */
function Segment({ x = 0, y = 0, width = 0, height = 0, fill, rounded }: {
  x?: number; y?: number; width?: number; height?: number; fill: string; rounded: boolean;
}) {
  if (height <= 0 || width <= 0) return null;
  const r = rounded ? Math.min(RADIUS, width / 2, height) : 0;
  const path = `M${x},${y + height} V${y + r} Q${x},${y} ${x + r},${y} H${x + width - r} Q${x + width},${y} ${x + width},${y + r} V${y + height} Z`;
  return <path d={path} fill={fill} />;
}

function ActivityTooltip({ active, payload, label, colors }: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: ActivityDay }>;
  label?: string | number;
  colors: Colors;
}) {
  const day = payload?.[0]?.payload;
  if (!active || !day) return null;
  const rows = [
    { name: 'Normales', value: day.normalPredictions, color: colors.normal },
    { name: 'Signaux d’anomalie', value: day.anomalies, color: colors.anomaly },
  ];
  return (
    <div className="min-w-44 rounded-lg border border-slate-700/80 bg-slate-950/95 px-3 py-2 text-xs shadow-xl shadow-black/50 backdrop-blur">
      <p className="mb-1.5 font-semibold capitalize text-slate-200">{formatLongDay(String(label ?? day.date))}</p>
      {day.total === 0 ? <p className="text-slate-400">Aucune analyse</p> : (
        <ul className="space-y-1">
          {rows.map((row) => (
            <li className="flex items-center justify-between gap-4" key={row.name}>
              <span className="flex items-center gap-2 text-slate-400"><Swatch color={row.color} />{row.name}</span>
              <span className="font-semibold tabular-nums text-slate-100">{formatCount(row.value)}</span>
            </li>
          ))}
          <li className="mt-1 flex items-center justify-between gap-4 border-t border-slate-800 pt-1">
            <span className="text-slate-400">Total</span>
            <span className="font-semibold tabular-nums text-slate-100">{formatCount(day.total)}</span>
          </li>
        </ul>
      )}
    </div>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="mt-0.5 truncate text-lg font-semibold tabular-nums text-white">
        {value}{detail && <span className="ml-1.5 text-xs font-medium text-slate-400">{detail}</span>}
      </dd>
    </div>
  );
}

export default function ActivityChart({ data, colors }: { data: ActivityDay[]; colors: Colors }) {
  const totals = data.reduce(
    (sum, day) => ({ normal: sum.normal + day.normalPredictions, anomalies: sum.anomalies + day.anomalies, total: sum.total + day.total }),
    { normal: 0, anomalies: 0, total: 0 },
  );
  const activeDays = data.filter((day) => day.total > 0).length;
  const peak = data.reduce<ActivityDay | undefined>((best, day) => (day.total > (best?.total ?? 0) ? day : best), undefined);
  // Graduation lisible même avec très peu d'analyses : au moins 0 à 4.
  const top = Math.max(4, Math.ceil((peak?.total ?? 0) * 1.15));

  return (
    <>
      <dl className="mt-4 grid grid-cols-2 gap-4 rounded-lg border border-slate-800/80 bg-slate-950/40 px-4 py-3 sm:grid-cols-4">
        <Stat label="Analyses" value={formatCount(totals.total)} />
        <Stat
          detail={formatPercent(totals.anomalies, totals.total) ?? undefined}
          label="Signaux d’anomalie"
          value={formatCount(totals.anomalies)}
        />
        <Stat label="Jours actifs" value={`${activeDays} / ${data.length}`} />
        <Stat detail={peak ? formatDay(peak.date) : undefined} label="Pic journalier" value={formatCount(peak?.total ?? 0)} />
      </dl>

      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-300">
        <span className="flex items-center gap-2"><Swatch color={colors.normal} />Normales</span>
        <span className="flex items-center gap-2"><Swatch color={colors.anomaly} />Signaux d’anomalie</span>
      </div>

      <div aria-hidden="true" className="mt-2 h-60">
        <ResponsiveContainer height="100%" width="100%">
          <BarChart barCategoryGap="28%" data={data} margin={{ top: 18, right: 4, bottom: 0, left: -20 }}>
            <CartesianGrid stroke={colors.grid} strokeDasharray="3 3" vertical={false} />
            <XAxis
              axisLine={{ stroke: '#334155' }}
              dataKey="date"
              interval="preserveStartEnd"
              minTickGap={8}
              tick={{ fill: colors.axis, fontSize: 11 }}
              tickFormatter={formatDay}
              tickLine={false}
            />
            <YAxis
              allowDecimals={false}
              axisLine={false}
              domain={[0, top]}
              tick={{ fill: colors.axis, fontSize: 11 }}
              tickCount={5}
              tickFormatter={formatCount}
              tickLine={false}
            />
            <Tooltip content={<ActivityTooltip colors={colors} />} cursor={{ fill: 'rgb(148 163 184 / 0.07)' }} />
            <Bar
              dataKey="normalPredictions"
              isAnimationActive={false}
              maxBarSize={30}
              name="Normales"
              shape={(props: { x?: number; y?: number; width?: number; height?: number; payload?: ActivityDay }) => (
                <Segment {...props} fill={colors.normal} rounded={(props.payload?.anomalies ?? 0) === 0} />
              )}
              stackId="jour"
            />
            <Bar
              dataKey="anomalies"
              isAnimationActive={false}
              maxBarSize={30}
              name="Signaux d’anomalie"
              shape={(props: { x?: number; y?: number; width?: number; height?: number; payload?: ActivityDay }) => (
                // 2 px de surface entre les deux segments empilés, s'il y a un segment en dessous.
                <Segment {...props} fill={colors.anomaly} height={(props.height ?? 0) - ((props.payload?.normalPredictions ?? 0) > 0 ? 2 : 0)} rounded />
              )}
              stackId="jour"
            >
              <LabelList
                content={({ x, y, width, index }) => {
                  const day = index === undefined ? undefined : data[index];
                  if (!day || day.total === 0) return null;
                  return (
                    <text fill="#e2e8f0" fontSize={11} fontWeight={600} textAnchor="middle" x={Number(x) + Number(width) / 2} y={Number(y) - 6}>
                      {formatCount(day.total)}
                    </text>
                  );
                }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Même contenu sous forme de tableau, pour les lecteurs d'écran. */}
      <table className="sr-only">
        <caption>Analyses par jour sur les 14 derniers jours</caption>
        <thead><tr><th scope="col">Jour</th><th scope="col">Normales</th><th scope="col">Signaux d’anomalie</th><th scope="col">Total</th></tr></thead>
        <tbody>
          {data.map((day) => (
            <tr key={day.date}>
              <th scope="row">{formatLongDay(day.date)}</th>
              <td>{day.normalPredictions}</td>
              <td>{day.anomalies}</td>
              <td>{day.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
