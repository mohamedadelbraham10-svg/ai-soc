import { useEffect, useState } from 'react';
import { GoogleIcon } from '../../components/icons';
import { ApiError, apiRequest } from '../../lib/api';
import { goTo } from '../../lib/google';

// Mission AUTH-02 : bouton de connexion Google, affiché seulement si le serveur la propose. Aucun
// script de Google n'est chargé : le navigateur quitte simplement le site, puis y revient.
export default function GoogleSignIn() {
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest<{ available?: boolean }>('/auth/google')
      .then((result) => { if (active) setAvailable(result.available === true); })
      // Sans réponse, le bouton reste absent : la connexion par mot de passe n'est pas gênée.
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  if (!available) return null;

  async function start() {
    setError('');
    setLeaving(true);
    try {
      goTo((await apiRequest<{ url: string }>('/auth/google/start', { method: 'POST' })).url);
    } catch (requestError) {
      setLeaving(false);
      setError(requestError instanceof ApiError && requestError.code === 'GOOGLE_RATE_LIMITED'
        ? 'Trop de tentatives. Réessayez plus tard.'
        : 'Connexion avec Google impossible. Réessayez.');
    }
  }

  return (
    <div className="mt-6">
      <div className="flex items-center gap-3 text-xs text-slate-400">
        <span aria-hidden="true" className="h-px flex-1 bg-slate-700/70" />ou<span aria-hidden="true" className="h-px flex-1 bg-slate-700/70" />
      </div>
      <button
        className="mt-5 flex w-full items-center justify-center gap-3 rounded-lg border border-slate-600 bg-white px-4 py-2.5 font-semibold text-slate-800 outline-none transition hover:bg-slate-100 focus-visible:ring-4 focus-visible:ring-cyan-400/40 disabled:cursor-wait disabled:opacity-60"
        disabled={leaving}
        onClick={() => void start()}
        type="button"
      >
        <GoogleIcon className="h-5 w-5" />
        {leaving ? 'Ouverture de Google…' : 'Continuer avec Google'}
      </button>
      <p className="mt-3 text-center text-xs leading-5 text-slate-400">Première visite ? Ce bouton envoie une demande d’inscription à l’administrateur.</p>
      {error && <p className="mt-3 text-sm text-rose-300" role="alert">{error}</p>}
    </div>
  );
}
