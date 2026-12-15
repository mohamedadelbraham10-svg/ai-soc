import { useEffect, useState, type FormEvent } from 'react';
import { ErrorState, LoadingState, Notice, type NoticeTone } from '../../components/states';
import { buttonPrimary, buttonSecondary, inputClass, labelClass } from '../../components/styles';
import { PageHeader } from '../../components/ui';
import { Link as RouterLink } from 'react-router-dom';
import { ApiError, apiRequest } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { clearGoogleResult, googleResult, goTo } from '../../lib/google';

// Mission AUTH-02 : liaison et retrait du compte Google de l'utilisateur connecté.

type Link = { available: boolean; linked: boolean; email: string | null };
type Message = { tone: NoticeTone; text: string };

const results: Record<string, Message> = {
  linked: { tone: 'success', text: 'Compte Google lié. Vous pouvez maintenant l’utiliser pour vous connecter.' },
  taken: { tone: 'error', text: 'Ce compte Google est déjà lié à un autre compte AI-SOC.' },
  cancelled: { tone: 'info', text: 'Liaison annulée.' },
  error: { tone: 'error', text: 'La liaison n’a pas abouti. Recommencez.' },
};

function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Opération impossible. Réessayez.';
  switch (error.code) {
    case 'PASSWORD_RATE_LIMITED': return 'Trop de tentatives. Réessayez plus tard.';
    case 'PASSWORD_REQUIRED': return 'Choisissez d’abord un mot de passe : sans lui, vous ne pourriez plus vous connecter.';
    case 'GOOGLE_ALREADY_LINKED': return 'Un compte Google est déjà lié. Retirez-le d’abord.';
    default: return error.message;
  }
}

export default function GoogleAccountPage() {
  const passwordless = useAuth().user?.passwordless === true;
  const [link, setLink] = useState<Link | null>(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState<Message | undefined>(() => results[googleResult()]);
  const [busy, setBusy] = useState(false);

  useEffect(clearGoogleResult, []);
  useEffect(() => {
    let active = true;
    apiRequest<Link>('/auth/google/link')
      .then((result) => { if (active) setLink(result); })
      .catch((requestError: unknown) => { if (active) setLoadError(messageFor(requestError)); });
    return () => { active = false; };
  }, [attempt]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const currentPassword = String(new FormData(event.currentTarget).get('currentPassword') ?? '');
    setMessage(undefined);
    setBusy(true);
    try {
      goTo((await apiRequest<{ url: string }>('/auth/google/link', { method: 'POST', body: JSON.stringify({ currentPassword }) })).url);
    } catch (requestError) {
      setBusy(false);
      setMessage({ tone: 'error', text: messageFor(requestError) });
    }
  }

  async function remove() {
    setMessage(undefined);
    setBusy(true);
    try {
      await apiRequest<void>('/auth/google/link', { method: 'DELETE' });
      setLink({ available: true, linked: false, email: null });
      setMessage({ tone: 'success', text: 'Compte Google retiré. Les autres sessions de ce compte ont été fermées.' });
    } catch (requestError) {
      setMessage({ tone: 'error', text: messageFor(requestError) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        description={<p>Un second moyen de vous connecter, en plus de votre mot de passe.</p>}
        eyebrow="Mon compte"
        title="Compte Google"
      />

      {message && <Notice className="mt-6" tone={message.tone}>{message.text}</Notice>}
      {!link && !loadError && <LoadingState className="mt-6">Chargement…</LoadingState>}
      {loadError && (
        <ErrorState className="mt-6" onRetry={() => { setLoadError(''); setAttempt((value) => value + 1); }}>{loadError}</ErrorState>
      )}
      {link && !link.available && (
        <Notice className="mt-6" tone="info">La connexion avec Google n’est pas configurée sur ce serveur.</Notice>
      )}

      {link?.available && link.linked && (
        <section className="mt-6 grid gap-4 surface p-5">
          <p className="text-sm leading-6 text-slate-300">
            Compte lié{link.email && <> : <span className="break-all font-medium text-white">{link.email}</span></>}.
          </p>
          {passwordless ? (
            <>
              <Notice tone="warning">
                Votre compte a été créé avec Google et n’a pas encore de mot de passe. Si ce compte Google est retiré ou supprimé, vous ne pourrez plus vous connecter.
              </Notice>
              <RouterLink className={buttonPrimary} to="/account/password">Choisir un mot de passe</RouterLink>
            </>
          ) : (
            <>
              <p className="text-sm leading-6 text-slate-400">
                Le retrait ferme vos autres sessions. Changer de mot de passe retire aussi ce compte Google.
              </p>
              <button className={buttonSecondary} disabled={busy} onClick={() => void remove()} type="button">
                {busy ? 'Retrait…' : 'Retirer ce compte Google'}
              </button>
            </>
          )}
        </section>
      )}

      {link?.available && !link.linked && (
        <form className="mt-6 grid gap-4 surface p-5" onSubmit={start}>
          <p className="text-sm leading-6 text-slate-400">
            Confirmez votre mot de passe, puis choisissez votre compte sur la page de Google. Votre rôle et votre adresse AI-SOC ne changent pas.
          </p>
          <label className={labelClass}>Mot de passe actuel
            <input autoComplete="current-password" className={inputClass} maxLength={128} name="currentPassword" required type="password" />
          </label>
          <button className={buttonPrimary} disabled={busy} type="submit">{busy ? 'Ouverture de Google…' : 'Lier un compte Google'}</button>
        </form>
      )}
    </div>
  );
}
