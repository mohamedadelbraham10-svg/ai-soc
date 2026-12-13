import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { BackLink, PageHeader } from '../../components/ui';
import {
  ALERTS_MAX_PAGE,
  ALERTS_PAGE_SIZE,
  addAlertComment,
  assignAlert,
  assignmentChoices,
  canCommentAlert,
  canModifyAlert,
  type AlertCommentRecord,
  fetchAlert,
  fetchAlertAssignees,
  fetchAlerts,
  hasNextAlertsPage,
  reopenAlert,
  updateAlertStatus,
  type AlertAssignee,
  type AlertEvent,
  type AlertHistoryRecord,
  type AlertPrediction,
  type AlertPriority,
  type AlertRecord,
  type AlertStatus,
} from './alertsApi';
import { buttonPrimary, buttonSecondary, buttonWarning, inputClass, labelClass, sectionTitleClass, tableClass, tableHeadRowClass, tableRowClass, tableScrollClass, thClass } from '../../components/styles';
import { EmptyState, ErrorState, LoadingState, Notice } from '../../components/states';
import { AlertIcon } from '../../components/icons';
import { formatDateTime, formatDateTimePrecise, formatInteger } from '../../lib/format';
import { AlertPriorityBadge, AlertStatusBadge, PredictionResultBadge } from '../../components/badges';
import { alertPriorityLabels, alertStatusLabels } from '../../lib/labels';

const panelClass = 'surface p-5';
const statusLabels = alertStatusLabels;
const priorityLabels = alertPriorityLabels;

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Une erreur est survenue pendant la requête.';
}


export default function AlertsPage() {
  const { alertId } = useParams();
  return alertId ? <AlertDetailPage alertId={alertId} /> : <AlertListPage />;
}

