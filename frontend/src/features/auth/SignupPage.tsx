import { useState, type FormEvent } from 'react';
import { Notice } from '../../components/states';
import { buttonPrimary, inputClass, labelClass } from '../../components/styles';
import { ApiError, apiRequest } from '../../lib/api';
import { PublicPage } from './PasswordResetPages';

// Mission AUTH-05 : demande d'inscription avec nom, adresse et mot de passe. Le compte reste inactif
// jusqu'à la décision d'un administrateur. Le message est le même si l'adresse est déjà utilisée.

function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Inscription impossible. Réessayez.';
  switch (error.code) {
    case 'SIGNUP_RATE_LIMITED': return 'Trop de demandes. Réessayez plus tard.';
    case 'SIGNUP_FULL': return 'Les inscriptions sont momentanément suspendues : trop de demandes attendent une validation. Contactez un administrateur.';
    case 'VALIDATION_ERROR': return 'Vérifiez les informations saisies.';
    default: return error.message;
  }
}

export default function SignupPage() {
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password') ?? '');
    setError('');
    if (password !== String(form.get('confirmation') ?? '')) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest('/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ displayName: String(form.get('displayName') ?? '').trim(), email: String(form.get('email') ?? '').trim(), password }),
      });
      setSent(true);
    } catch (requestError) {
      setError(messageFor(requestError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicPage title="S’inscrire">
      {sent ? (
        <Notice className="mt-6" tone="success">
          Demande envoyée. Un administrateur doit valider votre compte avant votre première connexion.
        </Notice>
      ) : (
        <form className="mt-6 grid gap-4" onSubmit={submit}>
          <p className="text-sm leading-6 text-slate-400">
            Votre compte sera créé en consultation seule et activé après validation par un administrateur.
          </p>
          <label className={labelClass}>Nom
            <input autoComplete="name" className={inputClass} maxLength={100} name="displayName" required />
          </label>
          <label className={labelClass}>Adresse email
            <input autoComplete="email" className={inputClass} maxLength={254} name="email" required type="email" />
          </label>
          <label className={labelClass}>Mot de passe
            <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="password" required type="password" />
          </label>
          <label className={labelClass}>Confirmer le mot de passe
            <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="confirmation" required type="password" />
          </label>
          <p className="-mt-2 text-xs text-slate-400">12 caractères au minimum.</p>
          {error && <Notice tone="error">{error}</Notice>}
          <button className={buttonPrimary} disabled={busy} type="submit">{busy ? 'Envoi…' : 'Envoyer la demande'}</button>
        </form>
      )}
    </PublicPage>
  );
}
