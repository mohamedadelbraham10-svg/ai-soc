import { useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/ui';
import { Notice } from '../../components/states';
import { ApiError, apiRequest } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { buttonPrimary, inputClass, labelClass } from '../../components/styles';

// Mission 24C (M24A-05) : changement de mot de passe par l'utilisateur connecté. L'ancien mot de
// passe est exigé ; les autres sessions du compte sont fermées par le serveur.
export default function ChangePasswordPage() {
  const { user } = useAuth();
  return user?.passwordless ? <FirstPasswordForm /> : <ChangePasswordForm />;
}

/**
 * Mission AUTH-06 : un compte créé avec Google n'a pas de mot de passe connu. Le serveur n'accepte
 * ce premier choix que peu après la connexion.
 */
function FirstPasswordForm() {
  const { refreshSession } = useAuth();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get('newPassword') ?? '');
    setError('');
    if (newPassword !== String(form.get('confirmPassword') ?? '')) {
      setError('Les deux saisies du mot de passe sont différentes.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest<void>('/auth/password/first', { method: 'POST', body: JSON.stringify({ newPassword }) });
      // La page passe au changement de mot de passe habituel, avec un message de confirmation.
      sessionStorage.setItem('ai-soc.first-password', '1');
      await refreshSession();
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : 'Enregistrement impossible.');
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        description={<p>Votre compte a été créé avec Google. Choisissez un mot de passe pour pouvoir aussi vous connecter sans Google.</p>}
        eyebrow="Mon compte"
        title="Choisir un mot de passe"
      />
      <form className="mt-6 grid gap-4 surface p-5" onSubmit={submit}>
        <p className="text-sm leading-6 text-slate-400">De 12 à 128 caractères. Votre compte Google reste lié.</p>
        <label className={labelClass}>Nouveau mot de passe
          <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="newPassword" required type="password" />
        </label>
        <label className={labelClass}>Confirmer le nouveau mot de passe
          <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="confirmPassword" required type="password" />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
        <button className={buttonPrimary} disabled={saving} type="submit">{saving ? 'Enregistrement…' : 'Enregistrer le mot de passe'}</button>
      </form>
    </div>
  );
}

function ChangePasswordForm() {
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(() => {
    const first = sessionStorage.getItem('ai-soc.first-password') === '1';
    sessionStorage.removeItem('ai-soc.first-password');
    return first ? 'Mot de passe enregistré. Vous pouvez maintenant vous connecter avec votre adresse et ce mot de passe.' : '';
  });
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
