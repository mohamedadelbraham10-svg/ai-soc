import { useEffect, useState } from 'react';
import { ApiError } from '../../lib/api';
import { fetchDashboardSummary, type DashboardSummaryData } from './dashboardApi';

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger la synthèse.';
}

export default function DashboardSummary() {
  const [summary, setSummary] = useState<DashboardSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchDashboardSummary()
      .then((data) => {
        if (!Object.values(data).every((value) => Number.isSafeInteger(value) && value >= 0)) {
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
    <section aria-labelledby="dashboard-summary-title" className="mt-8 rounded-xl border border-slate-800 bg-slate-900 p-5">
      <h2 className="font-semibold" id="dashboard-summary-title">Synthèse</h2>
      {loading && <p className="mt-3 text-sm text-slate-400" role="status">Chargement de la synthèse…</p>}
      {!loading && error && <p className="mt-3 text-sm text-rose-300" role="alert">{error}</p>}
      {!loading && !error && summary && summary.totalEvents === 0 && summary.totalPredictions === 0 && (
        <p className="mt-3 text-sm text-slate-400">Aucune donnée disponible</p>
      )}
      {!loading && !error && summary && (summary.totalEvents > 0 || summary.totalPredictions > 0) && (
        <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-4"><dt className="text-sm text-slate-400">Événements</dt><dd className="mt-1 text-2xl font-semibold">{summary.totalEvents}</dd></div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-4"><dt className="text-sm text-slate-400">Prédictions</dt><dd className="mt-1 text-2xl font-semibold">{summary.totalPredictions}</dd></div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-4"><dt className="text-sm text-slate-400">Signaux d’anomalie</dt><dd className="mt-1 text-2xl font-semibold">{summary.anomalySignals}</dd></div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-4"><dt className="text-sm text-slate-400">Résultats normaux</dt><dd className="mt-1 text-2xl font-semibold">{summary.normalPredictions}</dd></div>
        </dl>
      )}
    </section>
  );
}
