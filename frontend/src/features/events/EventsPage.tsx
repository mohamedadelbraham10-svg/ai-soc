import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../App';
import { createPrediction, fetchPredictions, type PredictionRecord } from '../predictions/predictionsApi';
import { fetchEvent, fetchEvents, type EventFilters, type EventRecord } from './eventsApi';

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function formatEndpoint(endpoint?: EventRecord['source']): string {
  if (!endpoint) return '—';
  return endpoint.port === undefined ? endpoint.ip : `${endpoint.ip}:${endpoint.port}`;
}

function localDateToIso(value: string): string | undefined {
  return value ? new Date(value).toISOString() : undefined;
}

function displayError(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger les événements. Réessaie.';
}

export default function EventsPage() {
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const canAnalyze = user?.role === 'admin' || user?.role === 'analyst';
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [filters, setFilters] = useState<EventFilters>({});
  const [draftFilters, setDraftFilters] = useState<EventFilters>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [filterError, setFilterError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<EventRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [associatedPredictions, setAssociatedPredictions] = useState<PredictionRecord[]>([]);
  const [associatedLoading, setAssociatedLoading] = useState(false);
  const [associatedError, setAssociatedError] = useState('');

  useEffect(() => {
    const eventId = searchParams.get('eventId');
    if (eventId && /^[a-f\d]{24}$/i.test(eventId)) setSelectedId(eventId);
  }, [searchParams]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setEvents([]);
    setNextCursor(null);
    fetchEvents(filters)
      .then((page) => {
        if (!active) return;
        setEvents(page.events);
        setNextCursor(page.nextCursor);
      })
      .catch((requestError: unknown) => {
        if (active) setError(displayError(requestError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [filters]);

  useEffect(() => {
    if (!selectedId) {
      setSelectedEvent(null);
      setDetailError('');
      return;
    }

    let active = true;
    setDetailLoading(true);
    setSelectedEvent(null);
    setDetailError('');
    setAnalysisError('');
    fetchEvent(selectedId)
      .then((event) => { if (active) setSelectedEvent(event); })
      .catch((requestError: unknown) => { if (active) setDetailError(displayError(requestError)); })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setAssociatedPredictions([]);
      setAssociatedError('');
      setAssociatedLoading(false);
      return;
    }

    let active = true;
    setAssociatedPredictions([]);
    setAssociatedError('');
    setAssociatedLoading(true);
    fetchPredictions({ eventId: selectedId })
      .then((page) => { if (active) setAssociatedPredictions(page.items); })
      .catch((requestError: unknown) => { if (active) setAssociatedError(displayError(requestError)); })
      .finally(() => { if (active) setAssociatedLoading(false); });
    return () => { active = false; };
  }, [selectedId]);

  async function analyzeSelectedEvent() {
    if (!selectedEvent || !canAnalyze || analysisLoading) return;
    setAnalysisError('');
    setAnalysisLoading(true);
    try {
      const created = await createPrediction(selectedEvent.id);
      setAssociatedPredictions((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      setAssociatedError('');
      try {
        const page = await fetchPredictions({ eventId: selectedEvent.id });
        setAssociatedPredictions(page.items);
      } catch {
        setAssociatedError('Analyse enregistrée, mais impossible de rafraîchir la liste des prédictions.');
      }
    } catch (requestError) {
      setAnalysisError(displayError(requestError));
    } finally {
      setAnalysisLoading(false);
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setError('');
    setLoadingMore(true);
    try {
      const page = await fetchEvents(filters, nextCursor);
      setEvents((current) => [...current, ...page.events]);
      setNextCursor(page.nextCursor);
    } catch (requestError) {
      setError(displayError(requestError));
    } finally {
      setLoadingMore(false);
    }
  }

  function updateTextFilter(field: 'importId' | 'eventType' | 'sourceIp' | 'destinationIp' | 'from' | 'to', value: string) {
    setDraftFilters((current) => ({ ...current, [field]: value || undefined }));
  }

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilterError('');
    const fromValue = draftFilters.from ?? '';
    const toValue = draftFilters.to ?? '';
    if (fromValue && toValue && new Date(fromValue) > new Date(toValue)) {
      setFilterError('La date de début doit précéder la date de fin.');
      return;
    }
    const values: EventFilters = {
      profile: draftFilters.profile,
      kind: draftFilters.kind,
      importId: draftFilters.importId?.trim() || undefined,
      protocol: draftFilters.protocol,
      severity: draftFilters.severity,
      eventType: draftFilters.eventType?.trim() || undefined,
      sourceIp: draftFilters.sourceIp?.trim() || undefined,
      destinationIp: draftFilters.destinationIp?.trim() || undefined,
      from: localDateToIso(fromValue),
      to: localDateToIso(toValue),
    };
    setSelectedId(null);
    setFilters(values);
  }

  function resetFilters() {
    setFilterError('');
    setSelectedId(null);
    setDraftFilters({});
    setFilters({});
  }

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <Link className="text-sm text-cyan-300 underline" to="/">Retour à l’accueil</Link>
        <header className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC · Sprint 3</p>
          <h1 className="mt-2 text-3xl font-semibold">Événements</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
            Consultez les événements importés et filtrez leur historique. Les données restent en lecture seule.
          </p>
        </header>

        <section aria-labelledby="event-filters-title" className="mt-7 rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-6">
          <h2 className="text-lg font-semibold" id="event-filters-title">Filtres</h2>
          <form className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={submitFilters}>
            <label className="text-sm" htmlFor="event-profile">Profil
              <select className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" value={draftFilters.profile ?? ''} id="event-profile" name="profile" onChange={(event) => setDraftFilters((current) => ({ ...current, profile: event.target.value ? event.target.value as EventFilters['profile'] : undefined }))}>
                <option value="">Tous</option><option value="network-flow-v1">network-flow-v1</option><option value="security-event-v1">security-event-v1</option>
              </select>
            </label>
            <label className="text-sm" htmlFor="event-kind">Type
              <select className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" value={draftFilters.kind ?? ''} id="event-kind" name="kind" onChange={(event) => setDraftFilters((current) => ({ ...current, kind: event.target.value ? event.target.value as EventFilters['kind'] : undefined }))}>
                <option value="">Tous</option><option value="network_flow">Flux réseau</option><option value="security_event">Événement de sécurité</option>
              </select>
            </label>
            <label className="text-sm" htmlFor="event-import-id">Identifiant d’import
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="event-import-id" maxLength={24} minLength={24} name="importId" pattern="[A-Fa-f0-9]{24}" value={draftFilters.importId ?? ''} onChange={(event) => updateTextFilter('importId', event.target.value)} />
            </label>
            <label className="text-sm" htmlFor="event-protocol">Protocole
              <select className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" value={draftFilters.protocol ?? ''} id="event-protocol" name="protocol" onChange={(event) => setDraftFilters((current) => ({ ...current, protocol: event.target.value ? event.target.value as EventFilters['protocol'] : undefined }))}>
                <option value="">Tous</option><option value="tcp">TCP</option><option value="udp">UDP</option><option value="icmp">ICMP</option><option value="icmpv6">ICMPv6</option><option value="other">Autre</option>
              </select>
            </label>
            <label className="text-sm" htmlFor="event-severity">Sévérité
              <select className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" value={draftFilters.severity ?? ''} id="event-severity" name="severity" onChange={(event) => setDraftFilters((current) => ({ ...current, severity: event.target.value ? event.target.value as EventFilters['severity'] : undefined }))}>
                <option value="">Toutes</option><option value="info">Info</option><option value="low">Faible</option><option value="medium">Moyenne</option><option value="high">Élevée</option><option value="critical">Critique</option>
              </select>
            </label>
            <label className="text-sm" htmlFor="event-type">Type d’événement
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="event-type" maxLength={100} name="eventType" value={draftFilters.eventType ?? ''} onChange={(event) => updateTextFilter('eventType', event.target.value)} />
            </label>
            <label className="text-sm" htmlFor="event-source-ip">IP source
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="event-source-ip" maxLength={45} name="sourceIp" value={draftFilters.sourceIp ?? ''} onChange={(event) => updateTextFilter('sourceIp', event.target.value)} />
            </label>
            <label className="text-sm" htmlFor="event-destination-ip">IP destination
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="event-destination-ip" maxLength={45} name="destinationIp" value={draftFilters.destinationIp ?? ''} onChange={(event) => updateTextFilter('destinationIp', event.target.value)} />
            </label>
            <label className="text-sm" htmlFor="event-from">Après le
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="event-from" name="from" type="datetime-local" value={draftFilters.from ?? ''} onChange={(event) => updateTextFilter('from', event.target.value)} />
            </label>
            <label className="text-sm" htmlFor="event-to">Avant le
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" id="event-to" name="to" type="datetime-local" value={draftFilters.to ?? ''} onChange={(event) => updateTextFilter('to', event.target.value)} />
            </label>
            <div className="flex items-end gap-3 sm:col-span-2 lg:col-span-4">
              <button className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-300" type="submit">Appliquer</button>
              <button className="rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500" onClick={resetFilters} type="button">Effacer</button>
            </div>
          </form>
          {filterError && <p className="mt-3 text-sm text-rose-300" role="alert">{filterError}</p>}
        </section>

        <section aria-labelledby="event-list-title" className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-6">
          <h2 className="text-lg font-semibold" id="event-list-title">Historique des événements</h2>
          {loading && <p className="mt-4 text-sm text-slate-400" role="status">Chargement des événements…</p>}
          {!loading && error && <p className="mt-4 text-sm text-rose-300" role="alert">{error}</p>}
          {!loading && !error && events.length === 0 && <p className="mt-4 text-sm text-slate-400">Aucun événement ne correspond aux filtres.</p>}
          {!loading && events.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left text-sm">
                <thead><tr className="border-b border-slate-800 text-slate-400"><th className="px-3 py-3 font-medium">Date observée</th><th className="px-3 py-3 font-medium">Profil</th><th className="px-3 py-3 font-medium">Événement</th><th className="px-3 py-3 font-medium">Source</th><th className="px-3 py-3 font-medium">Destination</th><th className="px-3 py-3 font-medium">Protocole</th><th className="px-3 py-3 font-medium">Sévérité / flux</th><th className="px-3 py-3 font-medium">Détail</th></tr></thead>
                <tbody>
                  {events.map((item) => (
                    <tr className="border-b border-slate-800/80" key={item.id}>
                      <td className="px-3 py-3">{formatDate(item.observedAt)}</td>
                      <td className="px-3 py-3"><span className="text-cyan-200">{item.profile}</span></td>
                      <td className="px-3 py-3">{item.event?.type ?? item.kind}</td>
                      <td className="px-3 py-3">{formatEndpoint(item.source)}</td>
                      <td className="px-3 py-3">{formatEndpoint(item.destination)}</td>
                      <td className="px-3 py-3">{item.protocol?.toUpperCase() ?? '—'}</td>
                      <td className="px-3 py-3">{item.event?.severity ?? (item.flow ? `${item.flow.bytes ?? '—'} octets` : '—')}</td>
                      <td className="px-3 py-3"><button className="text-cyan-300 underline underline-offset-4" onClick={() => setSelectedId(item.id)} type="button">Consulter</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {nextCursor && <button className="mt-4 rounded-lg border border-slate-700 px-4 py-2 text-sm hover:border-slate-500 disabled:opacity-60" disabled={loadingMore} onClick={loadMore} type="button">{loadingMore ? 'Chargement…' : 'Charger plus'}</button>}
            </div>
          )}
        </section>

        {selectedId && (
          <section aria-labelledby="event-detail-title" className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <h2 className="text-lg font-semibold" id="event-detail-title">Détail de l’événement</h2>
              <button aria-label="Fermer le détail" className="text-sm text-cyan-300 underline" onClick={() => setSelectedId(null)} type="button">Fermer</button>
            </div>
            {detailLoading && <p className="mt-4 text-sm text-slate-400" role="status">Chargement du détail…</p>}
            {detailError && <p className="mt-4 text-sm text-rose-300" role="alert">{detailError}</p>}
            {selectedEvent && <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-slate-400">Identifiant</dt><dd className="mt-1 break-all">{selectedEvent.id}</dd></div>
              <div><dt className="text-slate-400">Import</dt><dd className="mt-1 break-all">{selectedEvent.importId}</dd></div>
              <div><dt className="text-slate-400">Enregistrement</dt><dd className="mt-1">{selectedEvent.recordNumber}</dd></div>
              <div><dt className="text-slate-400">Type</dt><dd className="mt-1">{selectedEvent.kind}</dd></div>
              <div><dt className="text-slate-400">Observé le</dt><dd className="mt-1">{formatDate(selectedEvent.observedAt)}</dd></div>
              <div><dt className="text-slate-400">Reçu le</dt><dd className="mt-1">{formatDate(selectedEvent.ingestedAt)}</dd></div>
              {selectedEvent.flow && <div><dt className="text-slate-400">Flux</dt><dd className="mt-1">{selectedEvent.flow.bytes ?? '—'} octets · {selectedEvent.flow.packets ?? '—'} paquets · {selectedEvent.flow.durationMs ?? '—'} ms</dd></div>}
              {selectedEvent.event && <div><dt className="text-slate-400">Événement</dt><dd className="mt-1">{selectedEvent.event.type ?? '—'} · {selectedEvent.event.severity ?? '—'}{selectedEvent.event.action ? ` · ${selectedEvent.event.action}` : ''}</dd></div>}
              {selectedEvent.event?.message && <div className="sm:col-span-2"><dt className="text-slate-400">Message</dt><dd className="mt-1 whitespace-pre-wrap break-words">{selectedEvent.event.message}</dd></div>}
            </dl>}
            {selectedEvent && selectedEvent.kind === 'network_flow' && selectedEvent.profile === 'network-flow-v1' && (
              <div className="mt-5 border-t border-slate-800 pt-4">
                {canAnalyze && <button
                  className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-300 disabled:cursor-wait disabled:opacity-60"
                  disabled={analysisLoading}
                  onClick={analyzeSelectedEvent}
                  type="button"
                >{analysisLoading ? 'Analyse en cours…' : 'Analyser'}</button>}
                {analysisError && <p className="mt-3 text-sm text-rose-300" role="alert">{analysisError}</p>}
              </div>
            )}
            {selectedEvent && <section aria-labelledby="associated-predictions-title" className="mt-5 border-t border-slate-800 pt-4">
              <h3 className="font-semibold" id="associated-predictions-title">Analyses associées</h3>
              {associatedLoading && <p className="mt-3 text-sm text-slate-400" role="status">Chargement des prédictions…</p>}
              {associatedError && <p className="mt-3 text-sm text-rose-300" role="alert">{associatedError}</p>}
              {!associatedLoading && !associatedError && associatedPredictions.length === 0 && <p className="mt-3 text-sm text-slate-400">Aucune prédiction enregistrée pour cet événement.</p>}
              {associatedPredictions.length > 0 && <ul className="mt-3 space-y-3">
                {associatedPredictions.map((prediction, index) => <li className="rounded-lg border border-slate-800 bg-slate-950 p-4" key={prediction.id}>
                  {index === 0 && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-300">Dernière analyse</p>}
                  <p className="font-semibold">{prediction.result.anomaly ? 'Signal d’anomalie' : 'Normal'}</p>
                  <p className="mt-1 text-sm text-slate-300">Score {prediction.result.score} · seuil {prediction.result.threshold}</p>
                  <p className="mt-1 text-sm text-slate-300">{prediction.model} · {prediction.modelVersion} · {formatDate(prediction.createdAt)}</p>
                  {prediction.result.anomaly
                    ? <p className="mt-2 text-sm text-slate-400">Le score est supérieur au seuil défini par le modèle. L’événement est considéré comme atypique. Ce résultat ne constitue pas une confirmation d’attaque.</p>
                    : <p className="mt-2 text-sm text-slate-400">Le score est inférieur ou égal au seuil. Aucun signal d’anomalie n’a été produit par le modèle.</p>}
                  <Link className="mt-2 inline-block text-sm text-cyan-300 underline" to={`/predictions/${encodeURIComponent(prediction.id)}`}>Consulter la prédiction</Link>
                </li>)}
              </ul>}
              <Link className="mt-4 inline-block text-sm text-cyan-300 underline" to={`/predictions?eventId=${encodeURIComponent(selectedEvent.id)}`}>
                Voir toutes les prédictions de cet événement
              </Link>
            </section>}
          </section>
        )}
      </div>
    </main>
  );
}
