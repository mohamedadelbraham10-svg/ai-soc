import type { ComponentType, SVGProps } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ActivityIcon, AlertIcon, ArrowRightIcon, SparkIcon, UploadIcon } from '../../components/icons';
import { Notice } from '../../components/states';
import { PageHeader } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { roleLabels } from '../../lib/roles';
import DashboardSummary from './DashboardSummary';

type Shortcut = {
  to: string;
  title: string;
  description: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
};

export default function DashboardPage() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return null;
  const deniedPage = (location.state as { accessDenied?: string } | null)?.accessDenied;

  const canImport = user.role === 'admin' || user.role === 'analyst';
  const shortcuts: Shortcut[] = [
    { to: '/alerts', title: 'Traiter les alertes', description: 'Prise en charge, investigation et résolution.', icon: AlertIcon },
    { to: '/events', title: 'Explorer les événements', description: 'Filtrer et examiner les flux importés.', icon: ActivityIcon },
    { to: '/predictions', title: 'Consulter les analyses', description: 'Scores du modèle et signaux d’anomalie.', icon: SparkIcon },
    canImport
      ? { to: '/imports', title: 'Importer des données', description: 'CSV ou JSON Lines, validés par le serveur.', icon: UploadIcon }
      : { to: '/imports', title: 'Historique des imports', description: 'Fichiers importés et erreurs de validation.', icon: UploadIcon },
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        description={<p><span className="text-slate-200">Bonjour {user.displayName}.</span> Rôle : <span className="font-medium text-cyan-300">{roleLabels[user.role]}</span>.</p>}
        eyebrow="Centre des opérations de sécurité"
        title="Tableau de bord"
      />

      {deniedPage && (
        <Notice className="mt-6" tone="warning">
          <strong className="font-semibold">Accès refusé.</strong> La page « {deniedPage} » est réservée aux administrateurs.
        </Notice>
      )}

      <nav aria-label="Accès rapides" className="mt-6">
        <ul className="stagger grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {shortcuts.map(({ to, title, description, icon: ShortcutIcon }) => (
            <li key={to}>
              <Link
                className="surface surface-hover group flex h-full items-start gap-4 overflow-hidden p-4 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                to={to}
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-cyan-400/20 to-indigo-500/15 text-cyan-300 ring-1 ring-inset ring-cyan-400/25 transition duration-300 group-hover:scale-110 group-hover:shadow-[0_0_18px_-2px_rgb(34_211_238/0.5)]">
                  <ShortcutIcon className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2 text-sm font-semibold text-white">
                    {title}
                    <ArrowRightIcon className="h-4 w-4 shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-cyan-300" />
                  </span>
                  <span className="mt-1 block text-xs leading-5 text-slate-400">{description}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <DashboardSummary />
    </div>
  );
}
