import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiError } from '../../lib/api';
import { fetchDashboardSummary, type DashboardSummaryData } from './dashboardApi';

const panelClass = 'rounded-xl border border-slate-800 bg-slate-900 p-5';
const chartColor = '#22d3ee';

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

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function formatEndpoint(endpoint?: { ip?: string; port?: number }): string {
  if (!endpoint?.ip) return 'Non renseignée';
  return endpoint.port === undefined ? endpoint.ip : `${endpoint.ip}:${endpoint.port}`;
}

export default function DashboardSummary() {
  const [summary, setSummary] = useState<DashboardSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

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
  }, []);

  return (
    <section aria-labelledby="dashboard-summary-title" className="mt-8 space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">Centre des opérations de sécurité</p>
          <h2 className="mt-1 text-2xl font-semibold" id="dashboard-summary-title">Vue d’ensemble SOC</h2>
        </div>
        <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/predictions">Historique des analyses</Link>
      </header>
      {loading && <p className="mt-3 text-sm text-slate-400" role="status">Chargement de la synthèse…</p>}
      {!loading && error && <p className="mt-3 text-sm text-rose-300" role="alert">{error}</p>}
      {!loading && !error && summary && (
        <>
          {summary.totalEvents === 0 && summary.totalPredictions === 0 && (
            <p className="rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-slate-400">
              Aucune donnée disponible. Importez des flux puis lancez une analyse pour alimenter le tableau de bord.
            </p>
          )}

          <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <div className={panelClass}><dt className="text-sm text-slate-400">Événements stockés</dt><dd className="mt-2 text-3xl font-semibold">{summary.totalEvents}</dd><p className="mt-1 text-xs text-slate-500">Flux et événements importés</p></div>
            <div className={panelClass}><dt className="text-sm text-slate-400">Flux analysés</dt><dd className="mt-2 text-3xl font-semibold">{summary.totalAnalyzedFlows}</dd><p className="mt-1 text-xs text-slate-500">{summary.totalPredictions} analyses enregistrées</p></div>
            <div className={panelClass}><dt className="text-sm text-slate-400">Signaux d’anomalie</dt><dd className="mt-2 text-3xl font-semibold text-amber-300">{summary.anomalySignals}</dd><p className="mt-1 text-xs text-slate-500">Pas une confirmation d’attaque</p></div>
            <div className={panelClass}><dt className="text-sm text-slate-400">Alertes ouvertes</dt><dd className="mt-2 text-3xl font-semibold">{summary.alerts.counts.open}</dd><p className="mt-1 text-xs text-slate-500">Signalements à examiner</p></div>
            <div className={panelClass}><dt className="text-sm text-slate-400">En investigation</dt><dd className="mt-2 text-3xl font-semibold">{summary.alerts.counts.investigating}</dd><p className="mt-1 text-xs text-slate-500">Alertes prises en charge</p></div>
            <div className={panelClass}><dt className="text-sm text-slate-400">Alertes résolues</dt><dd className="mt-2 text-3xl font-semibold">{summary.alerts.counts.resolved}</dd><p className="mt-1 text-xs text-slate-500">Alertes traitées</p></div>
          </dl>

          <div className="grid gap-5 xl:grid-cols-2">
            <section aria-labelledby="anomaly-trend-title" className={panelClass}>
              <h3 className="font-semibold" id="anomaly-trend-title">Activité des 14 derniers jours</h3>
              <p className="mt-1 text-xs text-slate-400">Analyses enregistrées par jour (UTC)</p>
              <div className="mt-4 h-64">
                <ResponsiveContainer height="100%" width="100%">
                  <LineChart data={summary.anomalyTrend} margin={{ top: 8, right: 12, bottom: 4, left: -16 }}>
                    <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fill: '#94a3b8', fontSize: 11 }} tickFormatter={(value: string) => value.slice(5)} />
                    <YAxis allowDecimals={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                    <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 8 }} labelStyle={{ color: '#e2e8f0' }} />
                    <Legend />
                    <Line dataKey="anomalies" name="Signaux d’anomalie" stroke="#fbbf24" strokeWidth={2} dot={false} />
                    <Line dataKey="normalPredictions" name="Normales" stroke={chartColor} strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section aria-labelledby="protocol-title" className={panelClass}>
              <h3 className="font-semibold" id="protocol-title">Flux par protocole</h3>
              <p className="mt-1 text-xs text-slate-400">Flux réseau importés, indépendamment de leur analyse</p>
              {summary.protocolDistribution.length === 0
                ? <p className="mt-8 text-sm text-slate-400">Aucun flux réseau disponible.</p>
                : (
                  <div className="mt-4 h-64">
                    <ResponsiveContainer height="100%" width="100%">
                      <BarChart data={summary.protocolDistribution} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                        <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                        <XAxis dataKey="protocol" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                        <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 8 }} />
                        <Bar dataKey="count" name="Flux" fill={chartColor} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
            </section>

            <section aria-labelledby="prediction-split-title" className={panelClass}>
              <h3 className="font-semibold" id="prediction-split-title">Résultats des analyses</h3>
              <p className="mt-1 text-xs text-slate-400">
                {summary.normalPredictions} normales · {summary.anomalySignals} signaux d’anomalie, sans interprétation de gravité
              </p>
              {summary.totalPredictions === 0
                ? <p className="mt-8 text-sm text-slate-400">Aucune analyse enregistrée.</p>
                : (
                  <div className="mt-4 h-56">
                    <ResponsiveContainer height="100%" width="100%">
                      <BarChart data={[
                        { result: 'Normal', count: summary.normalPredictions },
                        { result: 'Anomalie', count: summary.anomalySignals },
                      ]} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                        <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                        <XAxis dataKey="result" tick={{ fill: '#94a3b8', fontSize: 12 }} />
                        <YAxis allowDecimals={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                        <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 8 }} />
                        <Bar dataKey="count" name="Analyses" fill={chartColor} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
            </section>

            <section aria-labelledby="alert-status-title" className={panelClass}>
              <h3 className="font-semibold" id="alert-status-title">Alertes par statut</h3>
              <p className="mt-1 text-xs text-slate-400">Ouvertes · en investigation · résolues</p>
              <div className="mt-5 h-56">
                <ResponsiveContainer height="100%" width="100%">
                  <BarChart data={[
                    { status: 'Ouvertes', count: summary.alerts.counts.open },
                    { status: 'Investigation', count: summary.alerts.counts.investigating },
                    { status: 'Résolues', count: summary.alerts.counts.resolved },
                  ]} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                    <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                    <XAxis dataKey="status" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                    <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 8 }} />
                    <Bar dataKey="count" name="Alertes" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          <section aria-labelledby="recent-analyses-title" className={panelClass}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold" id="recent-analyses-title">Dernières analyses</h3>
                <p className="mt-1 text-xs text-slate-400">Détails affichés uniquement lorsqu’ils sont enregistrés</p>
              </div>
              <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/predictions">Voir l’historique</Link>
            </div>
            {summary.recentAnalyses.length === 0
              ? <p className="mt-5 text-sm text-slate-400">Aucune analyse récente.</p>
              : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-sm">
                    <thead><tr className="border-b border-slate-800 text-xs uppercase text-slate-500">
                      <th className="px-3 py-3 font-medium">Date</th><th className="px-3 py-3 font-medium">Source</th>
                      <th className="px-3 py-3 font-medium">Destination</th><th className="px-3 py-3 font-medium">Protocole</th>
                      <th className="px-3 py-3 font-medium">Score</th><th className="px-3 py-3 font-medium">Résultat</th>
                    </tr></thead>
                    <tbody>
                      {summary.recentAnalyses.map((analysis) => (
                        <tr className="border-b border-slate-800/70 last:border-0" key={analysis.id}>
                          <td className="whitespace-nowrap px-3 py-3 text-slate-300">{formatDate(analysis.createdAt)}</td>
                          <td className="px-3 py-3 text-slate-300">{formatEndpoint(analysis.source)}</td>
                          <td className="px-3 py-3 text-slate-300">{formatEndpoint(analysis.destination)}</td>
                          <td className="px-3 py-3 uppercase text-slate-300">{analysis.protocol ?? '—'}</td>
                          <td className="px-3 py-3 font-mono text-slate-300">{analysis.result.score.toFixed(4)}</td>
                          <td className="px-3 py-3">
                            <Link className={analysis.result.anomaly ? 'text-amber-300 underline' : 'text-emerald-300 underline'} to={`/predictions/${encodeURIComponent(analysis.id)}`}>
                              {analysis.result.anomaly ? 'Signal d’anomalie' : 'Normal'}
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </section>

          <section aria-labelledby="recent-alerts-title" className={panelClass}>
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold" id="recent-alerts-title">Alertes récentes</h3>
              <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/alerts">Gérer les alertes</Link>
            </div>
            {summary.alerts.recent.length === 0
              ? <p className="mt-3 text-sm text-slate-400">Aucune alerte enregistrée.</p>
              : <ul className="mt-3 divide-y divide-slate-800">
                {summary.alerts.recent.map((alert) => (
                  <li className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm" key={alert.id}>
                    <Link className="text-cyan-300 underline" to={`/alerts/${encodeURIComponent(alert.id)}`}>{alert.title}</Link>
                    <span className="text-slate-400">{alert.priority} · {alert.status} · {formatDate(alert.createdAt)}</span>
                  </li>
                ))}
              </ul>}
          </section>
        </>
      )}
    </section>
  );
}
