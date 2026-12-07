import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../App';
import { fetchEvent, type EventRecord } from './eventsApi';
import { createPrediction, fetchPredictions, type PredictionRecord } from '../predictions/predictionsApi';

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

export default function EventDetailPage() {
  const { eventId } = useParams();
  const { user } = useAuth();
  const canAnalyze = user?.role === 'admin' || user?.role === 'analyst';
  const [event, setEvent] = useState<EventRecord | null>(null);
  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');

  useEffect(() => {
    if (!eventId) return;
    let active = true;
    Promise.all([
      fetchEvent(eventId),
      fetchPredictions({ eventId }),
    ]).then(([eventData, predictionPage]) => {
      if (!active) return;
      setEvent(eventData);
      setPredictions(predictionPage.items);
    }).catch((requestError: unknown) => {
      if (!active) return;
      setError(requestError instanceof ApiError ? requestError.message : 'Impossible de charger cet événement.');
      setEvent(null);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [eventId]);

  async function analyzeEvent() {
    if (!event || !canAnalyze || analysisLoading) return;
    setAnalysisLoading(true);
    setAnalysisError('');
    try {
      const created = await createPrediction(event.id);
      setPredictions((current) => [created, ...current.filter((item) => item.id !== created.id)]);
    } catch (requestError) {
      setAnalysisError(requestError instanceof ApiError ? requestError.message : 'Impossible de lancer l’analyse.');
    } finally {
      setAnalysisLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <Link className="text-sm text-cyan-300 underline" to="/events">Retour à la liste</Link>
        <header className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC · Événement</p>
          <h1 className="mt-2 text-3xl font-semibold">Détail de l'événement</h1>
        </header>
        {loading && <p className="mt-6 text-sm text-slate-400" role="status">Chargement du détail…</p>}
        {!loading && error && <p className="mt-6 text-sm text-rose-300" role="alert">{error}</p>}
        {!loading && event && (
          <>
            <section className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-5">
              <dl className="grid gap-4 text-sm sm:grid-cols-2">
                <div><dt className="text-slate-400">ID</dt><dd className="mt-1 break-all">{event.id}</dd></div>
                <div><dt className="text-slate-400">Profil d'import</dt><dd className="mt-1">{event.profile}</dd></div>
                <div><dt className="text-slate-400">IP source</dt><dd className="mt-1">{event.source?.ip ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Port source</dt><dd className="mt-1">{event.source?.port ?? '—'}</dd></div>
                <div><dt className="text-slate-400">IP destination</dt><dd className="mt-1">{event.destination?.ip ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Port destination</dt><dd className="mt-1">{event.destination?.port ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Protocole</dt><dd className="mt-1">{event.protocol?.toUpperCase() ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Paquets</dt><dd className="mt-1">{event.flow?.packets ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Octets</dt><dd className="mt-1">{event.flow?.bytes ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Durée (ms)</dt><dd className="mt-1">{event.flow?.durationMs ?? '—'}</dd></div>
                <div><dt className="text-slate-400">Date</dt><dd className="mt-1">{formatDate(event.observedAt)}</dd></div>
                <div><dt className="text-slate-400">Import</dt><dd className="mt-1 break-all">{event.importId}</dd></div>
              </dl>
            </section>
            <section className="mt-5 rounded-xl border border-slate-800 bg-slate-900 p-5">
              <h2 className="font-semibold">Prédictions associées</h2>
              {canAnalyze && event.kind === 'network_flow' && event.profile === 'network-flow-v1' && (
                <div className="mt-3">
                  <button
                    className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50"
                    disabled={analysisLoading}
                    onClick={() => void analyzeEvent()}
                    type="button"
                  >
                    {analysisLoading ? 'Analyse en cours…' : 'Analyser'}
                  </button>
                  {analysisError && <p className="mt-3 text-sm text-rose-300" role="alert">{analysisError}</p>}
                </div>
              )}
              {predictions.length === 0
                ? <p className="mt-3 text-sm text-slate-400">Aucune prédiction associée.</p>
                : <ul className="mt-3 space-y-3">
                  {predictions.map((prediction, index) => (
                    <li className="rounded-lg border border-slate-800 bg-slate-950 p-4" key={prediction.id}>
                      {index === 0 && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-300">Dernière analyse</p>}
                      <p>{prediction.result.anomaly ? 'Signal d’anomalie' : 'Normal'}</p>
                      <p className="mt-1 text-sm text-slate-400">Score {prediction.result.score} · seuil {prediction.result.threshold}</p>
                      {prediction.result.anomaly
                        ? <p className="mt-2 text-sm text-slate-400">Le score est supérieur au seuil défini par le modèle. Ce résultat ne constitue pas une confirmation d’attaque.</p>
                        : <p className="mt-2 text-sm text-slate-400">Le score est inférieur ou égal au seuil. Aucun signal d’anomalie n’a été produit par le modèle.</p>}
                      <Link className="mt-2 inline-block text-sm text-cyan-300 underline" to={`/predictions/${encodeURIComponent(prediction.id)}`}>Consulter la prédiction</Link>
                    </li>
                  ))}
                </ul>}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
