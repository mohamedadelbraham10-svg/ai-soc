import { useEffect, useLayoutEffect, useState, type ComponentType, type SVGProps } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth, type SessionUser } from '../lib/auth';
import { initialsOf, roleLabels } from '../lib/roles';
import {
  ActivityIcon,
  AlertIcon,
  CloseIcon,
  DashboardIcon,
  KeyIcon,
  LinkIcon,
  MailIcon,
  LogoutIcon,
  MenuIcon,
  SparkIcon,
  UploadIcon,
  UsersIcon,
} from './icons';
import AssistantWidget from '../features/assistant/AssistantWidget';
import ServiceStatus from './ServiceStatus';
import { BrandMark } from './ui';

type NavItem = {
  to: string;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Rôles autorisés ; absent = tous les rôles connectés. */
  roles?: SessionUser['role'][];
};

type NavSection = { title: string; items: NavItem[] };

// L'interface ne fait que masquer les entrées : l'API reste seule juge des autorisations.
const sections: NavSection[] = [
  {
    title: 'Supervision',
    items: [
      { to: '/', label: 'Tableau de bord', icon: DashboardIcon },
      { to: '/alerts', label: 'Alertes', icon: AlertIcon },
    ],
  },
  {
    title: 'Investigation',
    items: [
      { to: '/events', label: 'Événements', icon: ActivityIcon },
      { to: '/predictions', label: 'Prédictions', icon: SparkIcon },
      { to: '/imports', label: 'Imports', icon: UploadIcon },
    ],
  },
  {
    title: 'Administration',
    items: [{ to: '/admin', label: 'Utilisateurs', icon: UsersIcon, roles: ['admin'] }],
  },
];

const pageTitles: Array<[prefix: string, title: string]> = [
  ['/alerts', 'Alertes'],
  ['/events', 'Événements'],
  ['/predictions', 'Prédictions'],
  ['/imports', 'Imports'],
  ['/admin', 'Utilisateurs'],
  ['/account/password', 'Mot de passe'],
  ['/account/email', 'Adresse e-mail'],
  ['/account/google', 'Compte Google'],
];

function titleFor(pathname: string): string {
  const match = pageTitles.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  return `${match ? match[1] : 'Tableau de bord'} · AI-SOC`;
}

function navLinkClass({ isActive }: { isActive: boolean }): string {
  const base = 'group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:transition-all';
  return isActive
    ? `${base} bg-gradient-to-r from-cyan-400/15 to-transparent text-cyan-100 before:bg-cyan-300 before:shadow-[0_0_10px_2px_rgb(34_211_238/0.6)]`
    : `${base} text-slate-400 hover:translate-x-0.5 hover:bg-slate-800/60 hover:text-slate-100 before:bg-transparent`;
}