function AlertListPage() {
  const [items, setItems] = useState<AlertRecord[]>([]);
  const [assignees, setAssignees] = useState<AlertAssignee[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [loadedQuery, setLoadedQuery] = useState('');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [applied, setApplied] = useState({ search: '', status: '', priority: '', assignedTo: '', from: '', to: '' });
  const [reloadKey, setReloadKey] = useState(0);
  const queryKey = JSON.stringify([page, applied, reloadKey]);
  const filtersApplied = Object.values(applied).some(Boolean);
  const loading = loadedQuery !== queryKey;

  useEffect(() => {
    let active = true;
    fetchAlertAssignees()
      .then((result) => { if (active) setAssignees(result); })
      .catch((requestError: unknown) => { if (active) setError(errorMessage(requestError)); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    fetchAlerts({
      page,
      limit: ALERTS_PAGE_SIZE,
      ...(applied.search ? { search: applied.search } : {}),
      ...(applied.status ? { status: applied.status as AlertStatus } : {}),
      ...(applied.priority ? { priority: applied.priority as AlertPriority } : {}),
      ...(applied.assignedTo ? { assignedTo: applied.assignedTo } : {}),
      ...(applied.from ? { from: `${applied.from}T00:00:00.000Z` } : {}),
      ...(applied.to ? { to: `${applied.to}T23:59:59.999Z` } : {}),
    })
      .then((result) => {
        if (!active) return;
        setError('');
        setItems(result.items);
        setTotal(result.total);
        setTotalPages(result.totalPages);
        setLoadedQuery(queryKey);
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        setError(errorMessage(requestError));
        setLoadedQuery(queryKey);
      });
    return () => { active = false; };
  }, [page, applied, queryKey]);

  const namesById = useMemo(() => new Map(assignees.map((item) => [item.id, item.displayName])), [assignees]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setApplied({ search: search.trim(), status, priority, assignedTo, from, to });
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        eyebrow="Supervision"
        title="Gestion des alertes"
        description={<p>Une alerte signale un flux atypique selon le modèle; elle ne confirme ni une attaque ni sa gravité. La priorité est un indicateur opérationnel fondé sur la marge du score au-dessus du seuil.</p>}
      />

      <form className={`${panelClass} mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3`} onSubmit={applyFilters}>
        <label className={labelClass}>Recherche
          <input className={inputClass} maxLength={100} onChange={(event) => setSearch(event.target.value)} value={search} />
        </label>
        <label className={labelClass}>Statut
          <select className={inputClass} onChange={(event) => setStatus(event.target.value)} value={status}>
            <option value="">Tous les statuts</option>
            {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className={labelClass}>Priorité
          <select className={inputClass} onChange={(event) => setPriority(event.target.value)} value={priority}>
            <option value="">Toutes les priorités</option>
            {Object.entries(priorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className={labelClass}>Analyste
          <select className={inputClass} onChange={(event) => setAssignedTo(event.target.value)} value={assignedTo}>
            <option value="">Tous les analystes</option>
            {assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.displayName}</option>)}
          </select>
        </label>
        <label className={labelClass}>Depuis
          <input className={inputClass} onChange={(event) => setFrom(event.target.value)} type="date" value={from} />
        </label>
        <label className={labelClass}>Jusqu’au
          <input className={inputClass} onChange={(event) => setTo(event.target.value)} type="date" value={to} />
        </label>
        <div className="flex items-end gap-3 sm:col-span-2 lg:col-span-3">
          <button className={buttonPrimary} type="submit">Appliquer les filtres</button>
          <span className="text-sm text-slate-400">{formatInteger(total)} alerte(s)</span>
        </div>
      </form>

      <section aria-label="Liste des alertes" className={`${panelClass} mt-5`}>
        {loading && <LoadingState>Chargement des alertes…</LoadingState>}
        {!loading && error && <ErrorState onRetry={() => setReloadKey((key) => key + 1)}>{error}</ErrorState>}
        {!loading && !error && items.length === 0 && (filtersApplied
          ? <EmptyState icon={AlertIcon} title="Aucune alerte ne correspond aux filtres.">Élargissez la période ou retirez un filtre pour voir davantage d’alertes.</EmptyState>
          : <EmptyState icon={AlertIcon} title="Aucune alerte enregistrée.">Une alerte est créée lorsqu’une analyse produit un signal d’anomalie.</EmptyState>)}
        {!loading && !error && items.length > 0 && (
          <div className={tableScrollClass}>
            <table aria-label="Liste des alertes" className={`${tableClass} min-w-[850px]`}>
              <thead><tr className={tableHeadRowClass}>
                <th className={thClass} scope="col">Référence</th><th className={thClass} scope="col">Titre</th>
                <th className={thClass} scope="col">Date</th><th className={thClass} scope="col">Priorité</th>
                <th className={thClass} scope="col">Statut</th><th className={thClass} scope="col">Analyste</th>
                <th className={thClass} scope="col">Détail</th>
              </tr></thead>
              <tbody>
                {items.map((alert) => (
                  <tr className={tableRowClass} key={alert.id}>
                    <td className="px-3 py-3 font-mono text-xs text-slate-400">{alert.id.slice(-8)}</td>
                    <td className="px-3 py-3 text-slate-200">{alert.title}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-slate-300">{formatDateTime(alert.createdAt)}</td>
                    <td className="px-3 py-3"><AlertPriorityBadge priority={alert.priority} /></td>
                    <td className="px-3 py-3"><AlertStatusBadge status={alert.status} /></td>
                    <td className="px-3 py-3 text-slate-300">{alert.assignedTo ? namesById.get(alert.assignedTo) ?? 'Compte indisponible' : 'Non affectée'}</td>
                    <td className="px-3 py-3"><Link className="text-cyan-300 underline" to={`/alerts/${encodeURIComponent(alert.id)}`}>Consulter</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 flex items-center justify-between gap-3 text-sm text-slate-400">
          <button className={buttonSecondary} disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} type="button">Précédent</button>
          <span>Page {page} / {Math.max(totalPages, 1)}</span>
          <button className={buttonSecondary} disabled={!hasNextAlertsPage(page, totalPages) || loading} onClick={() => setPage((value) => value + 1)} type="button">Suivant</button>
        </div>
        {totalPages > ALERTS_MAX_PAGE && page >= ALERTS_MAX_PAGE && (
          <Notice className="mt-3" tone="warning">Les {ALERTS_MAX_PAGE} premières pages seulement sont consultables : affinez les filtres (dates, statut, priorité) pour voir les alertes plus anciennes.</Notice>
        )}
      </section>
    </div>
  );
}

function AlertDetailPage({ alertId }: { alertId: string }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [alert, setAlert] = useState<(AlertRecord & { history: AlertHistoryRecord[]; comments: AlertCommentRecord[] }) | null>(null);
  const [event, setEvent] = useState<AlertEvent | null>(null);
  const [prediction, setPrediction] = useState<AlertPrediction | null>(null);
  const [assignees, setAssignees] = useState<AlertAssignee[]>([]);
  const [selectedStatus, setSelectedStatus] = useState<AlertStatus>('open');
  const [selectedAnalyst, setSelectedAnalyst] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [comment, setComment] = useState('');
  const [loadedAlertId, setLoadedAlertId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const canEdit = user?.role === 'admin' || user?.role === 'analyst';
  const loading = loadedAlertId !== alertId;

  const load = useCallback(async () => {
    const [detail, users] = await Promise.all([fetchAlert(alertId), fetchAlertAssignees()]);
    setAlert(detail.alert);
    setEvent(detail.event);
    setPrediction(detail.prediction);
    setAssignees(users);
    setSelectedStatus(detail.alert.status);
    setSelectedAnalyst(detail.alert.assignedTo ?? '');
  }, [alertId]);

  useEffect(() => {
    let active = true;
    Promise.all([fetchAlert(alertId), fetchAlertAssignees()])
      .then(([detail, users]) => {
        if (!active) return;
        setError('');
        setAlert(detail.alert);
        setEvent(detail.event);
        setPrediction(detail.prediction);
        setAssignees(users);
        setSelectedStatus(detail.alert.status);
        setSelectedAnalyst(detail.alert.assignedTo ?? '');
        setLoadedAlertId(alertId);
      })
      .catch((requestError: unknown) => {
        if (!active) return;
        setError(errorMessage(requestError));
        setAlert(null);
        setLoadedAlertId(alertId);
      });
    return () => { active = false; };
  }, [alertId, reloadKey]);

  function retryLoad() {
    setLoadedAlertId('');
    setError('');
    setReloadKey((key) => key + 1);
  }

  async function saveStatus() {
    if (!alert) return;
    const justification = alert.status === 'open' && selectedStatus === 'resolved' ? statusNote.trim() : '';
    if (alert.status === 'open' && selectedStatus === 'resolved' && !justification) {
      setError('Une justification est obligatoire pour résoudre directement une alerte ouverte.');
      return;
    }
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await updateAlertStatus(alert.id, selectedStatus, justification
        ? { justification }
        : statusNote.trim() ? { comment: statusNote.trim() } : {});
      setStatusNote('');
      setSuccess('Le statut de l’alerte a été mis à jour.');
      await load();
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function saveAssignment() {
    if (!alert) return;
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await assignAlert(alert.id, selectedAnalyst || null);
      setSuccess('L’affectation de l’alerte a été mise à jour.');
      await load();
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function saveComment() {
    if (!alert || !comment.trim()) {
      setError('Le commentaire ne peut pas être vide.');
      return;
    }
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await addAlertComment(alert.id, comment.trim());
      setComment('');
      setSuccess('Le commentaire a été ajouté à l’alerte.');
      await load();
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  async function confirmReopen() {
    if (!alert || !window.confirm('Rouvrir cette alerte et la replacer en investigation ?')) return;
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await reopenAlert(alert.id);
      setSuccess('L’alerte a été rouverte et replacée en investigation.');
      await load();
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="mx-auto max-w-5xl"><LoadingState>Chargement de l’alerte…</LoadingState></div>;
  if (!alert) {
    return <div className="mx-auto max-w-5xl">
      <BackLink to="/alerts">Retour aux alertes</BackLink>
      {error && <ErrorState className="mt-5" onRetry={retryLoad}>{error}</ErrorState>}
    </div>;
  }
  // Un analyste désactivé ou dont le rôle a changé n'est plus dans la liste : l'alerte reste affectée.
  const assigneeName = alert.assignedTo
    ? assignees.find((item) => item.id === alert.assignedTo)?.displayName ?? 'Compte indisponible'
    : 'Non affectée';
  // Mission 24 (V-04) : les actions ne sont proposées qu'à l'analyste affecté et aux administrateurs.
  const mayModify = canEdit && canModifyAlert(user, alert);
  const statusOptions: AlertStatus[] = alert.status === 'open'
    ? ['open', 'investigating', 'resolved']
    : alert.status === 'investigating' ? ['investigating', 'open', 'resolved'] : ['resolved'];
  const needsJustification = alert.status === 'open' && selectedStatus === 'resolved';

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        actions={<><AlertStatusBadge size="md" status={alert.status} /><AlertPriorityBadge priority={alert.priority} size="md" withPrefix /></>}
        back={{ to: '/alerts', label: 'Retour aux alertes' }}
        description={<p className="font-mono text-xs">{alert.id} · {formatDateTimePrecise(alert.createdAt)}</p>}
        eyebrow="Dossier d’alerte"
        title={alert.title}
      />
      {error && <Notice className="mt-4" tone="error">{error}</Notice>}
      {success && <Notice className="mt-4" tone="success">{success}</Notice>}
      <p className={`${panelClass} mt-5 text-sm leading-6 text-slate-300`}>{alert.description}</p>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <section aria-labelledby="alert-flow-heading" className={panelClass}>
          <h2 className={sectionTitleClass} id="alert-flow-heading">Flux concerné</h2>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <Detail label="Événement"><Link className="break-all text-cyan-300 underline" to={`/events?eventId=${encodeURIComponent(alert.eventId)}`}>{alert.eventId}</Link></Detail>
            <Detail label="Protocole">{event?.protocol ?? 'Non enregistré'}</Detail>
            <Detail label="Source">{event?.source ? `${event.source.ip}${event.source.port === undefined ? '' : `:${event.source.port}`}` : 'Non enregistrée'}</Detail>
            <Detail label="Destination">{event?.destination ? `${event.destination.ip}${event.destination.port === undefined ? '' : `:${event.destination.port}`}` : 'Non enregistrée'}</Detail>
            <Detail label="Paquets">{typeof event?.flow?.packets === 'number' ? formatInteger(event.flow.packets) : 'Non enregistré'}</Detail>
            <Detail label="Octets">{typeof event?.flow?.bytes === 'number' ? formatInteger(event.flow.bytes) : 'Non enregistré'}</Detail>
            <Detail label="Durée (ms)">{event?.flow?.durationMs ?? 'Non enregistrée'}</Detail>
            <Detail label="Observé le">{event ? formatDateTimePrecise(event.observedAt) : 'Non enregistré'}</Detail>
          </dl>
        </section>
        <section aria-labelledby="alert-prediction-heading" className={panelClass}>
          <h2 className={sectionTitleClass} id="alert-prediction-heading">Prédiction associée</h2>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <Detail label="Identifiant">{prediction
              ? <Link className="break-all text-cyan-300 underline" to={`/predictions/${encodeURIComponent(alert.predictionId)}`}>{alert.predictionId}</Link>
              : <span className="break-all">{alert.predictionId}</span>}</Detail>
            <Detail label="Résultat">{prediction ? <PredictionResultBadge anomaly={prediction.result.anomaly} /> : 'Prédiction supprimée ou introuvable'}</Detail>
            <Detail label="Score (pas une probabilité)">{alert.score}</Detail>
            <Detail label="Seuil utilisé">{alert.threshold}</Detail>
            <Detail label="Modèle">{prediction ? `${prediction.model} · ${prediction.modelVersion}` : 'Non enregistré'}</Detail>
            <Detail label="Analyste responsable">{assigneeName}</Detail>
            <Detail label="Affectée le">{alert.assignedAt ? formatDateTimePrecise(alert.assignedAt) : 'Non affectée'}</Detail>
            <Detail label="Dernière modification">{formatDateTimePrecise(alert.updatedAt)}</Detail>
          </dl>
        </section>
      </div>

      {canEdit && !mayModify && (
        <Notice className="mt-5" tone="warning">
          Cette alerte est affectée à {assignees.find((item) => item.id === alert.assignedTo)?.displayName ?? 'un autre compte'} : seuls cet analyste et les administrateurs peuvent en changer le statut ou l’affectation. Vous pouvez la commenter.
        </Notice>
      )}

      {mayModify && (
        <section aria-labelledby="alert-actions-heading" className={`${panelClass} mt-5`}>
          <h2 className={sectionTitleClass} id="alert-actions-heading">Actions analyste</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-sm text-slate-300">Statut
                <select className={inputClass} disabled={alert.status === 'resolved'} onChange={(input) => setSelectedStatus(input.target.value as AlertStatus)} value={selectedStatus}>
                  {statusOptions.map((value) => <option key={value} value={value}>{statusLabels[value]}</option>)}
                </select>
              </label>
              <label className="mt-3 block text-sm text-slate-300">
                {needsJustification ? 'Justification (obligatoire pour résoudre)' : 'Note de statut (facultative)'}
                <textarea className={`${inputClass} min-h-20`} maxLength={2000} onChange={(input) => setStatusNote(input.target.value)} value={statusNote} />
              </label>
              <button className={`${buttonPrimary} mt-3`} disabled={saving || selectedStatus === alert.status || (needsJustification && !statusNote.trim())} onClick={saveStatus} type="button">
                Mettre à jour le statut
              </button>
              {alert.status === 'resolved' && (
                <button className={`${buttonWarning} ml-3 mt-3`} disabled={saving} onClick={confirmReopen} type="button">
                  Rouvrir l’alerte
                </button>
              )}
            </div>
            <div>
              <label className="block text-sm text-slate-300">Affectation
                <select className={inputClass} onChange={(input) => setSelectedAnalyst(input.target.value)} value={selectedAnalyst}>
                  <option value="">Non affectée</option>
                  {alert.assignedTo && !assignmentChoices(user, assignees).some((item) => item.id === alert.assignedTo) && (
                    <option value={alert.assignedTo}>{assigneeName}</option>
                  )}
                  {assignmentChoices(user, assignees).map((item) => <option key={item.id} value={item.id}>{item.displayName} · {item.role}</option>)}
                </select>
              </label>
              <button className={`${buttonSecondary} mt-3`} disabled={saving || selectedAnalyst === (alert.assignedTo ?? '')} onClick={saveAssignment} type="button">
                {alert.assignedTo ? 'Réaffecter l’alerte' : 'Affecter l’alerte'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Mission 24 (V-04) : tout analyste et tout administrateur commente, même l'alerte d'un collègue. */}
      {canCommentAlert(user) && (
        <section aria-label="Ajouter un commentaire" className={`${panelClass} mt-5`}>
          {alert.status === 'resolved' ? (
            <p className="text-sm text-slate-400">
              Les commentaires sont désactivés sur une alerte résolue. Rouvrez l’alerte pour ajouter un commentaire.
            </p>
          ) : (
            <>
              <label className="block text-sm text-slate-300">Commentaire d’investigation
                <textarea className={`${inputClass} min-h-20`} maxLength={2000} onChange={(input) => setComment(input.target.value)} value={comment} />
              </label>
              <button className={`${buttonSecondary} mt-3`} disabled={saving || !comment.trim()} onClick={saveComment} type="button">
                Ajouter un commentaire
              </button>
            </>
          )}
        </section>
      )}

      <section aria-labelledby="alert-comments-heading" className={`${panelClass} mt-5`}>
        <h2 className={sectionTitleClass} id="alert-comments-heading">Commentaires d’investigation</h2>
        {alert.comments.length === 0
          ? <EmptyState className="mt-4" title="Aucun commentaire enregistré." />
          : <ol className="mt-4 space-y-3">
            {[...alert.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((item) => (
              <li className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-sm" key={item.id}>
                <p className="whitespace-pre-wrap text-slate-200">{item.text}</p>
                <p className="mt-2 text-xs text-slate-400">{formatDateTimePrecise(item.createdAt)} · {item.authorName}</p>
              </li>
            ))}
          </ol>}
      </section>

      <section aria-labelledby="alert-history-heading" className={`${panelClass} mt-5`}>
        <h2 className={sectionTitleClass} id="alert-history-heading">Historique des changements</h2>
        {alert.history.length === 0
          ? <EmptyState className="mt-4" title="Aucun changement enregistré." />
          : <ol className="mt-4 space-y-3">
            {alert.history.map((entry, index) => (
              <li className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-sm" key={`${entry.changedAt}-${index}`}>
                <p className="font-medium text-slate-200">
                  {historyActionLabel(entry.action)}
                  {entry.action === 'status_changed' || entry.action === 'reopened'
                    ? ` · ${statusLabels[entry.previousStatus]} → ${statusLabels[entry.newStatus]}`
                    : ''}
                  {entry.previousAssigneeId !== undefined && ` · Analyste: ${entry.previousAssigneeId ?? 'aucun'} → ${entry.newAssigneeId ?? 'aucun'}`}
                </p>
                <p className="mt-1 text-xs text-slate-400">{formatDateTimePrecise(entry.changedAt)} · {entry.changedByName} ({entry.changedBy})</p>
                {entry.justification && <p className="mt-2 whitespace-pre-wrap text-slate-300">{entry.justification}</p>}
                {entry.comment && entry.action !== 'comment' && <p className="mt-2 whitespace-pre-wrap text-slate-300">{entry.comment}</p>}
              </li>
            ))}
          </ol>}
      </section>
      <button className="mt-5 text-sm text-slate-400 underline" onClick={() => navigate('/alerts')} type="button">Retour à la liste</button>
    </div>
  );
}

function historyActionLabel(action: AlertHistoryRecord['action']): string {
  const labels: Record<AlertHistoryRecord['action'], string> = {
    created: 'Alerte créée',
    assigned: 'Alerte affectée',
    reassigned: 'Alerte réaffectée',
    unassigned: 'Affectation retirée',
    status_changed: 'Statut modifié',
    comment: 'Commentaire ajouté',
    reopened: 'Alerte rouverte',
  };
  return labels[action];
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-slate-400">{label}</dt><dd className="mt-1 break-words text-slate-200">{children}</dd></div>;
}
