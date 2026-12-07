import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { deletePrediction, fetchPredictions, type PredictionFilters, type PredictionRecord } from './predictionsApi';
import { useAuth } from '../../lib/auth';

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function formatScore(value: number): string {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 6 }).format(value);
}

function displayError(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger les prédictions. Réessaie.';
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
  const listKey = JSON.stringify(filters);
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
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <Link className="text-sm text-cyan-300 underline" to="/">Retour à l’accueil</Link>
        <header className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC · Sprint 3</p>
          <h1 className="mt-2 text-3xl font-semibold">Prédictions</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
            Historique des analyses. Un signal d’anomalie décrit un comportement atypique selon le modèle et ne confirme pas une attaque.
          </p>
        </header>

        <section aria-labelledby="prediction-filters-title" className="mt-7 rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-6">
          <h2 className="text-lg font-semibold" id="prediction-filters-title">Filtres</h2>
          <form className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" key={formRevision} onSubmit={submitFilters}>
            <label className="text-sm" htmlFor="prediction-event-id">Identifiant de l’événement
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" defaultValue={filters.eventId ?? ''} id="prediction-event-id" maxLength={24} minLength={24} name="eventId" pattern="[A-Fa-f0-9]{24}" />
            </label>
            <label className="text-sm" htmlFor="prediction-import-id">Identifiant d’import
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" defaultValue={filters.importId ?? ''} id="prediction-import-id" maxLength={24} minLength={24} name="importId" pattern="[A-Fa-f0-9]{24}" />
            </label>
            <label className="text-sm" htmlFor="prediction-anomaly">Résultat
              <select className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" defaultValue={filters.anomaly ?? ''} id="prediction-anomaly" name="anomaly">
                <option value="">Tous</option><option value="false">Normal</option><option value="true">Signal d’anomalie</option>
              </select>
            </label>
            <label className="text-sm" htmlFor="prediction-from">Après le
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="prediction-from" name="from" type="datetime-local" />
            </label>
            <label className="text-sm" htmlFor="prediction-to">Avant le
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="prediction-to" name="to" type="datetime-local" />
            </label>
            <div className="flex items-end gap-3">
              <button className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-300" type="submit">Appliquer</button>
              <button className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500" onClick={resetFilters} type="button">Effacer</button>
            </div>
          </form>
          {filterError && <p className="mt-3 text-sm text-rose-300" role="alert">{filterError}</p>}
          {successMessage && <p className="mt-3 text-sm text-emerald-300" role="status">{successMessage}</p>}
        </section>

        <section aria-labelledby="prediction-list-title" className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-6">
          <h2 className="text-lg font-semibold" id="prediction-list-title">Historique des prédictions</h2>
          {loading && <p className="mt-4 text-sm text-slate-400" role="status">Chargement des prédictions…</p>}
          {!loading && error && <p className="mt-4 text-sm text-rose-300" role="alert">{error}</p>}
          {!loading && !error && predictions.length === 0 && <p className="mt-4 text-sm text-slate-400">Aucune prédiction ne correspond aux filtres.</p>}
          {!loading && predictions.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[1020px] border-collapse text-left text-sm">
                <thead><tr className="border-b border-slate-800 text-slate-400">
                  <th className="px-3 py-3 font-medium">Événement</th><th className="px-3 py-3 font-medium">Résultat</th>
                  <th className="px-3 py-3 font-medium">Score</th><th className="px-3 py-3 font-medium">Seuil</th>
                  <th className="px-3 py-3 font-medium">Modèle</th><th className="px-3 py-3 font-medium">Version</th>
                  <th className="px-3 py-3 font-medium">Date</th><th className="px-3 py-3 font-medium">Utilisateur</th><th className="px-3 py-3 font-medium">Détail</th>{canDelete && <th className="px-3 py-3 font-medium">Action</th>}
                </tr></thead>
                <tbody>
                  {predictions.map((item) => (
                    <tr className="border-b border-slate-800/80" key={item.id}>
                      <td className="px-3 py-3"><Link className="text-cyan-300 underline" to={`/events?eventId=${encodeURIComponent(item.eventId)}`}>{item.eventId}</Link></td>
                      <td className="px-3 py-3">{item.result.anomaly ? 'Signal d’anomalie' : 'Normal'}</td>
                      <td className="px-3 py-3">{formatScore(item.result.score)}</td>
                      <td className="px-3 py-3">{formatScore(item.result.threshold)}</td>
                      <td className="px-3 py-3">{item.model}</td>
                      <td className="px-3 py-3">{item.modelVersion}</td>
                      <td className="px-3 py-3">{formatDate(item.createdAt)}</td>
                      <td className="px-3 py-3 break-all">{item.triggeredBy}</td>
                      <td className="px-3 py-3"><Link className="text-cyan-300 underline" to={`/predictions/${encodeURIComponent(item.id)}`}>Consulter</Link></td>
                      {canDelete && (
                        <td className="px-3 py-3">
                          <button
                            className="rounded border border-rose-700 px-3 py-1.5 text-xs text-rose-300 hover:border-rose-500 disabled:opacity-50"
                            disabled={deletingId === item.id}
                            onClick={() => void removePrediction(item)}
                            type="button"
                          >
                            {deletingId === item.id ? 'Suppression…' : 'Supprimer'}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {nextCursor && <button className="mt-4 rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500 disabled:opacity-60" disabled={loadingMore} onClick={loadMore} type="button">{loadingMore ? 'Chargement…' : 'Charger plus'}</button>}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
