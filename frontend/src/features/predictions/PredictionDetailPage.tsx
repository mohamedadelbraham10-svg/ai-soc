import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { sectionTitleClass } from '../../components/styles';
import { fetchPrediction, type PredictionRecord } from './predictionsApi';
import { PageHeader } from '../../components/ui';
import { ErrorState, LoadingState } from '../../components/states';
import { formatDateTimePrecise } from '../../lib/format';

function displayError(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger cette prédiction.';
}

export default function PredictionDetailPage() {
  const { predictionId } = useParams();
  // Le résultat est rangé avec l'identifiant qui l'a produit : changer d'identifiant affiche
  // le chargement sans remise à zéro synchrone, et une réponse tardive est ignorée.
  const [loaded, setLoaded] = useState<{ id: string; prediction: PredictionRecord | null; error: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const current = predictionId && loaded?.id === predictionId ? loaded : null;
  const loading = Boolean(predictionId) && current === null;
  const prediction = current?.prediction ?? null;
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

  function retryLoad() {
    setLoaded(null);
    setReloadKey((key) => key + 1);
  }

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        eyebrow="Analyse IA"
        title="Détail de la prédiction"
        back={{ to: '/predictions', label: 'Retour aux prédictions' }}
      />
      {loading && <LoadingState className="mt-6">Chargement de la prédiction…</LoadingState>}
      {!loading && error && <ErrorState className="mt-6" onRetry={predictionId ? retryLoad : undefined}>{error}</ErrorState>}
      {!loading && prediction && (
        <section aria-label="Résultat de l’analyse" className="mt-6 surface p-5 sm:p-6">
          <h2 className={`${sectionTitleClass} ${prediction.result.anomaly ? 'text-amber-200' : ''}`}>{prediction.result.anomaly ? 'Signal d’anomalie' : 'Normal'}</h2>
          <p className="mt-2 text-sm leading-6 text-slate-300">
            {prediction.result.anomaly
              ? 'Le score est supérieur au seuil défini par le modèle. L’événement est considéré comme atypique par le modèle. Ce résultat ne constitue pas une confirmation d’attaque.'
              : 'Le score est inférieur ou égal au seuil. Aucun signal d’anomalie n’a été produit par le modèle.'}
          </p>
          <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
            <div><dt className="text-slate-400">Événement</dt><dd className="mt-1 break-all"><Link className="text-cyan-300 underline" to={`/events?eventId=${encodeURIComponent(prediction.eventId)}`}>{prediction.eventId}</Link></dd></div>
            <div><dt className="text-slate-400">Score</dt><dd className="mt-1">{prediction.result.score}</dd></div>
            <div><dt className="text-slate-400">Seuil</dt><dd className="mt-1">{prediction.result.threshold}</dd></div>
            <div><dt className="text-slate-400">Modèle</dt><dd className="mt-1">{prediction.model} · {prediction.modelVersion}</dd></div>
            <div><dt className="text-slate-400">Prétraitement</dt><dd className="mt-1">{prediction.preprocessingVersion}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-400">Empreinte SHA-256 du modèle</dt><dd className="mt-1 break-all font-mono text-xs">{prediction.modelSha256 ?? 'Non enregistrée (prédiction antérieure à la Mission 25B)'}</dd></div>
            <div><dt className="text-slate-400">Analysé le</dt><dd className="mt-1">{formatDateTimePrecise(prediction.createdAt)}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-400">Utilisateur initiateur</dt><dd className="mt-1 break-all">{prediction.triggeredBy}</dd></div>
          </dl>
        </section>
      )}
    </div>
  );
}
