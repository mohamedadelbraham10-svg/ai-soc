import { useEffect, useState, type FormEvent } from 'react';
import { ErrorState, LoadingState, Notice } from '../../components/states';
import { buttonPrimary, buttonSecondary, inputClass, labelClass } from '../../components/styles';
import { PageHeader } from '../../components/ui';
import { ApiError, apiRequest } from '../../lib/api';
import { useAuth } from '../../lib/auth';

// Mission AUTH-03 : changement d'adresse e-mail. Le mot de passe actuel est exigé, puis un code
// envoyé à la nouvelle adresse prouve qu'elle appartient bien à l'utilisateur.

type Pending = { maskedEmail: string; expiresInSeconds: number };
type Availability = { available: boolean; pending: Pending | null };

const messages: Record<string, string> = {
  EMAIL_UNCHANGED: 'Cette adresse est déjà celle de votre compte.',
  EMAIL_CHANGE_RATE_LIMITED: 'Trop de tentatives. Réessayez plus tard.',
  EMAIL_CHANGE_RESTART_REQUIRED: 'Cette demande n’est plus valable. Recommencez.',
  PASSWORD_RATE_LIMITED: 'Trop de tentatives. Réessayez plus tard.',
  VALIDATION_ERROR: 'Vérifiez l’adresse saisie.',
};
/** Codes qui mettent fin à la demande en cours : retour au formulaire. */
const interruptions = new Set(['EMAIL_CHANGE_RESTART_REQUIRED', 'EMAIL_CHANGE_RATE_LIMITED', 'EMAIL_ALREADY_EXISTS']);

function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Modification impossible. Réessayez.';
  return (error.code && messages[error.code]) || error.message;
}

export default function ChangeEmailPage() {
  const { user, refreshSession } = useAuth();
  const [state, setState] = useState<Availability | null>(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [delivery, setDelivery] = useState<'sent' | 'failed'>('sent');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest<Availability>('/auth/email')
      .then((result) => { if (active) setState(result); })
      .catch((requestError: unknown) => { if (active) setLoadError(messageFor(requestError)); });
    return () => { active = false; };
  }, [attempt]);

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const result = await apiRequest<{ pending: Pending; delivery: 'sent' | 'failed' }>('/auth/email', {
        method: 'POST',
        body: JSON.stringify({ newEmail: String(form.get('newEmail') ?? '').trim(), currentPassword: String(form.get('currentPassword') ?? '') }),
      });
      setCode('');
      setDelivery(result.delivery);
      setState({ available: true, pending: result.pending });
    } catch (requestError) {
      setError(messageFor(requestError));
    } finally {
      setBusy(false);
    }
  }

  async function confirmCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest<void>('/auth/email/confirm', { method: 'POST', body: JSON.stringify({ code }) });
      await refreshSession();
      setState({ available: true, pending: null });
      setSuccess('Adresse e-mail modifiée. Les autres sessions de ce compte ont été fermées.');
    } catch (requestError) {
      setError(messageFor(requestError));
      setCode('');
      if (requestError instanceof ApiError && requestError.code && interruptions.has(requestError.code)) {
        setState({ available: true, pending: null });
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setError('');
    setBusy(true);
    try {
      await apiRequest<void>('/auth/email', { method: 'DELETE' });
      setState({ available: true, pending: null });
    } catch (requestError) {
      setError(messageFor(requestError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        description={<p>Adresse actuelle : <span className="break-all font-medium text-slate-200">{user?.email}</span></p>}
        eyebrow="Mon compte"
        title="Changer mon adresse e-mail"
      />

      {!state && !loadError && <LoadingState className="mt-6">Chargement…</LoadingState>}
      {loadError && (
        <ErrorState className="mt-6" onRetry={() => { setLoadError(''); setAttempt((value) => value + 1); }}>{loadError}</ErrorState>
      )}
      {state && !state.available && (
        <Notice className="mt-6" tone="info">
          Cette fonction n’est pas disponible : l’envoi d’e-mails n’est pas configuré sur ce serveur.
        </Notice>
      )}
      {success && <Notice className="mt-6" tone="success">{success}</Notice>}

      {state?.available && !state.pending && (
        <form className="mt-6 grid gap-4 surface p-5" onSubmit={requestCode}>
          <label className={labelClass}>Nouvelle adresse e-mail
            <input autoComplete="email" className={inputClass} maxLength={254} name="newEmail" required type="email" />
          </label>
          <label className={labelClass}>Mot de passe actuel
            <input autoComplete="current-password" className={inputClass} maxLength={128} name="currentPassword" required type="password" />
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          <button className={buttonPrimary} disabled={busy} type="submit">{busy ? 'Envoi…' : 'Recevoir un code'}</button>
        </form>
      )}

      {state?.pending && (
        <form className="mt-6 grid gap-4 surface p-5" onSubmit={confirmCode}>
          {delivery === 'failed' ? (
            <Notice tone="warning">Le message n’a pas pu être envoyé. Recommencez dans un instant.</Notice>
          ) : (
            <p className="text-sm leading-6 text-slate-300">
              Un message a été envoyé à <span className="font-medium text-white">{state.pending.maskedEmail}</span>.
              Saisissez le code qu’il contient, valable {Math.max(1, Math.ceil(state.pending.expiresInSeconds / 60))} minutes.
              Votre adresse ne change pas avant cette étape.
            </p>
          )}
          <label className={labelClass}>Code de confirmation
            <input
              autoComplete="one-time-code"
              className={`${inputClass} text-center font-mono text-xl tracking-[0.4em]`}
              inputMode="numeric"
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              required
              type="text"
              value={code}
            />
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex flex-wrap gap-3">
            <button className={buttonPrimary} disabled={busy || code.length !== 6} type="submit">{busy ? 'Vérification…' : 'Confirmer l’adresse'}</button>
            <button className={buttonSecondary} disabled={busy} onClick={() => void cancel()} type="button">Annuler</button>
          </div>
        </form>
      )}
    </div>
  );
}
