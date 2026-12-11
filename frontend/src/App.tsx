import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import AppLayout from './components/AppLayout';
import { BrandMark, FullPageStatus } from './components/ui';
import { ApiError, apiRequest } from './lib/api';
import { AuthContext, useAuth, type SessionUser } from './lib/auth';
import ImportsPage from './features/imports/ImportsPage';
import EventsPage from './features/events/EventsPage';
import PredictionsPage from './features/predictions/PredictionsPage';
import PredictionDetailPage from './features/predictions/PredictionDetailPage';
import DashboardPage from './features/dashboard/DashboardPage';
import AlertsPage from './features/alerts/AlertsPage';
import EventDetailPage from './features/events/EventDetailPage';
import AdminPage from './features/admin/AdminPage';
import ChangePasswordPage from './features/account/ChangePasswordPage';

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

function LoginPage() {
  const { user, login, loading } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (loading) return <FullPageStatus>Chargement de la session…</FullPageStatus>;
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
    <main className="login-backdrop flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-slate-100">
      <div aria-hidden="true" className="app-backdrop" />
      <div className="relative z-10 w-full max-w-md">
        <div className="flex animate-fade justify-center"><BrandMark /></div>
        <section className="animate-rise relative mt-8 surface p-8 shadow-2xl shadow-black/40 before:pointer-events-none before:absolute before:inset-x-8 before:-top-px before:h-px before:bg-gradient-to-r before:from-transparent before:via-cyan-300/70 before:to-transparent">
          <h1 className="text-2xl font-bold tracking-tight text-white">Connexion</h1>
          <p className="mt-2 text-sm text-slate-400">Accès réservé aux comptes créés par l’administrateur.</p>

          <form className="mt-8 space-y-5" onSubmit={handleSubmit}>
            <label className="block text-sm font-medium" htmlFor="email">
              Adresse email
              <input
                autoComplete="username"
                className="mt-2 w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-2.5 text-base font-normal shadow-inner shadow-black/20 outline-none transition hover:border-slate-600 focus:border-cyan-400 focus:bg-slate-950 focus:ring-4 focus:ring-cyan-400/15"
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
                className="mt-2 w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-2.5 text-base font-normal shadow-inner shadow-black/20 outline-none transition hover:border-slate-600 focus:border-cyan-400 focus:bg-slate-950 focus:ring-4 focus:ring-cyan-400/15"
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
              className="btn-shine w-full rounded-lg bg-gradient-to-r from-cyan-400 to-sky-400 px-4 py-2.5 font-semibold text-slate-950 shadow-lg shadow-cyan-500/25 transition duration-200 hover:-translate-y-px hover:shadow-cyan-400/40 hover:brightness-110 active:translate-y-0 active:scale-[0.99] disabled:cursor-wait disabled:opacity-60 disabled:hover:translate-y-0"
              disabled={submitting}
              type="submit"
            >
              {submitting ? 'Connexion…' : 'Se connecter'}
            </button>
          </form>
        </section>
        <p className="mt-6 text-center text-xs text-slate-500">Plateforme d’analyse des flux réseau · usage local</p>
      </div>
    </main>
  );
}

function RequireSession() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullPageStatus>Chargement de la session…</FullPageStatus>;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  return <Outlet />;
}

function RequireAdmin() {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <Navigate to="/" replace />;
  return <Outlet />;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireSession />}>
        <Route element={<AppLayout />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/imports" element={<ImportsPage />} />
          <Route path="/events" element={<EventsPage />} />
          <Route path="/events/:eventId" element={<EventDetailPage />} />
          <Route path="/predictions/:predictionId" element={<PredictionDetailPage />} />
          <Route path="/predictions" element={<PredictionsPage />} />
          <Route path="/alerts/:alertId" element={<AlertsPage />} />
          <Route path="/alerts" element={<AlertsPage />} />
          <Route path="/account/password" element={<ChangePasswordPage />} />
          <Route element={<RequireAdmin />}>
            <Route path="/admin" element={<AdminPage />} />
          </Route>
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
