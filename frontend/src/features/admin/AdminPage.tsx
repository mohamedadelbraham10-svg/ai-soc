import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import {
  createManagedUser,
  fetchManagedUsers,
  resetManagedUserPassword,
  updateManagedUser,
  type ManagedRole,
  type ManagedUser,
} from './adminApi';
import { buttonDangerSmall, buttonPrimary, buttonPrimarySmall, buttonSecondarySmall, compactFieldClass, inputClass, labelClass, tableClass, tableHeadRowClass, tableRowClass, tableScrollClass, thClass } from '../../components/styles';
import { AccountStatusBadge } from '../../components/badges';
import { EmptyState, ErrorState, LoadingState, Notice } from '../../components/states';
import { CheckIcon, CloseIcon, ForbiddenIcon, KeyIcon, UsersIcon } from '../../components/icons';
import { formatDateTime } from '../../lib/format';

const actionIconClass = 'h-3.5 w-3.5 shrink-0';

function formatLastLogin(value?: string): string {
  return value ? formatDateTime(value) : 'Jamais';
}

function loadErrorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger les utilisateurs.';
}

export default function AdminPage() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Échec du chargement de la liste, distinct des erreurs d'action (création, rôle, activation).
  const [loadError, setLoadError] = useState('');
  const [success, setSuccess] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const { user: currentUser } = useAuth();

  /** Rechargement explicite (après une création), déclenché par une action de l'utilisateur. */
  async function loadUsers() {
    setLoading(true);
    setLoadError('');
    try {
      setUsers(await fetchManagedUsers());
    } catch (requestError) {
      setLoadError(loadErrorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }

  // Chargement initial : l'état « chargement » vaut déjà true, rien n'est remis à zéro de façon
  // synchrone dans l'effet, et la réponse est ignorée si la page a été quittée entre-temps.
  useEffect(() => {
    let active = true;
    fetchManagedUsers()
      .then((items) => { if (active) setUsers(items); })
      .catch((requestError: unknown) => { if (active) setLoadError(loadErrorMessage(requestError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function submitUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await createManagedUser({
        email: String(form.get('email') ?? '').trim(),
        displayName: String(form.get('displayName') ?? '').trim(),
        password: String(form.get('password') ?? ''),
        role: String(form.get('role') ?? 'viewer') as ManagedRole,
      });
      setSuccess('Utilisateur créé.');
      setShowForm(false);
      await loadUsers();
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : 'Création impossible.');
    } finally {
      setSaving(false);
    }
  }

  async function changeRole(user: ManagedUser, role: ManagedRole) {
    if (role === user.role) return;
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const updated = await updateManagedUser(user.id, { role });
      setUsers((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSuccess('Rôle modifié.');
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : 'Modification impossible.');
    } finally {
      setSaving(false);
    }
  }

  async function setActive(user: ManagedUser, active: boolean) {
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const updated = await updateManagedUser(user.id, { active });
      setUsers((current) => current.map((item) => item.id === updated.id ? updated : item));
      if (user.pendingApproval) setSuccess(active ? `Inscription de ${user.displayName} acceptée.` : `Inscription de ${user.displayName} refusée.`);
      else setSuccess(updated.active ? 'Compte activé.' : 'Compte désactivé.');
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : 'Modification impossible.');
    } finally {
      setSaving(false);
    }
  }

  // Mission 24C (M24A-05) : réinitialisation du mot de passe d'un autre compte ; le serveur ferme
  // toutes ses sessions. Son propre mot de passe se change depuis « Changer mon mot de passe ».
  async function submitPasswordReset(event: FormEvent<HTMLFormElement>, user: ManagedUser) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const password = String(new FormData(formElement).get('newPassword') ?? '');
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await resetManagedUserPassword(user.id, password);
      formElement.reset();
      setResetUserId(null);
      setSuccess(`Mot de passe réinitialisé pour ${user.displayName}. Ses sessions ont été fermées.`);
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : 'Réinitialisation impossible.');
    } finally {
      setSaving(false);
    }
  }

  // Mission AUTH-04 : les inscriptions à traiter passent en tête de liste.
  const pending = users.filter((user) => user.pendingApproval);
  const ordered = [...pending, ...users.filter((user) => !user.pendingApproval)];

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        actions={!loadError && <button
          aria-expanded={showForm}
          className={buttonPrimary}
          onClick={() => setShowForm((current) => !current)}
          type="button"
        >
          Ajouter un utilisateur
        </button>}
        description={<p>Comptes, rôles et activation. Seuls les administrateurs accèdent à cet espace.</p>}
        eyebrow="Administration"
        title="Gestion des utilisateurs"
      />

      {error && <Notice className="mt-5" tone="error">{error}</Notice>}
      {success && <Notice className="mt-5" tone="success">{success}</Notice>}

      {pending.length > 0 && (
        <Notice className="mt-5" tone="info">
          {pending.length === 1 ? 'Une demande d’inscription attend' : `${pending.length} demandes d’inscription attendent`} votre décision.
          Vérifiez l’adresse et le rôle avant d’accepter.
        </Notice>
      )}

      {showForm && (
        <form className="mt-6 grid gap-4 surface p-5 sm:grid-cols-2" onSubmit={submitUser}>
          <label className={labelClass}>Email
            <input className={inputClass} name="email" type="email" required maxLength={254} />
          </label>
          <label className={labelClass}>Nom affiché
            <input className={inputClass} name="displayName" required maxLength={100} />
          </label>
          <label className={labelClass}>Mot de passe
            <input className={inputClass} name="password" type="password" required minLength={12} maxLength={128} />
          </label>
          <label className={labelClass}>Rôle
            <select className={inputClass} name="role" defaultValue="viewer">
              <option value="admin">Administrateur</option>
              <option value="analyst">Analyste</option>
              <option value="viewer">Consultation</option>
            </select>
          </label>
          <div className="sm:col-span-2">
            <button className={buttonPrimary} disabled={saving} type="submit">
              {saving ? 'Création…' : 'Créer l’utilisateur'}
            </button>
          </div>
        </form>
      )}

      <section className="mt-6 surface p-5">
        {loading
          ? <LoadingState>Chargement des utilisateurs…</LoadingState>
          : loadError
            ? <ErrorState onRetry={() => void loadUsers()}>{loadError}</ErrorState>
            : users.length === 0
              ? <EmptyState icon={UsersIcon} title="Aucun compte utilisateur.">Créez un premier compte avec le bouton « Ajouter un utilisateur ».</EmptyState>
              : (
            <div className={tableScrollClass}>
            <table aria-label="Comptes utilisateurs" className={`${tableClass} min-w-[900px]`}>
              <thead>
                <tr className={tableHeadRowClass}>
                  <th className={thClass} scope="col">Utilisateur</th>
                  <th className={thClass} scope="col">Rôle</th>
                  <th className={thClass} scope="col">État</th>
                  <th className={thClass} scope="col">Dernière connexion</th>
                  <th className={thClass} scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {ordered.map((user) => (
                  <tr className={tableRowClass} key={user.id}>
                    <td className="max-w-72 px-3 py-3">
                      <span className="block truncate font-medium text-slate-100" title={user.displayName}>{user.displayName}</span>
                      <span className="block truncate text-xs text-slate-400" title={user.email}>{user.email}</span>
                    </td>
                    <td className="px-3 py-3">
                      <select
                        aria-label={`Rôle de ${user.displayName}`}
                        className={compactFieldClass}
                        disabled={saving}
                        onChange={(event) => void changeRole(user, event.target.value as ManagedRole)}
                        value={user.role}
                      >
                        <option value="admin">Administrateur</option>
                        <option value="analyst">Analyste</option>
                        <option value="viewer">Consultation</option>
                      </select>
                    </td>
                    <td className="px-3 py-3"><AccountStatusBadge active={user.active} pending={user.pendingApproval ?? false} /></td>
                    <td className="whitespace-nowrap px-3 py-3">{formatLastLogin(user.lastLoginAt)}</td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        <button
                          className={`${user.pendingApproval ? buttonPrimarySmall : user.active ? buttonDangerSmall : buttonSecondarySmall} h-8 min-w-28`}
                          disabled={saving}
                          onClick={() => void setActive(user, !user.active)}
                          type="button"
                        >
                          {user.active ? <ForbiddenIcon className={actionIconClass} /> : <CheckIcon className={actionIconClass} />}
                          {user.pendingApproval ? 'Accepter' : user.active ? 'Désactiver' : 'Activer'}
                        </button>
                        {user.pendingApproval && (
                          <button className={`${buttonDangerSmall} h-8 min-w-28`} disabled={saving} onClick={() => void setActive(user, false)} type="button">
                            <CloseIcon className={actionIconClass} />
                            Refuser
                          </button>
                        )}
                        {/* Son propre mot de passe se change avec l'actuel, depuis « Mon compte ». */}
                        {user.id === currentUser?.id && (
                          <Link
                            aria-label="Changer mon mot de passe"
                            className={`${buttonSecondarySmall} h-8`}
                            title="Changer mon mot de passe"
                            to="/account/password"
                          >
                            <KeyIcon className={actionIconClass} />
                            Mot de passe
                          </Link>
                        )}
                        {user.id !== currentUser?.id && !user.pendingApproval && (
                          <button
                            aria-expanded={resetUserId === user.id}
                            aria-label="Réinitialiser le mot de passe"
                            className={`${buttonSecondarySmall} h-8`}
                            disabled={saving}
                            onClick={() => setResetUserId((current) => current === user.id ? null : user.id)}
                            title="Réinitialiser le mot de passe"
                            type="button"
                          >
                            <KeyIcon className={actionIconClass} />
                            Mot de passe
                          </button>
                        )}
                      </div>
                      {resetUserId === user.id && (
                        <form className="mt-2 flex items-center gap-2" onSubmit={(event) => void submitPasswordReset(event, user)}>
                          <input
                            aria-label={`Nouveau mot de passe de ${user.displayName}`}
                            autoComplete="new-password"
                            className={`${compactFieldClass} h-8 w-40`}
                            maxLength={128}
                            minLength={12}
                            name="newPassword"
                            required
                            type="password"
                          />
                          <button className={`${buttonPrimarySmall} h-8`} disabled={saving} type="submit">
                            Enregistrer
                          </button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
      </section>
    </div>
  );
}
