import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ErrorState, LoadingState, Notice } from '../../components/states';
import { buttonPrimary, inputClass, labelClass } from '../../components/styles';
import { BrandMark } from '../../components/ui';
import { ApiError, apiRequest } from '../../lib/api';

// Mission AUTH-03 : mot de passe oublié. La page ne dit jamais si un compte existe.

function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Opération impossible. Réessayez.';
  switch (error.code) {
    case 'RESET_RATE_LIMITED': return 'Trop de tentatives. Réessayez plus tard.';
    case 'INVALID_RESET_TOKEN': return 'Ce lien n’est plus valable. Demandez un nouveau lien.';
    case 'VALIDATION_ERROR': return 'Vérifiez les informations saisies.';
    default: return error.message;
  }
}

const linkClass = 'rounded text-sm font-medium text-cyan-300 outline-none transition hover:text-cyan-100 focus-visible:ring-2 focus-visible:ring-cyan-400';

export function PublicPage({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    const previous = document.title;
    document.title = `${title} · AI-SOC`;
    return () => { document.title = previous; };
  }, [title]);
  return (
    <main className="login-backdrop flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-slate-100">
      <div aria-hidden="true" className="app-backdrop" />
      <div className="relative z-10 w-full max-w-md">
        <div className="flex justify-center"><BrandMark /></div>
        <section className="animate-rise mt-8 surface p-8 shadow-2xl shadow-black/40">
          <h1 className="text-2xl font-bold tracking-tight text-white">{title}</h1>
          {children}
          <p className="mt-6"><Link className={linkClass} to="/login">Retour à la connexion</Link></p>
        </section>
      </div>
    </main>
  );
}

export function ForgotPasswordPage() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest<{ available: boolean }>('/auth/password-reset')
      .then((result) => { if (active) setAvailable(result.available); })
      .catch((requestError: unknown) => { if (active) setLoadError(messageFor(requestError)); });
    return () => { active = false; };
  }, [attempt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/auth/password-reset', { method: 'POST', body: JSON.stringify({ email }) });
      setSent(true);
    } catch (requestError) {
      setError(messageFor(requestError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicPage title="Mot de passe oublié">
      {available === null && !loadError && <LoadingState className="mt-6">Chargement…</LoadingState>}
      {loadError && (
        <ErrorState className="mt-6" onRetry={() => { setLoadError(''); setAttempt((value) => value + 1); }}>{loadError}</ErrorState>
      )}
      {available === false && (
        <Notice className="mt-6" tone="info">
          L’envoi d’e-mails n’est pas configuré sur ce serveur. Demandez à un administrateur de réinitialiser votre mot de passe.
        </Notice>
      )}
      {available && sent && (
        <Notice className="mt-6" tone="success">
          Si un compte correspond à cette adresse, un lien valable 15 minutes vient d’être envoyé. Pensez à vérifier vos courriers indésirables.
        </Notice>
      )}
      {available && !sent && (
        <form className="mt-6 grid gap-4" onSubmit={submit}>
          <label className={labelClass}>Adresse email
            <input autoComplete="username" className={inputClass} maxLength={254} name="email" required type="email" />
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          <button className={buttonPrimary} disabled={busy} type="submit">{busy ? 'Envoi…' : 'Recevoir un lien'}</button>
        </form>
      )}
      {available !== null && (
        <p className="mt-6 text-xs leading-5 text-slate-400">
          Administrateurs : par sécurité, aucun lien n’est envoyé. Utilisez la commande <code className="font-mono text-slate-300">npm run auth:reset-admin</code> sur le serveur.
        </p>
      )}
    </PublicPage>
  );
}

/** Le jeton arrive dans le fragment de l'URL : il n'est pas transmis au serveur web. */
function tokenFromHash(): string {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
  return /^[\w-]{43}$/.test(token) ? token : '';
}

export function ResetPasswordPage() {
  const [token] = useState(tokenFromHash);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [invalid, setInvalid] = useState(token === '');
  const [busy, setBusy] = useState(false);

  // Le jeton est retiré de la barre d'adresse et de l'historique dès l'ouverture de la page.
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get('newPassword') ?? '');
    setError('');
    if (newPassword !== String(form.get('confirmPassword') ?? '')) {
      setError('Les deux saisies du nouveau mot de passe sont différentes.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest<void>('/auth/password-reset/confirm', { method: 'POST', body: JSON.stringify({ token, newPassword }) });
      setDone(true);
    } catch (requestError) {
      if (requestError instanceof ApiError && requestError.code === 'INVALID_RESET_TOKEN') setInvalid(true);
      else setError(messageFor(requestError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicPage title="Nouveau mot de passe">
      {done && <Notice className="mt-6" tone="success">Mot de passe remplacé. Toutes vos sessions ont été fermées : reconnectez-vous.</Notice>}
      {invalid && (
        <>
          <Notice className="mt-6" tone="warning">Ce lien est incomplet, expiré ou déjà utilisé.</Notice>
          <p className="mt-4"><Link className={linkClass} to="/forgot-password">Demander un nouveau lien</Link></p>
        </>
      )}
      {!done && !invalid && (
        <form className="mt-6 grid gap-4" onSubmit={submit}>
          <p className="text-sm text-slate-400">De 12 à 128 caractères.</p>
          <label className={labelClass}>Nouveau mot de passe
            <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="newPassword" required type="password" />
          </label>
          <label className={labelClass}>Confirmer le nouveau mot de passe
            <input autoComplete="new-password" className={inputClass} maxLength={128} minLength={12} name="confirmPassword" required type="password" />
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          <button className={buttonPrimary} disabled={busy} type="submit">{busy ? 'Enregistrement…' : 'Enregistrer le mot de passe'}</button>
        </form>
      )}
    </PublicPage>
  );
}
