import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ApiError, apiRequest } from './lib/api';
import ImportsPage from './features/imports/ImportsPage';
import EventsPage from './features/events/EventsPage';
import PredictionsPage from './features/predictions/PredictionsPage';
import PredictionDetailPage from './features/predictions/PredictionDetailPage';
import DashboardSummary from './features/dashboard/DashboardSummary';
import AlertsPage from './features/alerts/AlertsPage';

export type SessionUser = {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'analyst' | 'viewer';
};

type AuthContextValue = {
  user: SessionUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    apiRequest<{ user: SessionUser }>('/auth/me')
      .then(({ user: sessionUser }) => {
        if (active) setUser(sessionUser);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  async function login(email: string, password: string) {
    const response = await apiRequest<{ user: SessionUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setUser(response.user);
  }

  async function logout() {
    try {
      await apiRequest<void>('/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth doit être utilisé dans AuthProvider.');
  return context;
}

function LoginPage() {
  const { user, login, loading } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (loading) return <p role="status">Chargement de la session…</p>;
  if (user) return <Navigate to="/" replace />;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email, password);
      navigate('/', { replace: true });
    } catch (requestError) {
      setError(
        requestError instanceof ApiError
          ? requestError.message
          : 'Connexion impossible. Réessaie.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-xl">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC</p>
        <h1 className="mt-3 text-3xl font-semibold">Connexion</h1>
        <p className="mt-2 text-sm text-slate-400">Accès réservé aux comptes créés par l’administrateur.</p>

        <form className="mt-8 space-y-5" onSubmit={handleSubmit}>
          <label className="block text-sm font-medium" htmlFor="email">
            Adresse email
            <input
              autoComplete="username"
              className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-400/20"
              id="email"
              maxLength={254}
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </label>

          <label className="block text-sm font-medium" htmlFor="password">
            Mot de passe
            <input
              autoComplete="current-password"
              className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-400/20"
              id="password"
              maxLength={128}
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </label>

          {error && <p className="text-sm text-rose-300" role="alert">{error}</p>}

          <button
            className="w-full rounded-lg bg-cyan-400 px-4 py-2.5 font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-wait disabled:opacity-60"
            disabled={submitting}
            type="submit"
          >
            {submitting ? 'Connexion…' : 'Se connecter'}
          </button>
        </form>
      </section>
    </main>
  );
}

function RequireSession() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <p role="status">Chargement de la session…</p>;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  return <Outlet />;
}

function RequireAdmin() {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <Navigate to="/" replace />;
  return <Outlet />;
}

function HomePage() {
  const { user, logout } = useAuth();
  const [logoutError, setLogoutError] = useState('');

  async function handleLogout() {
    setLogoutError('');
    try {
      await logout();
    } catch {
      setLogoutError('La session locale a été fermée, mais le serveur n’a pas confirmé la déconnexion.');
    }
  }

  if (!user) return null;

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/80">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC</p>
            <h1 className="mt-1 text-xl font-semibold">Supervision des flux réseau</h1>
          </div>
          <button className="rounded-lg border border-slate-700 px-3 py-2 text-sm hover:border-slate-500" onClick={handleLogout}>
            Se déconnecter
          </button>
        </div>
      </header>

      <section className="mx-auto max-w-7xl px-6 py-10">
        <p className="text-slate-300">Bonjour {user.displayName}.</p>
        <p className="mt-1 text-sm text-slate-400">Rôle : <span className="font-medium text-cyan-300">{user.role}</span></p>
        <nav aria-label="Navigation principale" className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
          <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/imports">Consulter les imports</Link>
          <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/events">Consulter les événements</Link>
          <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/predictions">Consulter les prédictions</Link>
          <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/alerts">Gérer les alertes</Link>
          {user.role === 'admin' && <Link className="text-sm text-cyan-300 underline underline-offset-4" to="/admin">Ouvrir l’espace administrateur</Link>}
        </nav>
        <DashboardSummary />
        {logoutError && <p className="mt-4 text-sm text-amber-300" role="alert">{logoutError}</p>}

        <div className="mt-8 rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="font-semibold">Sprint 1</h2>
          <p className="mt-2 text-sm leading-6 text-slate-400">L’authentification, les sessions et les permissions par rôle sont en place.</p>
        </div>

        <section aria-labelledby="sprint-2-title" className="mt-5 rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="font-semibold" id="sprint-2-title">Sprint 2 — Import et gestion des événements</h2>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            Import contrôlé des événements de sécurité, validation, normalisation, stockage et consultation de l’historique.
          </p>
          <ul className="mt-4 grid gap-2 text-sm leading-6 text-slate-300 sm:grid-cols-2">
            <li>Import CSV UTF-8</li>
            <li>Import JSONL UTF-8</li>
            <li>Profils <code className="text-cyan-200">network-flow-v1</code> et <code className="text-cyan-200">security-event-v1</code></li>
            <li>Validation et normalisation côté backend</li>
            <li>Historique des imports</li>
            <li>Gestion des erreurs d’import</li>
          </ul>
        </section>
      </section>
    </main>
  );
}

function AdminPage() {
  return (
    <main className="min-h-screen bg-slate-950 px-6 py-10 text-slate-100">
      <section className="mx-auto max-w-3xl rounded-xl border border-slate-800 bg-slate-900 p-6">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-400">AI-SOC</p>
        <h1 className="mt-3 text-2xl font-semibold">Espace administrateur</h1>
        <p className="mt-2 text-slate-400">Cette route est réservée au rôle admin. La gestion des utilisateurs viendra dans un sprint ultérieur.</p>
        <Link className="mt-5 inline-block text-sm text-cyan-300 underline" to="/">Retour</Link>
      </section>
    </main>
  );
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireSession />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/imports" element={<ImportsPage />} />
        <Route path="/events" element={<EventsPage />} />
        <Route path="/predictions/:predictionId" element={<PredictionDetailPage />} />
        <Route path="/predictions" element={<PredictionsPage />} />
        <Route path="/alerts/:alertId" element={<AlertsPage />} />
        <Route path="/alerts" element={<AlertsPage />} />
        <Route element={<RequireAdmin />}>
          <Route path="/admin" element={<AdminPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
