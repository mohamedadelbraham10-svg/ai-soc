import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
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

function formatDate(value?: string): string {
  return value
    ? new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
    : 'Jamais';
}

function loadErrorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Impossible de charger les utilisateurs.';
}

export default function AdminPage() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const { user: currentUser } = useAuth();

  /** Rechargement explicite (après une création), déclenché par une action de l'utilisateur. */
  async function loadUsers() {
    setLoading(true);
    setError('');
    try {
      setUsers(await fetchManagedUsers());
    } catch (requestError) {
      setError(loadErrorMessage(requestError));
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
      .catch((requestError: unknown) => { if (active) setError(loadErrorMessage(requestError)); })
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

  async function toggleActive(user: ManagedUser) {
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const updated = await updateManagedUser(user.id, { active: !user.active });
      setUsers((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSuccess(updated.active ? 'Compte activé.' : 'Compte désactivé.');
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

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <Link className="text-sm text-cyan-300 underline" to="/">Retour à l'accueil</Link>
        <header className="mt-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC · Administration</p>
            <h1 className="mt-2 text-3xl font-semibold">Gestion des utilisateurs</h1>
          </div>
          <button
            className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950"
            onClick={() => setShowForm((current) => !current)}
            type="button"
          >
            Ajouter un utilisateur
          </button>
        </header>

        {error && <p className="mt-5 text-sm text-rose-300" role="alert">{error}</p>}
        {success && <p className="mt-5 text-sm text-emerald-300" role="status">{success}</p>}

        {showForm && (
          <form className="mt-6 grid gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5 sm:grid-cols-2" onSubmit={submitUser}>
            <label className="text-sm">Email
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" name="email" type="email" required maxLength={254} />
            </label>
            <label className="text-sm">Nom affiché
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" name="displayName" required maxLength={100} />
            </label>
            <label className="text-sm">Mot de passe
              <input className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" name="password" type="password" required minLength={12} maxLength={128} />
            </label>
            <label className="text-sm">Rôle
              <select className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" name="role" defaultValue="viewer">
                <option value="admin">Administrateur</option>
                <option value="analyst">Analyste</option>
                <option value="viewer">Consultation</option>
              </select>
            </label>
            <div className="sm:col-span-2">
              <button className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50" disabled={saving} type="submit">
                {saving ? 'Création…' : 'Créer l’utilisateur'}
              </button>
            </div>
          </form>
        )}

        <section className="mt-6 overflow-x-auto rounded-xl border border-slate-800 bg-slate-900 p-5">
          {loading
            ? <p className="text-sm text-slate-400" role="status">Chargement des utilisateurs…</p>
            : (
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-800 text-xs uppercase text-slate-500">
                    <th className="px-3 py-3">Utilisateur</th>
                    <th className="px-3 py-3">Email</th>
                    <th className="px-3 py-3">Rôle</th>
                    <th className="px-3 py-3">État</th>
                    <th className="px-3 py-3">Dernière connexion</th>
                    <th className="px-3 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr className="border-b border-slate-800/70" key={user.id}>
                      <td className="px-3 py-3">{user.displayName}</td>
                      <td className="px-3 py-3">{user.email}</td>
                      <td className="px-3 py-3">
                        <select
                          aria-label={`Rôle de ${user.displayName}`}
                          className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1"
                          disabled={saving}
                          onChange={(event) => void changeRole(user, event.target.value as ManagedRole)}
                          value={user.role}
                        >
                          <option value="admin">Administrateur</option>
                          <option value="analyst">Analyste</option>
                          <option value="viewer">Consultation</option>
                        </select>
                      </td>
                      <td className="px-3 py-3">{user.active ? 'Actif' : 'Désactivé'}</td>
                      <td className="px-3 py-3">{formatDate(user.lastLoginAt)}</td>
                      <td className="px-3 py-3">
                        <button
                          className="rounded border border-slate-600 px-3 py-1.5 text-xs disabled:opacity-50"
                          disabled={saving}
                          onClick={() => void toggleActive(user)}
                          type="button"
                        >
                          {user.active ? 'Désactiver' : 'Activer'}
                        </button>
                        {user.id !== currentUser?.id && (
                          <button
                            className="ml-2 rounded border border-slate-600 px-3 py-1.5 text-xs disabled:opacity-50"
                            disabled={saving}
                            onClick={() => setResetUserId((current) => current === user.id ? null : user.id)}
                            type="button"
                          >
                            Réinitialiser le mot de passe
                          </button>
                        )}
                        {resetUserId === user.id && (
                          <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => void submitPasswordReset(event, user)}>
                            <input
                              aria-label={`Nouveau mot de passe de ${user.displayName}`}
                              autoComplete="new-password"
                              className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1"
                              maxLength={128}
                              minLength={12}
                              name="newPassword"
                              required
                              type="password"
                            />
                            <button className="rounded bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50" disabled={saving} type="submit">
                              Enregistrer
                            </button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </section>
      </div>
    </main>
  );
}
