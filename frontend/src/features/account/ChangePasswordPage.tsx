import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, apiRequest } from '../../lib/api';

// Mission 24C (M24A-05) : changement de mot de passe par l'utilisateur connecté. L'ancien mot de
// passe est exigé ; les autres sessions du compte sont fermées par le serveur.
export default function ChangePasswordPage() {
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const currentPassword = String(form.get('currentPassword') ?? '');
    const newPassword = String(form.get('newPassword') ?? '');
    setError('');
    setSuccess('');
    if (newPassword !== String(form.get('confirmPassword') ?? '')) {
      setError('Les deux saisies du nouveau mot de passe sont différentes.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest<void>('/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      formElement.reset();
      setSuccess('Mot de passe modifié. Les autres sessions de ce compte ont été fermées.');
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : 'Modification impossible.');
    } finally {
      setSaving(false);
    }
  }

  const inputClass = 'mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2';
  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-md">
        <Link className="text-sm text-cyan-300 underline" to="/">Retour à l'accueil</Link>
        <h1 className="mt-4 text-3xl font-semibold">Changer mon mot de passe</h1>
        <p className="mt-2 text-sm text-slate-400">De 12 à 128 caractères, différent du mot de passe actuel.</p>

        <form className="mt-6 grid gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5" onSubmit={submit}>
          <label className="text-sm">Mot de passe actuel
            <input autoComplete="current-password" className={inputClass} maxLength={128} name="currentPassword" required type="password" />
          </label>
          <label className="text-sm">Nouveau mot de passe
            <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="newPassword" required type="password" />
          </label>
          <label className="text-sm">Confirmer le nouveau mot de passe
            <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="confirmPassword" required type="password" />
          </label>
          {error && <p className="text-sm text-rose-300" role="alert">{error}</p>}
          {success && <p className="text-sm text-emerald-300" role="status">{success}</p>}
          <button className="rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50" disabled={saving} type="submit">
            {saving ? 'Modification…' : 'Modifier le mot de passe'}
          </button>
        </form>
      </div>
    </main>
  );
}
