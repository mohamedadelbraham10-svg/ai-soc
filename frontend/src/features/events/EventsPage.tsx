import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { createPrediction, fetchPredictions, type PredictionRecord } from '../predictions/predictionsApi';
import { fetchEvent, fetchEvents, type EventFilters, type EventRecord } from './eventsApi';
import { PageHeader } from '../../components/ui';
import { buttonPrimary, buttonSecondary, inputClass, labelClass, sectionTitleClass, tableClass, tableHeadRowClass, tableRowClass, tableScrollClass, thClass } from '../../components/styles';
import { EmptyState, ErrorState, LoadingState, Notice } from '../../components/states';
import { ActivityIcon } from '../../components/icons';
import { AnalysisFailureNotice } from '../predictions/AnalysisFailure';
import { analysisFailureFrom, type AnalysisFailureInfo } from '../predictions/analysisFailureInfo';
import { PredictionResultBadge, SeverityBadge } from '../../components/badges';
import { severityLabels } from '../../lib/labels';
import { formatDateTime, formatDateTimePrecise, formatInteger } from '../../lib/format';

function formatEndpoint(endpoint?: EventRecord['source']): string {
  if (!endpoint) return '—';
  return endpoint.port === undefined ? endpoint.ip : `${endpoint.ip}:${endpoint.port}`;
}

function localDateToIso(value: string): string | undefined {
  return value ? new Date(value).toISOString() : undefined;
}

function displayError(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger les événements. Réessayez.';
}

function eventIdFromUrl(value: string | null): string | null {
  return value && /^[a-f\d]{24}$/i.test(value) ? value : null;
}

// Chaque résultat asynchrone est rangé avec la clé (filtres ou identifiant) qui l'a produit.
// L'état « chargement » se déduit d'une clé différente de la clé courante : aucune remise à zéro
// synchrone dans les effets, et une réponse arrivée après un changement de filtre ou de sélection
// ne peut plus écraser l'affichage courant (même modèle que la page Alertes).
type EventListState = { key: string; events: EventRecord[]; nextCursor: string | null; error: string };
type EventDetailState = { eventId: string; event: EventRecord | null; error: string };
type AssociatedState = { eventId: string; items: PredictionRecord[]; error: string };

