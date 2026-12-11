import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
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

const panelClass = 'rounded-xl border border-slate-800 bg-slate-900 p-5';
const inputClass = 'mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-400';
const statusLabels: Record<AlertStatus, string> = {
  open: 'Ouverte',
  investigating: 'En investigation',
  resolved: 'Résolue',
};
const priorityLabels: Record<AlertPriority, string> = {
  low: 'Faible',
  medium: 'Modérée',
  high: 'Élevée',
  critical: 'Critique',
};

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Une erreur est survenue pendant la requête.';
}

function priorityClass(priority: AlertPriority): string {
  switch (priority) {
    case 'critical': return 'text-rose-300';
    case 'high': return 'text-orange-300';
    case 'medium': return 'text-amber-300';
    case 'low': return 'text-cyan-300';
  }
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
  const queryKey = JSON.stringify([page, applied]);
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
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-7xl">
        <Link className="text-sm text-cyan-300 underline" to="/">Retour au tableau de bord</Link>
        <header className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC · Supervision</p>
          <h1 className="mt-2 text-3xl font-semibold">Gestion des alertes</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
            Une alerte signale un flux atypique selon le modèle; elle ne confirme ni une attaque ni sa gravité.
            La priorité est un indicateur opérationnel fondé sur la marge du score au-dessus du seuil.
          </p>
        </header>

        <form className={`${panelClass} mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3`} onSubmit={applyFilters}>
          <label className="text-sm text-slate-300">Recherche
            <input className={inputClass} maxLength={100} onChange={(event) => setSearch(event.target.value)} value={search} />
          </label>
          <label className="text-sm text-slate-300">Statut
            <select className={inputClass} onChange={(event) => setStatus(event.target.value)} value={status}>
              <option value="">Tous les statuts</option>
              {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-300">Priorité
            <select className={inputClass} onChange={(event) => setPriority(event.target.value)} value={priority}>
              <option value="">Toutes les priorités</option>
              {Object.entries(priorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-300">Analyste
            <select className={inputClass} onChange={(event) => setAssignedTo(event.target.value)} value={assignedTo}>
              <option value="">Tous les analystes</option>
              {assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.displayName}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-300">Depuis
            <input className={inputClass} onChange={(event) => setFrom(event.target.value)} type="date" value={from} />
          </label>
          <label className="text-sm text-slate-300">Jusqu’au
            <input className={inputClass} onChange={(event) => setTo(event.target.value)} type="date" value={to} />
          </label>
          <div className="flex items-end gap-3 sm:col-span-2 lg:col-span-3">
            <button className="rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-300" type="submit">Appliquer les filtres</button>
            <span className="text-sm text-slate-400">{total} alerte(s)</span>
          </div>
        </form>

        <section aria-label="Liste des alertes" className={`${panelClass} mt-5`}>
          {loading && <p className="text-sm text-slate-400" role="status">Chargement des alertes…</p>}
          {!loading && error && <p className="text-sm text-rose-300" role="alert">{error}</p>}
          {!loading && !error && items.length === 0 && <p className="text-sm text-slate-400">Aucune alerte ne correspond aux filtres.</p>}
          {!loading && !error && items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[850px] text-left text-sm">
                <thead><tr className="border-b border-slate-800 text-xs uppercase text-slate-500">
                  <th className="px-3 py-3 font-medium">Référence</th><th className="px-3 py-3 font-medium">Titre</th>
                  <th className="px-3 py-3 font-medium">Date</th><th className="px-3 py-3 font-medium">Priorité</th>
                  <th className="px-3 py-3 font-medium">Statut</th><th className="px-3 py-3 font-medium">Analyste</th>
                  <th className="px-3 py-3 font-medium">Détail</th>
                </tr></thead>
                <tbody>
                  {items.map((alert) => (
                    <tr className="border-b border-slate-800/70 last:border-0" key={alert.id}>
                      <td className="px-3 py-3 font-mono text-xs text-slate-400">{alert.id.slice(-8)}</td>
                      <td className="px-3 py-3 text-slate-200">{alert.title}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-slate-300">{formatDate(alert.createdAt)}</td>
                      <td className={`px-3 py-3 font-medium ${priorityClass(alert.priority)}`}>{priorityLabels[alert.priority]}</td>
                      <td className="px-3 py-3 text-slate-300">{statusLabels[alert.status]}</td>
                      <td className="px-3 py-3 text-slate-300">{alert.assignedTo ? namesById.get(alert.assignedTo) ?? 'Compte indisponible' : 'Non affectée'}</td>
                      <td className="px-3 py-3"><Link className="text-cyan-300 underline" to={`/alerts/${encodeURIComponent(alert.id)}`}>Consulter</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-4 flex items-center justify-between gap-3 text-sm text-slate-400">
            <button className="rounded border border-slate-700 px-3 py-2 disabled:opacity-40" disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} type="button">Précédent</button>
            <span>Page {page} / {Math.max(totalPages, 1)}</span>
            <button className="rounded border border-slate-700 px-3 py-2 disabled:opacity-40" disabled={!hasNextAlertsPage(page, totalPages) || loading} onClick={() => setPage((value) => value + 1)} type="button">Suivant</button>
          </div>
          {totalPages > ALERTS_MAX_PAGE && page >= ALERTS_MAX_PAGE && (
            <p className="mt-2 text-sm text-amber-300" role="status">Les {ALERTS_MAX_PAGE} premières pages seulement sont consultables : affine les filtres (dates, statut, priorité) pour voir les alertes plus anciennes.</p>
          )}
        </section>
      </div>
    </main>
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
  }, [alertId]);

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

  if (loading) return <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100"><p role="status">Chargement de l’alerte…</p></main>;
  if (!alert) {
    return <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100">
      <Link className="text-cyan-300 underline" to="/alerts">Retour aux alertes</Link>
      {error && <p className="mt-5 text-rose-300" role="alert">{error}</p>}
    </main>;
  }
  const assigneeName = assignees.find((item) => item.id === alert.assignedTo)?.displayName ?? 'Non affectée';
  // Mission 24 (V-04) : les actions ne sont proposées qu'à l'analyste affecté et aux administrateurs.
  const mayModify = canEdit && canModifyAlert(user, alert);
  const statusOptions: AlertStatus[] = alert.status === 'open'
    ? ['open', 'investigating', 'resolved']
    : alert.status === 'investigating' ? ['investigating', 'open', 'resolved'] : ['resolved'];
  const needsJustification = alert.status === 'open' && selectedStatus === 'resolved';

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <Link className="text-sm text-cyan-300 underline" to="/alerts">Retour aux alertes</Link>
        <header className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC · Dossier d’alerte</p>
            <h1 className="mt-2 text-3xl font-semibold">{alert.title}</h1>
            <p className="mt-2 text-sm text-slate-400">{alert.id} · {formatDate(alert.createdAt)}</p>
          </div>
          <span className={`rounded-full border border-slate-700 px-3 py-1 text-sm font-medium ${priorityClass(alert.priority)}`}>
            Priorité {priorityLabels[alert.priority]}
          </span>
        </header>
        {error && <p className="mt-4 text-sm text-rose-300" role="alert">{error}</p>}
        {success && <p className="mt-4 text-sm text-emerald-300" role="status">{success}</p>}
        <p className={`${panelClass} mt-5 text-sm leading-6 text-slate-300`}>{alert.description}</p>

        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <section aria-labelledby="alert-flow-heading" className={panelClass}>
            <h2 className="font-semibold" id="alert-flow-heading">Flux concerné</h2>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <Detail label="Événement"><Link className="break-all text-cyan-300 underline" to={`/events?eventId=${encodeURIComponent(alert.eventId)}`}>{alert.eventId}</Link></Detail>
              <Detail label="Protocole">{event?.protocol ?? 'Non enregistré'}</Detail>
              <Detail label="Source">{event?.source ? `${event.source.ip}${event.source.port === undefined ? '' : `:${event.source.port}`}` : 'Non enregistrée'}</Detail>
              <Detail label="Destination">{event?.destination ? `${event.destination.ip}${event.destination.port === undefined ? '' : `:${event.destination.port}`}` : 'Non enregistrée'}</Detail>
              <Detail label="Paquets">{event?.flow?.packets ?? 'Non enregistré'}</Detail>
              <Detail label="Octets">{event?.flow?.bytes ?? 'Non enregistré'}</Detail>
              <Detail label="Durée (ms)">{event?.flow?.durationMs ?? 'Non enregistrée'}</Detail>
              <Detail label="Observé le">{event ? formatDate(event.observedAt) : 'Non enregistré'}</Detail>
            </dl>
          </section>
          <section aria-labelledby="alert-prediction-heading" className={panelClass}>
            <h2 className="font-semibold" id="alert-prediction-heading">Prédiction associée</h2>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <Detail label="Identifiant"><Link className="break-all text-cyan-300 underline" to={`/predictions/${encodeURIComponent(alert.predictionId)}`}>{alert.predictionId}</Link></Detail>
              <Detail label="Résultat">{prediction?.result.anomaly ? 'Signal d’anomalie' : 'Indisponible'}</Detail>
              <Detail label="Score (pas une probabilité)">{alert.score}</Detail>
              <Detail label="Seuil utilisé">{alert.threshold}</Detail>
              <Detail label="Modèle">{prediction ? `${prediction.model} · ${prediction.modelVersion}` : 'Non enregistré'}</Detail>
              <Detail label="Statut">{statusLabels[alert.status]}</Detail>
              <Detail label="Analyste responsable">{assigneeName}</Detail>
              <Detail label="Affectée le">{alert.assignedAt ? formatDate(alert.assignedAt) : 'Non affectée'}</Detail>
              <Detail label="Dernière modification">{formatDate(alert.updatedAt)}</Detail>
            </dl>
          </section>
        </div>

        {canEdit && !mayModify && (
          <p className={`${panelClass} mt-5 text-sm text-amber-300`} role="status">
            Cette alerte est affectée à {assignees.find((item) => item.id === alert.assignedTo)?.displayName ?? 'un autre compte'} : seuls cet analyste et les administrateurs peuvent en changer le statut ou l’affectation. Vous pouvez la commenter.
          </p>
        )}

        {mayModify && (
          <section aria-labelledby="alert-actions-heading" className={`${panelClass} mt-5`}>
            <h2 className="font-semibold" id="alert-actions-heading">Actions analyste</h2>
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
                <button className="mt-3 rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50" disabled={saving || selectedStatus === alert.status || (needsJustification && !statusNote.trim())} onClick={saveStatus} type="button">
                  Mettre à jour le statut
                </button>
                {alert.status === 'resolved' && (
                  <button className="ml-3 mt-3 rounded-lg border border-amber-500 px-4 py-2 text-sm font-semibold text-amber-200 disabled:opacity-50" disabled={saving} onClick={confirmReopen} type="button">
                    Rouvrir l’alerte
                  </button>
                )}
              </div>
              <div>
                <label className="block text-sm text-slate-300">Affectation
                  <select className={inputClass} onChange={(input) => setSelectedAnalyst(input.target.value)} value={selectedAnalyst}>
                    <option value="">Non affectée</option>
                    {assignmentChoices(user, assignees).map((item) => <option key={item.id} value={item.id}>{item.displayName} · {item.role}</option>)}
                  </select>
                </label>
                <button className="mt-3 rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold text-slate-100 disabled:opacity-50" disabled={saving || selectedAnalyst === (alert.assignedTo ?? '')} onClick={saveAssignment} type="button">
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
                <button className="mt-3 rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold text-slate-100 disabled:opacity-50" disabled={saving || !comment.trim()} onClick={saveComment} type="button">
                  Ajouter un commentaire
                </button>
              </>
            )}
          </section>
        )}

        <section aria-labelledby="alert-comments-heading" className={`${panelClass} mt-5`}>
          <h2 className="font-semibold" id="alert-comments-heading">Commentaires d’investigation</h2>
          {alert.comments.length === 0
            ? <p className="mt-3 text-sm text-slate-400">Aucun commentaire enregistré.</p>
            : <ol className="mt-4 space-y-3">
              {[...alert.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((item) => (
                <li className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-sm" key={item.id}>
                  <p className="whitespace-pre-wrap text-slate-200">{item.text}</p>
                  <p className="mt-2 text-xs text-slate-400">{formatDate(item.createdAt)} · {item.authorName}</p>
                </li>
              ))}
            </ol>}
        </section>

        <section aria-labelledby="alert-history-heading" className={`${panelClass} mt-5`}>
          <h2 className="font-semibold" id="alert-history-heading">Historique des changements</h2>
          {alert.history.length === 0
            ? <p className="mt-3 text-sm text-slate-400">Aucun changement enregistré.</p>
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
                  <p className="mt-1 text-xs text-slate-400">{formatDate(entry.changedAt)} · {entry.changedByName} ({entry.changedBy})</p>
                  {entry.justification && <p className="mt-2 whitespace-pre-wrap text-slate-300">{entry.justification}</p>}
                  {entry.comment && entry.action !== 'comment' && <p className="mt-2 whitespace-pre-wrap text-slate-300">{entry.comment}</p>}
                </li>
              ))}
            </ol>}
        </section>
        <button className="mt-5 text-sm text-slate-400 underline" onClick={() => navigate('/alerts')} type="button">Retour à la liste</button>
      </div>
    </main>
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
