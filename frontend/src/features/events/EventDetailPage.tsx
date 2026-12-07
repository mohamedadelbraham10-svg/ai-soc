import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fetchEvent, type EventRecord } from './eventsApi';
import { createPrediction, fetchPredictions, type PredictionRecord } from '../predictions/predictionsApi';

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

type LoadedEvent = { eventId: string; event: EventRecord | null; predictions: PredictionRecord[]; error: string };

export default function EventDetailPage() {
  const { eventId } = useParams();
  const { user } = useAuth();
  const canAnalyze = user?.role === 'admin' || user?.role === 'analyst';
  // Les données sont rangées avec l'identifiant qui les a produites. Quand l'URL passe d'un
  // événement à un autre (historique du navigateur), le composant est réutilisé : on affiche
  // alors le chargement, jamais les données ou l'erreur de l'événement précédent.
  const [loaded, setLoaded] = useState<LoadedEvent | null>(null);
  const current = eventId && loaded?.eventId === eventId ? loaded : null;
  const loading = Boolean(eventId) && current === null;
  const event = current?.event ?? null;
  const predictions = current?.predictions ?? [];
  const error = eventId ? current?.error ?? '' : 'Identifiant d’événement manquant.';
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [analysisFailure, setAnalysisFailure] = useState<{ eventId: string; message: string } | null>(null);
  const analysisLoading = Boolean(eventId) && analyzingId === eventId;
  const analysisError = analysisFailure && analysisFailure.eventId === eventId ? analysisFailure.message : '';

  useEffect(() => {
    if (!eventId) return;
    let active = true;
    Promise.all([
      fetchEvent(eventId),
      fetchPredictions({ eventId }),
    ]).then(([eventData, predictionPage]) => {
      if (active) setLoaded({ eventId, event: eventData, predictions: predictionPage.items, error: '' });
    }).catch((requestError: unknown) => {
      if (!active) return;
      const message = requestError instanceof ApiError ? requestError.message : 'Impossible de charger cet événement.';
      setLoaded({ eventId, event: null, predictions: [], error: message });
    });
    return () => { active = false; };
  }, [eventId]);

  async function analyzeEvent() {
    if (!event || !canAnalyze || analysisLoading) return;
    const analyzedId = event.id;
    setAnalyzingId(analyzedId);
    setAnalysisFailure(null);
    try {
      const created = await createPrediction(analyzedId);
      // Ajout uniquement aux prédictions de l'événement analysé, même si l'URL a changé entre-temps.
      setLoaded((state) => (state?.eventId === analyzedId
        ? { ...state, predictions: [created, ...state.predictions.filter((item) => item.id !== created.id)] }
        : state));
    } catch (requestError) {
      const message = requestError instanceof ApiError ? requestError.message : 'Impossible de lancer l’analyse.';
      setAnalysisFailure({ eventId: analyzedId, message });
    } finally {
      setAnalyzingId((state) => (state === analyzedId ? null : state));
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
