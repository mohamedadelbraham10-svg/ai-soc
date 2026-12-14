import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { DetailSection, Field, FieldList, ScoreGauge } from '../../components/details';
import { CheckIcon, NetworkIcon, SparkIcon, TraceIcon, WarningIcon } from '../../components/icons';
import { buttonSecondary } from '../../components/styles';
import { EventContent } from '../events/EventFacts';
import { fetchEvent, type EventRecord } from '../events/eventsApi';
import { fetchPrediction, type PredictionRecord } from './predictionsApi';
import { PageHeader } from '../../components/ui';
import { ErrorState, LoadingState } from '../../components/states';
import { formatDateTimePrecise } from '../../lib/format';

function displayError(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger cette prédiction.';
}

export default function PredictionDetailPage() {
  const { predictionId } = useParams();
  const { user } = useAuth();
  // Le résultat est rangé avec l'identifiant qui l'a produit : changer d'identifiant affiche
  // le chargement sans remise à zéro synchrone, et une réponse tardive est ignorée.
  const [loaded, setLoaded] = useState<{ id: string; prediction: PredictionRecord | null; error: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const current = predictionId && loaded?.id === predictionId ? loaded : null;
  const loading = Boolean(predictionId) && current === null;
  const prediction = current?.prediction ?? null;
  // Flux analysé : complément facultatif, rangé avec l'identifiant d'événement qui l'a produit.
  const [loadedEvent, setLoadedEvent] = useState<{ id: string; event: EventRecord | null } | null>(null);
  const eventId = prediction?.eventId;
  const eventLoaded = loadedEvent !== null && loadedEvent.id === eventId;
  const error = predictionId ? current?.error ?? '' : 'Identifiant de prédiction manquant.';

  useEffect(() => {
    if (!predictionId) return;
    let active = true;
    fetchPrediction(predictionId)
      .then((item) => { if (active) setLoaded({ id: predictionId, prediction: item, error: '' }); })
      .catch((requestError: unknown) => {
        if (active) setLoaded({ id: predictionId, prediction: null, error: displayError(requestError) });
      });
    return () => { active = false; };
  }, [predictionId, reloadKey]);

  useEffect(() => {
    if (!eventId) return;
    let active = true;
    fetchEvent(eventId)
      .then((event) => { if (active) setLoadedEvent({ id: eventId, event }); })
      .catch(() => { if (active) setLoadedEvent({ id: eventId, event: null }); });
    return () => { active = false; };
  }, [eventId]);

  function retryLoad() {
    setLoaded(null);
    setReloadKey((key) => key + 1);
  }

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow="Analyse IA"
        title="Détail de la prédiction"
        back={{ to: '/predictions', label: 'Retour aux prédictions' }}
        description={prediction && <p>Analyse du {formatDateTimePrecise(prediction.createdAt)}</p>}
        actions={prediction && <Link className={buttonSecondary} to={`/events/${encodeURIComponent(prediction.eventId)}`}>Ouvrir l’événement</Link>}
      />
      {loading && <LoadingState className="mt-6">Chargement de la prédiction…</LoadingState>}
      {!loading && error && <ErrorState className="mt-6" onRetry={predictionId ? retryLoad : undefined}>{error}</ErrorState>}
      {!loading && prediction && (
        <div className="mt-6 space-y-5">
          <section aria-labelledby="prediction-result-title" className={`surface p-5 sm:p-6 ${prediction.result.anomaly ? 'border-l-4 border-l-amber-400/80' : 'border-l-4 border-l-emerald-400/80'}`}>
            <div className="grid gap-6 lg:grid-cols-2 lg:items-center">
              <div className="flex items-start gap-4">
                <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-xl ring-1 ring-inset ${prediction.result.anomaly ? 'bg-amber-400/10 text-amber-300 ring-amber-400/30' : 'bg-emerald-400/10 text-emerald-300 ring-emerald-400/30'}`}>
                  {prediction.result.anomaly ? <WarningIcon className="h-6 w-6" /> : <CheckIcon className="h-6 w-6" />}
                </span>
                <div>
                  <h2 className="text-xl font-semibold text-white" id="prediction-result-title">{prediction.result.anomaly ? 'Signal d’anomalie' : 'Normal'}</h2>
                  <p className="mt-2 text-sm leading-6 text-slate-300">
                    {prediction.result.anomaly
                      ? 'Le score est supérieur au seuil défini par le modèle. L’événement est considéré comme atypique par le modèle. Ce résultat ne constitue pas une confirmation d’attaque.'
                      : 'Le score est inférieur ou égal au seuil. Aucun signal d’anomalie n’a été produit par le modèle.'}
                  </p>
                </div>
              </div>
              <ScoreGauge anomaly={prediction.result.anomaly} score={prediction.result.score} threshold={prediction.result.threshold} />
            </div>
          </section>

          <DetailSection icon={NetworkIcon} id="prediction-flow-title" title="Flux analysé">
            {loadedEvent?.event && eventLoaded
              ? <EventContent event={loadedEvent.event} />
              : <p className="text-sm text-slate-400">{eventLoaded ? 'Les données de l’événement ne sont pas disponibles.' : 'Chargement du flux…'}</p>}
          </DetailSection>

          <div className="grid gap-5 lg:grid-cols-2">
            <DetailSection icon={SparkIcon} id="prediction-model-title" title="Modèle">
              <FieldList>
                <Field label="Modèle">{prediction.model} · {prediction.modelVersion}</Field>
                <Field label="Prétraitement">{prediction.preprocessingVersion}</Field>
                <Field label="Score exact"><span className="font-mono text-xs">{prediction.result.score}</span></Field>
                <Field label="Seuil exact"><span className="font-mono text-xs">{prediction.result.threshold}</span></Field>
                <Field copy={prediction.modelSha256 ?? undefined} label="Empreinte SHA-256"><span className={prediction.modelSha256 ? 'break-all font-mono text-xs' : ''}>{prediction.modelSha256 ?? 'Non enregistrée (prédiction antérieure à la Mission 25B)'}</span></Field>
              </FieldList>
            </DetailSection>
            <DetailSection icon={TraceIcon} id="prediction-trace-title" title="Traçabilité">
              <FieldList>
                <Field label="Analysé le">{formatDateTimePrecise(prediction.createdAt)}</Field>
                {user?.id === prediction.triggeredBy && <Field label="Lancée par">{user.displayName} (vous)</Field>}
                <Field copy={prediction.triggeredBy} label="Compte initiateur"><span className="break-all font-mono text-xs">{prediction.triggeredBy}</span></Field>
                <Field copy={prediction.id} label="Prédiction"><span className="break-all font-mono text-xs">{prediction.id}</span></Field>
                <Field copy={prediction.eventId} label="Événement"><Link className="break-all font-mono text-xs text-cyan-300 underline underline-offset-4" to={`/events?eventId=${encodeURIComponent(prediction.eventId)}`}>{prediction.eventId}</Link></Field>
                <Field copy={prediction.importId} label="Import"><span className="break-all font-mono text-xs">{prediction.importId}</span></Field>
              </FieldList>
            </DetailSection>
          </div>
        </div>
      )}
    </div>
  );
}