export default function AppLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPath, setMenuPath] = useState(location.pathname);
  const [logoutError, setLogoutError] = useState('');

  // Le menu mobile se referme à chaque changement de page (sans effet intermédiaire).
  if (menuPath !== location.pathname) {
    setMenuPath(location.pathname);
    setMenuOpen(false);
  }

  // Titre posé pendant le rendu validé (effet de mise en page) : jamais de titre périmé visible.
  useLayoutEffect(() => {
    document.title = titleFor(location.pathname);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuOpen(false);
    }
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);

  if (!user) return null;

  async function handleLogout() {
    setLogoutError('');
    try {
      await logout();
    } catch {
      setLogoutError('La session locale a été fermée, mais le serveur n’a pas confirmé la déconnexion.');
    }
  }

  const visibleSections = sections
    .map((section) => ({ ...section, items: section.items.filter((item) => !item.roles || item.roles.includes(user.role)) }))
    .filter((section) => section.items.length > 0);

  return (
    <div className="relative min-h-screen bg-slate-950 text-slate-100">
      <div aria-hidden="true" className="app-backdrop" />
      <a
        className="sr-only z-50 rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
        href="#contenu"
      >
        Aller au contenu
      </a>

      {/* Barre supérieure : petits écrans uniquement. */}
      <div className="sticky top-0 z-40 flex items-center justify-between border-b border-slate-800/80 bg-slate-950/80 px-4 py-3 backdrop-blur lg:hidden">
        <BrandMark />
        <button
          aria-controls="navigation-laterale"
          aria-expanded={menuOpen}
          className="rounded-lg border border-slate-700 p-2 text-slate-300 transition hover:border-cyan-400/50 hover:text-white active:scale-95"
          onClick={() => setMenuOpen((open) => !open)}
          type="button"
        >
          {menuOpen ? <CloseIcon /> : <MenuIcon />}
          <span className="sr-only">{menuOpen ? 'Fermer le menu' : 'Ouvrir le menu'}</span>
        </button>
      </div>

      {menuOpen && (
        // Voile cliquable, purement visuel : le bouton du menu et Échap permettent aussi de fermer.
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-slate-950/70 backdrop-blur-sm lg:hidden"
          onClick={() => setMenuOpen(false)}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-slate-800/80 bg-slate-950/80 shadow-2xl shadow-black/40 backdrop-blur-xl transition-transform duration-300 ease-out lg:translate-x-0 ${menuOpen ? 'translate-x-0' : '-translate-x-full max-lg:invisible'}`}
        id="navigation-laterale"
      >
        <div className="flex h-16 shrink-0 items-center border-b border-slate-800 px-5">
          <BrandMark />
        </div>

        <nav aria-label="Navigation principale" className="flex-1 overflow-y-auto px-3 py-5">
          {visibleSections.map((section) => (
            <div className="mb-6 last:mb-0" key={section.title}>
              <p className="px-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">{section.title}</p>
              <ul className="mt-2 space-y-1">
                {section.items.map(({ to, label, icon: ItemIcon }) => (
                  <li key={to}>
                    <NavLink className={navLinkClass} end={to === '/'} to={to}>
                      <ItemIcon className="h-5 w-5 shrink-0 transition-transform duration-200 group-hover:scale-110" />
                      {label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="border-t border-slate-800/80 bg-slate-950/40 p-4">
          <ServiceStatus />
          <div className="mt-4 flex items-center gap-3">
            <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-gradient-to-br from-cyan-400/25 to-indigo-500/25 text-sm font-semibold text-cyan-100 ring-1 ring-cyan-400/30">
              {initialsOf(user.displayName)}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-white">{user.displayName}</p>
              <p className="truncate text-xs text-slate-400">{roleLabels[user.role]}</p>
            </div>
          </div>
          <div className="mt-4 grid gap-1">
            <NavLink className={navLinkClass} to="/account/email">
              <MailIcon className="h-5 w-5 shrink-0" />
              Adresse e-mail
            </NavLink>
            <NavLink className={navLinkClass} to="/account/google">
              <LinkIcon className="h-5 w-5 shrink-0" />
              Compte Google
            </NavLink>
            <NavLink className={navLinkClass} to="/account/password">
              <KeyIcon className="h-5 w-5 shrink-0" />
              Mot de passe
            </NavLink>
            <button
              className="flex items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/60"
              onClick={handleLogout}
              type="button"
            >
              <LogoutIcon className="h-5 w-5 shrink-0" />
              Se déconnecter
            </button>
          </div>
        </div>
      </aside>

      <div className="relative z-10 lg:pl-72">
        {logoutError && (
          <p className="border-b border-amber-500/30 bg-amber-500/10 px-6 py-3 text-sm text-amber-200" role="alert">{logoutError}</p>
        )}
        {/* Mission AUTH-06 : sans mot de passe, la perte du compte Google fermerait l'accès. */}
        {user?.passwordless && location.pathname !== '/account/password' && (
          <p className="border-b border-amber-500/30 bg-amber-500/10 px-6 py-3 text-sm text-amber-200">
            Votre compte n’a pas encore de mot de passe : sans Google, vous ne pourriez plus vous connecter.{' '}
            <NavLink className="font-semibold underline underline-offset-2 hover:text-amber-100" to="/account/password">Choisir un mot de passe</NavLink>
          </p>
        )}
        <main className="px-4 py-8 sm:px-6 lg:px-10" id="contenu" tabIndex={-1}>
          {/* Animation d'entrée à chaque changement de rubrique. */}
          <div className="animate-rise" key={location.pathname.split('/')[1] ?? ''}>
            <Outlet />
          </div>
        </main>
      </div>
      {/* Mission ASSIST-01 : assistant IA, masqué si le serveur n'a pas de clé Gemini. */}
      <AssistantWidget />
    </div>
  );
}