export default function EventsPage() {
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const canAnalyze = user?.role === 'admin' || user?.role === 'analyst';
  const [filters, setFilters] = useState<EventFilters>({});
  const [draftFilters, setDraftFilters] = useState<EventFilters>({});
  const [filterError, setFilterError] = useState('');
  const urlEventId = eventIdFromUrl(searchParams.get('eventId'));
  const [seenUrlEventId, setSeenUrlEventId] = useState(urlEventId);
  const [selectedId, setSelectedId] = useState<string | null>(urlEventId);
  const selectedIdRef = useRef(selectedId);

  // Un nouveau lien « /events?eventId=… » sélectionne l'événement, sans effet intermédiaire.
  if (urlEventId !== seenUrlEventId) {
    setSeenUrlEventId(urlEventId);
    if (urlEventId) setSelectedId(urlEventId);
  }

  const [reloadKey, setReloadKey] = useState(0);
  const listKey = JSON.stringify([filters, reloadKey]);
  const filtersApplied = Object.values(filters).some((value) => value !== undefined && value !== '');
  const [list, setList] = useState<EventListState | null>(null);
  const [loadingMoreKey, setLoadingMoreKey] = useState<string | null>(null);
  const currentList = list?.key === listKey ? list : null;
  const loading = currentList === null;
  const loadingMore = loadingMoreKey === listKey;
  const events = currentList?.events ?? [];
  const nextCursor = currentList?.nextCursor ?? null;
  const error = currentList?.error ?? '';

  const [detail, setDetail] = useState<EventDetailState | null>(null);
  const currentDetail = selectedId !== null && detail?.eventId === selectedId ? detail : null;
  const detailLoading = selectedId !== null && currentDetail === null;
  const selectedEvent = currentDetail?.event ?? null;
  const detailError = currentDetail?.error ?? '';

  const [associated, setAssociated] = useState<AssociatedState | null>(null);
  const currentAssociated = selectedId !== null && associated?.eventId === selectedId ? associated : null;
  const associatedLoading = selectedId !== null && currentAssociated === null;
  const associatedPredictions = currentAssociated?.items ?? [];
  const associatedError = currentAssociated?.error ?? '';

  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [analysisFailure, setAnalysisFailure] = useState<({ eventId: string } & AnalysisFailureInfo) | null>(null);
  const analysisLoading = selectedId !== null && analyzingId === selectedId;
  const analysisError = analysisFailure && analysisFailure.eventId === selectedId ? analysisFailure : null;

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    let active = true;
    fetchEvents(filters)
      .then((page) => {
        if (active) setList({ key: listKey, events: page.events, nextCursor: page.nextCursor, error: '' });
      })
      .catch((requestError: unknown) => {
        if (active) setList({ key: listKey, events: [], nextCursor: null, error: displayError(requestError) });
      });
    return () => { active = false; };
  }, [filters, listKey]);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    fetchEvent(selectedId)
      .then((event) => { if (active) setDetail({ eventId: selectedId, event, error: '' }); })
      .catch((requestError: unknown) => {
        if (active) setDetail({ eventId: selectedId, event: null, error: displayError(requestError) });
      });
    return () => { active = false; };
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    fetchPredictions({ eventId: selectedId })
      .then((page) => { if (active) setAssociated({ eventId: selectedId, items: page.items, error: '' }); })
      .catch((requestError: unknown) => {
        if (active) setAssociated({ eventId: selectedId, items: [], error: displayError(requestError) });
      });
    return () => { active = false; };
  }, [selectedId]);

  async function analyzeSelectedEvent() {
    if (!selectedEvent || !canAnalyze || analysisLoading) return;
    const eventId = selectedEvent.id;
    // Les résultats ne sont affichés que si l'événement analysé est toujours celui sélectionné.
    const stillSelected = () => selectedIdRef.current === eventId;
    setAnalysisFailure(null);
    setAnalyzingId(eventId);
    try {
      const created = await createPrediction(eventId);
      if (stillSelected()) {
        setAssociated((current) => ({
          eventId,
          items: [created, ...(current?.eventId === eventId ? current.items : []).filter((item) => item.id !== created.id)],
          error: '',
        }));
      }
      try {
        const page = await fetchPredictions({ eventId });
        if (stillSelected()) setAssociated({ eventId, items: page.items, error: '' });
      } catch {
        if (stillSelected()) {
          setAssociated((current) => ({
            eventId,
            items: current?.eventId === eventId ? current.items : [created],
            error: 'Analyse enregistrée, mais impossible de rafraîchir la liste des prédictions.',
          }));
        }
      }
    } catch (requestError) {
      setAnalysisFailure({ eventId, ...analysisFailureFrom(requestError, displayError(requestError)) });
    } finally {
      setAnalyzingId((current) => (current === eventId ? null : current));
    }
  }

  async function loadMore() {
    if (!currentList || !nextCursor || loadingMore) return;
    // Une page suivante n'est ajoutée qu'à la liste des filtres qui l'ont demandée.
    const key = listKey;
    setList((current) => (current?.key === key ? { ...current, error: '' } : current));
    setLoadingMoreKey(key);
    try {
      const page = await fetchEvents(filters, nextCursor);
      setList((current) => (current?.key === key
        ? { ...current, events: [...current.events, ...page.events], nextCursor: page.nextCursor }
        : current));
    } catch (requestError) {
      setList((current) => (current?.key === key ? { ...current, error: displayError(requestError) } : current));
    } finally {
      setLoadingMoreKey((current) => (current === key ? null : current));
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
    <div className="mx-auto max-w-6xl">
      <PageHeader
        eyebrow="Investigation"
        title="Événements"
        description={<p>Consultez les événements importés et filtrez leur historique. Les données restent en lecture seule.</p>}
      />

      <section aria-labelledby="event-filters-title" className="mt-7 surface p-5 sm:p-6">
        <h2 className={sectionTitleClass} id="event-filters-title">Filtres</h2>
        <form className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={submitFilters}>
          <label className={labelClass} htmlFor="event-profile">Profil
            <select className={inputClass} value={draftFilters.profile ?? ''} id="event-profile" name="profile" onChange={(event) => setDraftFilters((current) => ({ ...current, profile: event.target.value ? event.target.value as EventFilters['profile'] : undefined }))}>
              <option value="">Tous</option><option value="network-flow-v1">network-flow-v1</option><option value="security-event-v1">security-event-v1</option>
            </select>
          </label>
          <label className={labelClass} htmlFor="event-kind">Type
            <select className={inputClass} value={draftFilters.kind ?? ''} id="event-kind" name="kind" onChange={(event) => setDraftFilters((current) => ({ ...current, kind: event.target.value ? event.target.value as EventFilters['kind'] : undefined }))}>
              <option value="">Tous</option><option value="network_flow">Flux réseau</option><option value="security_event">Événement de sécurité</option>
            </select>
          </label>
          <label className={labelClass} htmlFor="event-import-id">Identifiant d’import
            <input className={inputClass} id="event-import-id" maxLength={24} minLength={24} name="importId" pattern="[A-Fa-f0-9]{24}" value={draftFilters.importId ?? ''} onChange={(event) => updateTextFilter('importId', event.target.value)} />
          </label>
          <label className={labelClass} htmlFor="event-protocol">Protocole
            <select className={inputClass} value={draftFilters.protocol ?? ''} id="event-protocol" name="protocol" onChange={(event) => setDraftFilters((current) => ({ ...current, protocol: event.target.value ? event.target.value as EventFilters['protocol'] : undefined }))}>
              <option value="">Tous</option><option value="tcp">TCP</option><option value="udp">UDP</option><option value="icmp">ICMP</option><option value="icmpv6">ICMPv6</option><option value="other">Autre</option>
            </select>
          </label>
          <label className={labelClass} htmlFor="event-severity">Sévérité
            <select className={inputClass} value={draftFilters.severity ?? ''} id="event-severity" name="severity" onChange={(event) => setDraftFilters((current) => ({ ...current, severity: event.target.value ? event.target.value as EventFilters['severity'] : undefined }))}>
              <option value="">Toutes</option><option value="info">Info</option><option value="low">Faible</option><option value="medium">Moyenne</option><option value="high">Élevée</option><option value="critical">Critique</option>
            </select>
          </label>
          <label className={labelClass} htmlFor="event-type">Type d’événement
            <input className={inputClass} id="event-type" maxLength={100} name="eventType" value={draftFilters.eventType ?? ''} onChange={(event) => updateTextFilter('eventType', event.target.value)} />
          </label>
          <label className={labelClass} htmlFor="event-source-ip">IP source
            <input className={inputClass} id="event-source-ip" maxLength={45} name="sourceIp" value={draftFilters.sourceIp ?? ''} onChange={(event) => updateTextFilter('sourceIp', event.target.value)} />
          </label>
          <label className={labelClass} htmlFor="event-destination-ip">IP destination
            <input className={inputClass} id="event-destination-ip" maxLength={45} name="destinationIp" value={draftFilters.destinationIp ?? ''} onChange={(event) => updateTextFilter('destinationIp', event.target.value)} />
          </label>
          <label className={labelClass} htmlFor="event-from">Après le
            <input className={inputClass} id="event-from" name="from" type="datetime-local" value={draftFilters.from ?? ''} onChange={(event) => updateTextFilter('from', event.target.value)} />
          </label>
          <label className={labelClass} htmlFor="event-to">Avant le
            <input className={inputClass} id="event-to" name="to" type="datetime-local" value={draftFilters.to ?? ''} onChange={(event) => updateTextFilter('to', event.target.value)} />
          </label>
          <div className="flex items-end gap-3 sm:col-span-2 lg:col-span-4">
            <button className={buttonPrimary} type="submit">Appliquer</button>
            <button className={buttonSecondary} onClick={resetFilters} type="button">Effacer</button>
          </div>
        </form>
        {filterError && <Notice className="mt-4" tone="error">{filterError}</Notice>}
      </section>

      <section aria-labelledby="event-list-title" className="mt-6 surface p-5 sm:p-6">
        <h2 className={sectionTitleClass} id="event-list-title">Historique des événements</h2>
        {loading && <LoadingState className="mt-4">Chargement des événements…</LoadingState>}
        {!loading && error && <ErrorState className="mt-4" onRetry={() => setReloadKey((key) => key + 1)}>{error}</ErrorState>}
        {!loading && !error && events.length === 0 && (
          <EmptyState className="mt-4" icon={ActivityIcon} title="Aucun événement ne correspond aux filtres.">
            {filtersApplied
              ? 'Modifiez ou effacez les filtres pour élargir la recherche.'
              : 'Aucun événement n’a encore été importé : les flux réseau et événements de sécurité apparaîtront ici après un import réussi.'}
          </EmptyState>
        )}
        {!loading && events.length > 0 && (
          <div className={`mt-4 ${tableScrollClass}`}>
            <table aria-labelledby="event-list-title" className={`${tableClass} min-w-[760px]`}>
              <thead><tr className={tableHeadRowClass}><th className={thClass} scope="col">Date observée</th><th className={thClass} scope="col">Profil</th><th className={thClass} scope="col">Événement</th><th className={thClass} scope="col">Source</th><th className={thClass} scope="col">Destination</th><th className={thClass} scope="col">Protocole</th><th className={thClass} scope="col">Sévérité / flux</th><th className={thClass} scope="col">Détail</th></tr></thead>
              <tbody>
                {events.map((item) => (
                  <tr className={tableRowClass} key={item.id}>
                    <td className="whitespace-nowrap px-3 py-3">{formatDateTime(item.observedAt)}</td>
                    <td className="whitespace-nowrap px-3 py-3"><span className="text-cyan-200">{item.profile}</span></td>
                    <td className="px-3 py-3">{item.event?.type ?? item.kind}</td>
                    <td className="px-3 py-3">{formatEndpoint(item.source)}</td>
                    <td className="px-3 py-3">{formatEndpoint(item.destination)}</td>
                    <td className="px-3 py-3">{item.protocol?.toUpperCase() ?? '—'}</td>
                    <td className="px-3 py-3">{item.event?.severity ? <SeverityBadge severity={item.event.severity} /> : (item.flow ? (item.flow.bytes === undefined ? '— octets' : `${formatInteger(item.flow.bytes)} octets`) : '—')}</td>
                    <td className="px-3 py-3"><Link className="text-cyan-300 underline underline-offset-4" to={`/events/${encodeURIComponent(item.id)}`}>Consulter</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {nextCursor && <button className={`${buttonSecondary} mt-4`} disabled={loadingMore} onClick={loadMore} type="button">{loadingMore ? 'Chargement…' : 'Charger plus'}</button>}
          </div>
        )}
      </section>

      {selectedId && (
        <section aria-labelledby="event-detail-title" className="mt-6 surface p-5 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <h2 className={sectionTitleClass} id="event-detail-title">Détail de l’événement</h2>
            <button aria-label="Fermer le détail" className="text-sm text-cyan-300 underline" onClick={() => setSelectedId(null)} type="button">Fermer</button>
          </div>
          {detailLoading && <LoadingState className="mt-4">Chargement du détail…</LoadingState>}
          {detailError && <Notice className="mt-4" tone="error">{detailError}</Notice>}
          {selectedEvent && <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-slate-400">Identifiant</dt><dd className="mt-1 break-all">{selectedEvent.id}</dd></div>
            <div><dt className="text-slate-400">Import</dt><dd className="mt-1 break-all">{selectedEvent.importId}</dd></div>
            <div><dt className="text-slate-400">Enregistrement</dt><dd className="mt-1">{selectedEvent.recordNumber}</dd></div>
            <div><dt className="text-slate-400">Type</dt><dd className="mt-1">{selectedEvent.kind}</dd></div>
            <div><dt className="text-slate-400">Observé le</dt><dd className="mt-1">{formatDateTimePrecise(selectedEvent.observedAt)}</dd></div>
            <div><dt className="text-slate-400">Reçu le</dt><dd className="mt-1">{formatDateTimePrecise(selectedEvent.ingestedAt)}</dd></div>
            {selectedEvent.flow && <div><dt className="text-slate-400">Flux</dt><dd className="mt-1">{typeof selectedEvent.flow.bytes === 'number' ? formatInteger(selectedEvent.flow.bytes) : '—'} octets · {typeof selectedEvent.flow.packets === 'number' ? formatInteger(selectedEvent.flow.packets) : '—'} paquets · {selectedEvent.flow.durationMs ?? '—'} ms</dd></div>}
            {selectedEvent.event && <div><dt className="text-slate-400">Événement</dt><dd className="mt-1">{selectedEvent.event.type ?? '—'} · {selectedEvent.event.severity ? severityLabels[selectedEvent.event.severity] : '—'}{selectedEvent.event.action ? ` · ${selectedEvent.event.action}` : ''}</dd></div>}
            {selectedEvent.event?.message && <div className="sm:col-span-2"><dt className="text-slate-400">Message</dt><dd className="mt-1 whitespace-pre-wrap break-words">{selectedEvent.event.message}</dd></div>}
          </dl>}
          {selectedEvent && selectedEvent.kind === 'network_flow' && selectedEvent.profile === 'network-flow-v1' && (
            <div className="mt-5 border-t border-slate-800 pt-4">
              {canAnalyze && <button
                className={buttonPrimary}
                disabled={analysisLoading}
                onClick={analyzeSelectedEvent}
                type="button"
              >{analysisLoading ? 'Analyse en cours…' : 'Analyser'}</button>}
              {analysisError && <AnalysisFailureNotice failure={analysisError} />}
            </div>
          )}
          {selectedEvent && <section aria-labelledby="associated-predictions-title" className="mt-5 border-t border-slate-800 pt-4">
            <h3 className="font-semibold" id="associated-predictions-title">Analyses associées</h3>
            {associatedLoading && <LoadingState className="mt-3">Chargement des prédictions…</LoadingState>}
            {associatedError && <Notice className="mt-3" tone="error">{associatedError}</Notice>}
            {!associatedLoading && !associatedError && associatedPredictions.length === 0 && <p className="mt-3 text-sm text-slate-400">Aucune prédiction enregistrée pour cet événement.</p>}
            {associatedPredictions.length > 0 && <ul className="mt-3 space-y-3">
              {associatedPredictions.map((prediction, index) => <li className="rounded-lg border border-slate-800 bg-slate-950 p-4" key={prediction.id}>
                {index === 0 && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-300">Dernière analyse</p>}
                <PredictionResultBadge anomaly={prediction.result.anomaly} />
                <p className="mt-1 text-sm text-slate-300">Score {prediction.result.score} · seuil {prediction.result.threshold}</p>
                <p className="mt-1 text-sm text-slate-300">{prediction.model} · {prediction.modelVersion} · {formatDateTimePrecise(prediction.createdAt)}</p>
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
  );
}
