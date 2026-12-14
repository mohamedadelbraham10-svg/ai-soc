import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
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
import { buttonPrimary, buttonSecondary, buttonSecondarySmall, buttonWarning, iconViewClass, inputClass, labelClass, tableClass, tableHeadRowClass, tableRowClass, tableScrollClass, thClass } from '../../components/styles';
import { EmptyState, ErrorState, LoadingState, Notice } from '../../components/states';
import { DetailSection, Field, FieldList, FlowPath, ScoreGauge, Timeline, TimelineItem } from '../../components/details';
import { FlowMetrics } from '../events/EventFacts';
import { AlertIcon, CheckIcon, ClockIcon, CommentIcon, InvestigateIcon, NetworkIcon, RetryIcon, ShieldIcon, ShowIcon, SparkIcon, UsersIcon } from '../../components/icons';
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
                    <td className="px-3 py-3"><Link aria-label="Consulter" className={iconViewClass} title="Consulter" to={`/alerts/${encodeURIComponent(alert.id)}`}><ShowIcon className="h-4 w-4" /></Link></td>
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
    <div className="mx-auto max-w-6xl">
      <PageHeader
        actions={<><AlertStatusBadge size="md" status={alert.status} /><AlertPriorityBadge priority={alert.priority} size="md" withPrefix /></>}
        back={{ to: '/alerts', label: 'Retour aux alertes' }}
        description={<p>{alert.description}</p>}
        eyebrow="Dossier d’alerte"
        title={alert.title}
      />
      {error && <Notice className="mt-4" tone="error">{error}</Notice>}
      {success && <Notice className="mt-4" tone="success">{success}</Notice>}
      {canEdit && !mayModify && (
        <Notice className="mt-5" tone="warning">
          Cette alerte est affectée à {assignees.find((item) => item.id === alert.assignedTo)?.displayName ?? 'un autre compte'} : seuls cet analyste et les administrateurs peuvent en changer le statut ou l’affectation. Vous pouvez la commenter.
        </Notice>
      )}

      <div className="mt-6 grid items-start gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <DetailSection
            action={<Link className={buttonSecondarySmall} to={`/events/${encodeURIComponent(alert.eventId)}`}>Ouvrir l’événement</Link>}
            icon={NetworkIcon}
            id="alert-flow-heading"
            title="Flux concerné"
          >
            {event
              ? <div className="space-y-4">
                <FlowPath destination={event.destination} protocol={event.protocol} source={event.source} />
                <FlowMetrics flow={event.flow} />
                <p className="text-sm text-slate-400">Observé le {formatDateTimePrecise(event.observedAt)}</p>
              </div>
              : <p className="text-sm text-slate-400">Les données de l’événement ne sont pas disponibles.</p>}
          </DetailSection>

          <DetailSection icon={SparkIcon} id="alert-prediction-heading" title="Prédiction associée">
            <ScoreGauge anomaly score={alert.score} threshold={alert.threshold} />
            <div className="mt-5 border-t border-slate-800 pt-4">
              <FieldList>
                <Field label="Résultat">{prediction ? <PredictionResultBadge anomaly={prediction.result.anomaly} /> : 'Prédiction supprimée ou introuvable'}</Field>
                <Field label="Modèle">{prediction ? `${prediction.model} · ${prediction.modelVersion}` : 'Non enregistré'}</Field>
                <Field label="Score (pas une probabilité)"><span className="font-mono text-xs">{alert.score}</span></Field>
                <Field label="Seuil utilisé"><span className="font-mono text-xs">{alert.threshold}</span></Field>
                <Field copy={alert.predictionId} label="Identifiant">{prediction
                  ? <Link className="break-all font-mono text-xs text-cyan-300 underline underline-offset-4" to={`/predictions/${encodeURIComponent(alert.predictionId)}`}>{alert.predictionId}</Link>
                  : <span className="break-all font-mono text-xs">{alert.predictionId}</span>}</Field>
              </FieldList>
            </div>
          </DetailSection>

          <DetailSection icon={CommentIcon} id="alert-comments-heading" title="Commentaires d’investigation">
            {alert.comments.length === 0
              ? <p className="text-sm text-slate-400">Aucun commentaire enregistré.</p>
              : <ol className="space-y-3">
                {[...alert.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((item) => (
                  <li className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 text-sm" key={item.id}>
                    <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400"><span className="text-sm font-semibold text-slate-100">{item.authorName}</span>{formatDateTimePrecise(item.createdAt)}</p>
                    <p className="mt-2 whitespace-pre-wrap break-words leading-6 text-slate-300">{item.text}</p>
                  </li>
                ))}
              </ol>}
            {/* Mission 24 (V-04) : tout analyste et tout administrateur commente, même l'alerte d'un collègue. */}
            {canCommentAlert(user) && (
              <div className="mt-5 border-t border-slate-800 pt-4">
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
              </div>
            )}
          </DetailSection>

          <DetailSection icon={ClockIcon} id="alert-history-heading" title="Historique des changements">
            {alert.history.length === 0
              ? <p className="text-sm text-slate-400">Aucun changement enregistré.</p>
              : <Timeline>
                {alert.history.map((entry, index) => (
                  <TimelineItem icon={historyIcons[entry.action]} key={`${entry.changedAt}-${index}`}>
                    <p className="font-medium text-slate-100">
                      {historyActionLabel(entry.action)}
                      {entry.action === 'status_changed' || entry.action === 'reopened'
                        ? ` · ${statusLabels[entry.previousStatus]} → ${statusLabels[entry.newStatus]}`
                        : ''}
                    </p>
                    {entry.previousAssigneeId !== undefined && (
                      <p className="mt-1 break-words text-slate-300">Analyste : {historyAssignee(entry.previousAssigneeId, assignees)} → {historyAssignee(entry.newAssigneeId, assignees)}</p>
                    )}
                    <p className="mt-1 break-words text-xs text-slate-400" title={`Compte ${entry.changedBy}`}>{formatDateTimePrecise(entry.changedAt)} · {entry.changedByName}</p>
                    {entry.justification && <p className="mt-2 whitespace-pre-wrap break-words text-slate-300">{entry.justification}</p>}
                    {entry.comment && entry.action !== 'comment' && <p className="mt-2 whitespace-pre-wrap break-words text-slate-300">{entry.comment}</p>}
                  </TimelineItem>
                ))}
              </Timeline>}
          </DetailSection>
        </div>

        <div className="space-y-5 lg:sticky lg:top-6">
          <DetailSection icon={ShieldIcon} id="alert-tracking-heading" title="Suivi">
            <FieldList>
              <Field stacked label="Créée le">{formatDateTimePrecise(alert.createdAt)}</Field>
              <Field stacked label="Analyste responsable">{assigneeName}</Field>
              {alert.assignedAt && alert.assignedTo && <Field stacked label="Affectée le">{formatDateTimePrecise(alert.assignedAt)}</Field>}
              {alert.resolvedAt && <Field stacked label="Résolue le">{formatDateTimePrecise(alert.resolvedAt)}</Field>}
              <Field stacked label="Dernière modification">{formatDateTimePrecise(alert.updatedAt)}</Field>
              <Field stacked copy={alert.id} label="Référence"><span className="break-all font-mono text-xs">{alert.id}</span></Field>
            </FieldList>
          </DetailSection>

          {mayModify && (
            <DetailSection icon={InvestigateIcon} id="alert-actions-heading" title="Actions analyste">
              <label className="block text-sm text-slate-300">Statut
                <select className={inputClass} disabled={alert.status === 'resolved'} onChange={(input) => setSelectedStatus(input.target.value as AlertStatus)} value={selectedStatus}>
                  {statusOptions.map((value) => <option key={value} value={value}>{statusLabels[value]}</option>)}
                </select>
              </label>
              {alert.status === 'resolved' ? (
                <button className={`${buttonWarning} mt-3 w-full`} disabled={saving} onClick={confirmReopen} type="button">
                  Rouvrir l’alerte
                </button>
              ) : (
                <>
                  <label className="mt-3 block text-sm text-slate-300">
                    {needsJustification ? 'Justification (obligatoire pour résoudre)' : 'Note de statut (facultative)'}
                    <textarea className={`${inputClass} min-h-20`} maxLength={2000} onChange={(input) => setStatusNote(input.target.value)} value={statusNote} />
                  </label>
                  <button className={`${buttonPrimary} mt-3 w-full`} disabled={saving || selectedStatus === alert.status || (needsJustification && !statusNote.trim())} onClick={saveStatus} type="button">
                    Mettre à jour le statut
                  </button>
                </>
              )}
              <div className="mt-5 border-t border-slate-800 pt-4">
                <label className="block text-sm text-slate-300">Affectation
                  <select className={inputClass} onChange={(input) => setSelectedAnalyst(input.target.value)} value={selectedAnalyst}>
                    <option value="">Non affectée</option>
                    {alert.assignedTo && !assignmentChoices(user, assignees).some((item) => item.id === alert.assignedTo) && (
                      <option value={alert.assignedTo}>{assigneeName}</option>
                    )}
                    {assignmentChoices(user, assignees).map((item) => <option key={item.id} value={item.id}>{item.displayName} · Analyste</option>)}
                  </select>
                </label>
                <button className={`${buttonSecondary} mt-3 w-full`} disabled={saving || selectedAnalyst === (alert.assignedTo ?? '')} onClick={saveAssignment} type="button">
                  {alert.assignedTo ? 'Réaffecter l’alerte' : 'Affecter l’alerte'}
                </button>
              </div>
            </DetailSection>
          )}
        </div>
      </div>
      <button className="mt-5 text-sm text-slate-400 underline" onClick={() => navigate('/alerts')} type="button">Retour à la liste</button>
    </div>
  );
}

const historyIcons: Record<AlertHistoryRecord['action'], typeof AlertIcon> = {
  created: AlertIcon,
  assigned: UsersIcon,
  reassigned: UsersIcon,
  unassigned: UsersIcon,
  status_changed: CheckIcon,
  comment: CommentIcon,
  reopened: RetryIcon,
};

/** Nom de l'analyste s'il est encore dans la liste, sinon son identifiant enregistré. */
function historyAssignee(id: string | null | undefined, assignees: AlertAssignee[]): string {
  if (!id) return 'aucun';
  return assignees.find((item) => item.id === id)?.displayName ?? id;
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
