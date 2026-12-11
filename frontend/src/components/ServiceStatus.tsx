import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';

// Indicateur de disponibilité affiché dans la barre latérale.
// Il reflète exclusivement le résultat réel de GET /api/v1/health, route qui vérifie le backend et
// sa connexion MongoDB (ping). Le service ML n'est PAS couvert : aucune route de santé ML n'est
// exposée par l'API, et rien n'est simulé à sa place.

/** Intervalle entre deux vérifications (ms). */
const HEALTH_CHECK_INTERVAL_MS = 60_000;

type HealthState =
  | { status: 'checking'; checkedAt: null }
  | { status: 'up' | 'down'; checkedAt: Date };

const timeFormat = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });

const presentation = {
  checking: { label: 'Vérification…', dot: 'bg-slate-500', text: 'text-slate-300' },
  up: { label: 'Opérationnels', dot: 'bg-emerald-400 animate-pulse-soft shadow-[0_0_8px_1px_rgb(52_211_153/0.6)]', text: 'text-emerald-300' },
  down: { label: 'Injoignables', dot: 'bg-rose-400', text: 'text-rose-300' },
} as const;

export default function ServiceStatus() {
  const [health, setHealth] = useState<HealthState>({ status: 'checking', checkedAt: null });
  // Une seule vérification à la fois : pas de requêtes simultanées si le serveur tarde à répondre.
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    let mounted = true;

    function check() {
      if (inFlight.current || document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      inFlight.current = controller;
      apiRequest<{ status?: string }>('/health', { signal: controller.signal })
        .then((result) => {
          if (mounted) setHealth({ status: result?.status === 'ok' ? 'up' : 'down', checkedAt: new Date() });
        })
        .catch((error: unknown) => {
          // Annulation au démontage : aucun état à mettre à jour.
          if (error instanceof DOMException && error.name === 'AbortError') return;
          if (mounted) setHealth({ status: 'down', checkedAt: new Date() });
        })
        .finally(() => {
          if (inFlight.current === controller) inFlight.current = null;
        });
    }

    function checkWhenVisible() {
      if (document.visibilityState === 'visible') check();
    }

    check();
    const timer = window.setInterval(check, HEALTH_CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', checkWhenVisible);

    // Démontage (déconnexion, expiration de session) : arrêt du minuteur et de la requête en cours.
    return () => {
      mounted = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkWhenVisible);
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, []);

  const view = presentation[health.status];
  return (
    <div
      className="rounded-lg border border-slate-800/80 bg-slate-950/50 px-3 py-2.5 text-xs"
      title="Résultat de GET /api/v1/health : backend et base MongoDB. Le service ML n’est pas vérifié par cet indicateur."
    >
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${view.dot}`} />
        <span className="font-medium text-slate-200">Backend et MongoDB</span>
      </div>
      <p className="mt-1 pl-4 text-slate-400">
        <span aria-live="polite" className={`font-semibold ${view.text}`}>{view.label}</span>
        {health.checkedAt && <> · vérifié à {timeFormat.format(health.checkedAt)}</>}
      </p>
      <p className="mt-0.5 pl-4 text-slate-400">Service ML non vérifié ici</p>
    </div>
  );
}
