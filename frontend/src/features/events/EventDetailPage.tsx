import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fetchEvent, type EventRecord } from './eventsApi';
import { createPrediction, fetchPredictions, type PredictionRecord } from '../predictions/predictionsApi';
import { PageHeader } from '../../components/ui';
import { buttonPrimary, buttonSecondarySmall } from '../../components/styles';
import { PredictionResultBadge, SeverityBadge } from '../../components/badges';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { formatDateTimePrecise } from '../../lib/format';
import { DetailSection, ScoreGauge } from '../../components/details';
import { ActivityIcon, NetworkIcon, SparkIcon, TraceIcon, WarningIcon } from '../../components/icons';
import { EventContent, EventTraceability } from './EventFacts';
import { AnalysisFailureNotice } from '../predictions/AnalysisFailure';
import { analysisFailureFrom, type AnalysisFailureInfo } from '../predictions/analysisFailureInfo';

type LoadedEvent = { eventId: string; event: EventRecord | null; predictions: PredictionRecord[]; error: string };

export default function EventDetailPage() {
  const { eventId } = useParams();
  const { user } = useAuth();
  const canAnalyze = user?.role === 'admin' || user?.role === 'analyst';
  // Les données sont rangées avec l'identifiant qui les a produites. Quand l'URL passe d'un
  // événement à un autre (historique du navigateur), le composant est réutilisé : on affiche
  // alors le chargement, jamais les données ou l'erreur de l'événement précédent.
  const [loaded, setLoaded] = useState<LoadedEvent | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const current = eventId && loaded?.eventId === eventId ? loaded : null;
  const loading = Boolean(eventId) && current === null;
  const event = current?.event ?? null;
  const predictions = current?.predictions ?? [];
  const error = eventId ? current?.error ?? '' : 'Identifiant d’événement manquant.';
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [analysisFailure, setAnalysisFailure] = useState<({ eventId: string } & AnalysisFailureInfo) | null>(null);
  const analysisLoading = Boolean(eventId) && analyzingId === eventId;
  const analysisError = analysisFailure && analysisFailure.eventId === eventId ? analysisFailure : null;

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
  }, [eventId, reloadKey]);

  function retryLoad() {
    setLoaded(null);
    setReloadKey((key) => key + 1);
  }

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
      setAnalysisFailure({ eventId: analyzedId, ...analysisFailureFrom(requestError, 'Impossible de lancer l’analyse.') });
    } finally {
      setAnalyzingId((state) => (state === analyzedId ? null : state));
    }
  }

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow="Investigation"
        title="Détail de l'événement"
        back={{ to: '/events', label: 'Retour à la liste' }}
        description={event && <p>{event.kind === 'network_flow' ? 'Flux réseau' : 'Événement de sécurité'} · observé le {formatDateTimePrecise(event.observedAt)}</p>}
        actions={event?.event?.severity && <SeverityBadge severity={event.event.severity} />}
      />
      {loading && <LoadingState className="mt-6">Chargement du détail…</LoadingState>}
      {!loading && error && <ErrorState className="mt-6" onRetry={eventId ? retryLoad : undefined}>{error}</ErrorState>}
      {!loading && event && (
        <>
          <DetailSection
            className="mt-6"
            icon={event.kind === 'network_flow' ? NetworkIcon : WarningIcon}
            id="event-content-title"
            title={event.kind === 'network_flow' ? 'Flux réseau' : 'Événement de sécurité'}
          >
            <EventContent event={event} />
          </DetailSection>
          <div className="mt-5 grid items-start gap-5 lg:grid-cols-2">
            <DetailSection
              action={canAnalyze && event.kind === 'network_flow' && event.profile === 'network-flow-v1' && (
                <button
                  className={buttonPrimary}
                  disabled={analysisLoading}
                  onClick={() => void analyzeEvent()}
                  type="button"
                >
                  <ActivityIcon className="h-4 w-4" />
                  {analysisLoading ? 'Analyse en cours…' : 'Analyser'}
                </button>
              )}
              icon={SparkIcon}
              id="event-predictions-title"
              title="Prédictions associées"
            >
              {analysisError && <AnalysisFailureNotice className="mb-4" failure={analysisError} />}
              {predictions.length === 0
                ? <EmptyState icon={SparkIcon} title="Aucune prédiction associée.">{event.kind === 'network_flow' ? 'Le résultat du modèle apparaîtra ici après une analyse.' : 'Seuls les flux réseau peuvent être analysés par le modèle.'}</EmptyState>
                : <ul className="space-y-4">
                  {predictions.map((prediction, index) => (
                    <li className="rounded-xl border border-slate-800 bg-slate-950/50 p-4" key={prediction.id}>
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                        <PredictionResultBadge anomaly={prediction.result.anomaly} />
                        {index === 0 && <p className="text-xs font-semibold uppercase tracking-wide text-cyan-300">Dernière analyse</p>}
                      </div>
                      <ScoreGauge anomaly={prediction.result.anomaly} score={prediction.result.score} threshold={prediction.result.threshold} />
                      <p className="mt-3 text-sm leading-6 text-slate-300">
                        {prediction.result.anomaly
                          ? 'Le score est supérieur au seuil défini par le modèle. Ce résultat ne constitue pas une confirmation d’attaque.'
                          : 'Le score est inférieur ou égal au seuil. Aucun signal d’anomalie n’a été produit par le modèle.'}
                      </p>
                      <p className="mt-2 break-words font-mono text-xs text-slate-400">Score {prediction.result.score} · seuil {prediction.result.threshold}</p>
                      <Link className={`${buttonSecondarySmall} mt-4`} to={`/predictions/${encodeURIComponent(prediction.id)}`}>Consulter la prédiction</Link>
                    </li>
                  ))}
                </ul>}
            </DetailSection>
            <DetailSection icon={TraceIcon} id="event-trace-title" title="Traçabilité">
              <EventTraceability event={event} />
            </DetailSection>
          </div>
        </>
      )}
    </div>
  );
}
