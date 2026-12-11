import { useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/ui';
import { Notice } from '../../components/states';
import { ApiError, apiRequest } from '../../lib/api';
import { buttonPrimary, inputClass, labelClass } from '../../components/styles';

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

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        description={<p>De 12 à 128 caractères, différent du mot de passe actuel.</p>}
        eyebrow="Mon compte"
        title="Changer mon mot de passe"
      />

      <form className="mt-6 grid gap-4 surface p-5" onSubmit={submit}>
        <label className={labelClass}>Mot de passe actuel
          <input autoComplete="current-password" className={inputClass} maxLength={128} name="currentPassword" required type="password" />
        </label>
        <label className={labelClass}>Nouveau mot de passe
          <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="newPassword" required type="password" />
        </label>
        <label className={labelClass}>Confirmer le nouveau mot de passe
          <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="confirmPassword" required type="password" />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
        {success && <Notice tone="success">{success}</Notice>}
        <button className={buttonPrimary} disabled={saving} type="submit">
          {saving ? 'Modification…' : 'Modifier le mot de passe'}
        </button>
      </form>
    </div>
  );
}
