import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { deletePrediction, fetchPredictions, type PredictionFilters, type PredictionRecord } from './predictionsApi';
import { useAuth } from '../../lib/auth';
import { PageHeader } from '../../components/ui';
import { buttonPrimary, buttonSecondary, iconDangerClass, iconViewClass, inputClass, labelClass, sectionTitleClass, tableClass, tableHeadRowClass, tableRowClass, tableScrollClass, thClass } from '../../components/styles';
import { PredictionResultBadge } from '../../components/badges';
import { EmptyState, ErrorState, LoadingState, Notice } from '../../components/states';
import { DeleteIcon, ShowIcon, SparkIcon } from '../../components/icons';
import { formatDateTime } from '../../lib/format';

function formatScore(value: number): string {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 6 }).format(value);
}

function displayError(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger les prédictions. Réessayez.';
}

function localDateToIso(value: string): string | undefined {
  return value ? new Date(value).toISOString() : undefined;
}

type PredictionListState = { key: string; items: PredictionRecord[]; nextCursor: string | null; error: string };

export default function PredictionsPage() {
  const { user } = useAuth();
  const canDelete = user?.role === 'admin';
  const [searchParams] = useSearchParams();
  const [filters, setFilters] = useState<PredictionFilters>(() => ({
    ...(searchParams.get('eventId') ? { eventId: searchParams.get('eventId')! } : {}),
  }));
  // La liste est rangée avec la clé des filtres qui l'ont produite (même modèle que la page Alertes) :
  // le chargement se déduit d'une clé différente, et une réponse tardive ne peut plus écraser
  // la liste d'autres filtres.
  const [reloadKey, setReloadKey] = useState(0);
  const listKey = JSON.stringify([filters, reloadKey]);
  const filtersApplied = Object.values(filters).some((value) => value !== undefined && value !== '');
  const [list, setList] = useState<PredictionListState | null>(null);
  const [loadingMoreKey, setLoadingMoreKey] = useState<string | null>(null);
  const currentList = list?.key === listKey ? list : null;
  const loading = currentList === null;
  const loadingMore = loadingMoreKey === listKey;
  const predictions = currentList?.items ?? [];
  const nextCursor = currentList?.nextCursor ?? null;
  const error = currentList?.error ?? '';
  const [filterError, setFilterError] = useState('');
  const [formRevision, setFormRevision] = useState(0);
  const [successMessage, setSuccessMessage] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchPredictions(filters)
      .then((page) => {
        if (active) setList({ key: listKey, items: page.items, nextCursor: page.nextCursor, error: '' });
      })
      .catch((requestError: unknown) => {
        if (active) setList({ key: listKey, items: [], nextCursor: null, error: displayError(requestError) });
      });
    return () => { active = false; };
  }, [filters, listKey]);

  function updateList(key: string, update: (current: PredictionListState) => PredictionListState) {
    setList((current) => (current?.key === key ? update(current) : current));
  }

  async function loadMore() {
    if (!currentList || !nextCursor || loadingMore) return;
    const key = listKey;
    updateList(key, (current) => ({ ...current, error: '' }));
    setLoadingMoreKey(key);
    try {
      const page = await fetchPredictions(filters, nextCursor);
      updateList(key, (current) => ({ ...current, items: [...current.items, ...page.items], nextCursor: page.nextCursor }));
    } catch (requestError) {
      updateList(key, (current) => ({ ...current, error: displayError(requestError) }));
    } finally {
      setLoadingMoreKey((current) => (current === key ? null : current));
    }
  }

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilterError('');
    const form = new FormData(event.currentTarget);
    const fromValue = String(form.get('from') ?? '');
    const toValue = String(form.get('to') ?? '');
    if (fromValue && toValue && new Date(fromValue) > new Date(toValue)) {
      setFilterError('La date de début doit précéder la date de fin.');
      return;
    }
    setFilters({
      eventId: String(form.get('eventId') ?? '').trim() || undefined,
      importId: String(form.get('importId') ?? '').trim() || undefined,
      anomaly: form.get('anomaly') ? String(form.get('anomaly')) as PredictionFilters['anomaly'] : undefined,
      from: localDateToIso(fromValue),
      to: localDateToIso(toValue),
    });
    setFormRevision((revision) => revision + 1);
  }

  function resetFilters() {
    setFilterError('');
    setFilters({});
  }

  async function removePrediction(item: PredictionRecord) {
    if (!window.confirm(`Supprimer la prédiction ${item.id} ?`)) return;
    // Le rafraîchissement n'est appliqué qu'à la liste des filtres actifs au moment de la suppression.
    const key = listKey;
    setDeletingId(item.id);
    updateList(key, (current) => ({ ...current, error: '' }));
    setSuccessMessage('');
    try {
      await deletePrediction(item.id);
      updateList(key, (current) => ({ ...current, items: current.items.filter((prediction) => prediction.id !== item.id) }));
      setSuccessMessage('Prédiction supprimée de l’historique.');
      const page = await fetchPredictions(filters);
      updateList(key, (current) => ({ ...current, items: page.items, nextCursor: page.nextCursor }));
    } catch (requestError) {
      const message = requestError instanceof ApiError ? requestError.message : 'Impossible de supprimer la prédiction.';
      updateList(key, (current) => ({ ...current, error: message }));
    } finally {
      setDeletingId(null);
    }
    setFormRevision((revision) => revision + 1);
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        eyebrow="Analyse IA"
        title="Prédictions"
        description={<p>Historique des analyses. Un signal d’anomalie décrit un comportement atypique selon le modèle et ne confirme pas une attaque.</p>}
      />

      <section aria-labelledby="prediction-filters-title" className="mt-7 surface p-5 sm:p-6">
        <h2 className={sectionTitleClass} id="prediction-filters-title">Filtres</h2>
        <form className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" key={formRevision} onSubmit={submitFilters}>
          <label className={labelClass} htmlFor="prediction-event-id">Identifiant de l’événement
            <input className={inputClass} defaultValue={filters.eventId ?? ''} id="prediction-event-id" maxLength={24} minLength={24} name="eventId" pattern="[A-Fa-f0-9]{24}" />
          </label>
          <label className={labelClass} htmlFor="prediction-import-id">Identifiant d’import
            <input className={inputClass} defaultValue={filters.importId ?? ''} id="prediction-import-id" maxLength={24} minLength={24} name="importId" pattern="[A-Fa-f0-9]{24}" />
          </label>
          <label className={labelClass} htmlFor="prediction-anomaly">Résultat
            <select className={inputClass} defaultValue={filters.anomaly ?? ''} id="prediction-anomaly" name="anomaly">
              <option value="">Tous</option><option value="false">Normal</option><option value="true">Signal d’anomalie</option>
            </select>
          </label>
          <label className={labelClass} htmlFor="prediction-from">Après le
            <input className={inputClass} id="prediction-from" name="from" type="datetime-local" />
          </label>
          <label className={labelClass} htmlFor="prediction-to">Avant le
            <input className={inputClass} id="prediction-to" name="to" type="datetime-local" />
          </label>
          <div className="flex items-end gap-3">
            <button className={buttonPrimary} type="submit">Appliquer</button>
            <button className={buttonSecondary} onClick={resetFilters} type="button">Effacer</button>
          </div>
        </form>
        {filterError && <Notice className="mt-4" tone="error">{filterError}</Notice>}
        {successMessage && <Notice className="mt-4" tone="success">{successMessage}</Notice>}
      </section>

      <section aria-labelledby="prediction-list-title" className="mt-6 surface p-5 sm:p-6">
        <h2 className={sectionTitleClass} id="prediction-list-title">Historique des prédictions</h2>
        {loading && <LoadingState className="mt-4">Chargement des prédictions…</LoadingState>}
        {!loading && error && <ErrorState className="mt-4" onRetry={() => setReloadKey((key) => key + 1)}>{error}</ErrorState>}
        {!loading && !error && predictions.length === 0 && (
          <EmptyState className="mt-4" icon={SparkIcon} title="Aucune prédiction ne correspond aux filtres.">
            {filtersApplied
              ? 'Modifiez ou effacez les filtres pour élargir la recherche.'
              : 'Aucune analyse n’a encore été lancée : sélectionnez un flux réseau dans la page Événements puis cliquez sur « Analyser ».'}
          </EmptyState>
        )}
        {!loading && predictions.length > 0 && (
          <div className={`mt-4 ${tableScrollClass}`}>
            <table aria-label="Historique des prédictions" className={`${tableClass} min-w-[1020px]`}>
              <thead><tr className={tableHeadRowClass}>
                <th className={thClass} scope="col">Événement</th><th className={thClass} scope="col">Résultat</th>
                <th className={thClass} scope="col">Score</th><th className={thClass} scope="col">Seuil</th>
                <th className={thClass} scope="col">Modèle</th><th className={thClass} scope="col">Version</th>
                <th className={thClass} scope="col">Date</th><th className={thClass} scope="col">Utilisateur</th><th className={thClass} scope="col">Détail</th>{canDelete && <th className={thClass} scope="col">Action</th>}
              </tr></thead>
              <tbody>
                {predictions.map((item) => (
                  <tr className={tableRowClass} key={item.id}>
                    <td className="px-3 py-3 font-mono text-xs"><Link className="text-cyan-300 underline" to={`/events?eventId=${encodeURIComponent(item.eventId)}`}>{item.eventId}</Link></td>
                    <td className="px-3 py-3"><PredictionResultBadge anomaly={item.result.anomaly} /></td>
                    <td className="px-3 py-3">{formatScore(item.result.score)}</td>
                    <td className="px-3 py-3">{formatScore(item.result.threshold)}</td>
                    <td className="px-3 py-3">{item.model}</td>
                    <td className="px-3 py-3">{item.modelVersion}</td>
                    <td className="whitespace-nowrap px-3 py-3">{formatDateTime(item.createdAt)}</td>
                    <td className="px-3 py-3 font-mono text-xs break-all">{item.triggeredBy}</td>
                    <td className="px-3 py-3"><Link aria-label="Consulter" className={iconViewClass} title="Consulter" to={`/predictions/${encodeURIComponent(item.id)}`}><ShowIcon className="h-4 w-4" /></Link></td>
                    {canDelete && (
                      <td className="px-3 py-3">
                        <button
                          aria-label={deletingId === item.id ? 'Suppression…' : 'Supprimer'}
                          className={iconDangerClass}
                          disabled={deletingId === item.id}
                          onClick={() => void removePrediction(item)}
                          title="Supprimer"
                          type="button"
                        >
                          {deletingId === item.id
                            ? <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-rose-300/30 border-t-rose-300" />
                            : <DeleteIcon className="h-4 w-4" />}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {nextCursor && <button className={`${buttonSecondary} mt-4`} disabled={loadingMore} onClick={loadMore} type="button">{loadingMore ? 'Chargement…' : 'Charger plus'}</button>}
          </div>
        )}
      </section>
    </div>
  );
}
