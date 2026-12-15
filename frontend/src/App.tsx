import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import AppLayout from './components/AppLayout';
import { BrandMark, FullPageStatus } from './components/ui';
import { HideIcon, RetryIcon, ShowIcon } from './components/icons';
import { Notice } from './components/states';
import { buttonSecondary, buttonSecondarySmall } from './components/styles';
import { ApiError, apiRequest, isServerUnreachable, setSessionExpiredHandler } from './lib/api';
import { AuthContext, useAuth, type OtpChallenge, type PendingOtp, type SessionUser } from './lib/auth';
import { clearGoogleResult, googleResult } from './lib/google';
import GoogleSignIn from './features/auth/GoogleSignIn';
import SignupPage from './features/auth/SignupPage';
import OtpStep from './features/auth/OtpStep';
import { ForgotPasswordPage, ResetPasswordPage } from './features/auth/PasswordResetPages';
import GoogleAccountPage from './features/account/GoogleAccountPage';
import ImportsPage from './features/imports/ImportsPage';
import EventsPage from './features/events/EventsPage';
import PredictionsPage from './features/predictions/PredictionsPage';
import PredictionDetailPage from './features/predictions/PredictionDetailPage';
import DashboardPage from './features/dashboard/DashboardPage';
import AlertsPage from './features/alerts/AlertsPage';
import EventDetailPage from './features/events/EventDetailPage';
import AdminPage from './features/admin/AdminPage';
import ChangeEmailPage from './features/account/ChangeEmailPage';
import ChangePasswordPage from './features/account/ChangePasswordPage';

// Mission AUTH-01 : simple indicateur (aucun secret) pour reprendre la saisie du code après un
// rechargement de la page. Le défi lui-même reste côté serveur, lié au cookie HttpOnly.
const OTP_PENDING_FLAG = 'ai-soc.otp-pending';

function setOtpFlag(pending: boolean): void {
  try {
    if (pending) sessionStorage.setItem(OTP_PENDING_FLAG, '1');
    else sessionStorage.removeItem(OTP_PENDING_FLAG);
  } catch {
    // Stockage indisponible : seule la reprise après rechargement est perdue.
  }
}

function hasOtpFlag(): boolean {
  try {
    return sessionStorage.getItem(OTP_PENDING_FLAG) === '1';
  } catch {
    return false;
  }
}

/** Codes qui mettent fin à la vérification en cours : retour au formulaire de connexion. */
const otpInterruptions: Record<string, string> = {
  OTP_RESTART_REQUIRED: 'Cette vérification n’est plus valable. Reconnectez-vous pour recevoir un nouveau code.',
  OTP_RATE_LIMITED: 'Trop de tentatives de vérification. Réessayez plus tard.',
};

/** Mission AUTH-02 : résultats d'une connexion avec Google (« otp » ouvre l'écran du code). */
const googleResults: Record<string, string> = {
  refused: 'Ce compte Google n’est lié à aucun compte actif. Connectez-vous avec votre mot de passe, puis liez-le depuis « Compte Google ».',
  pending: 'Votre demande d’inscription attend la validation d’un administrateur. Vous pourrez ensuite vous connecter avec Google.',
  signup_full: 'Les inscriptions sont momentanément suspendues : trop de demandes attendent une validation. Contactez un administrateur.',
  cancelled: 'Connexion avec Google annulée.',
  limited: 'Trop de tentatives de vérification. Réessayez plus tard.',
  error: 'La connexion avec Google n’a pas abouti. Réessayez.',
};

function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [serverUnreachable, setServerUnreachable] = useState(false);
  const [pendingOtp, setPendingOtp] = useState<PendingOtp | null>(null);
  const [otpInterrupted, setOtpInterrupted] = useState('');
  // Lu dès le premier rendu : l'écran de connexion retire ensuite ce résultat de l'adresse.
  const [resumeOtp] = useState(() => hasOtpFlag() || googleResult() === 'otp');

  const refreshSession = useCallback(async () => {
    try {
      const { user: sessionUser } = await apiRequest<{ user: SessionUser }>('/auth/me');
      setUser(sessionUser);
      setServerUnreachable(false);
    } catch (error) {
      setUser(null);
      setServerUnreachable(isServerUnreachable(error));
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<{ user: SessionUser }>('/auth/me')
      .then(({ user: sessionUser }) => {
        if (active) setUser(sessionUser);
      })
      .catch(async (error: unknown) => {
        if (!active) return;
        setUser(null);
        setServerUnreachable(isServerUnreachable(error));
        if (isServerUnreachable(error) || !resumeOtp) return;
        try {
          const challenge = await apiRequest<OtpChallenge>('/auth/login/otp');
          if (!active) return;
          setOtpFlag(true);
          setPendingOtp({ ...challenge, receivedAt: Date.now() });
        } catch {
          // Vérification terminée ou expirée : formulaire de connexion normal.
          if (active) setOtpFlag(false);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [resumeOtp]);

  // Expiration de session : actif uniquement pendant qu'un utilisateur est connecté. La session
  // locale est fermée une seule fois ; RequireSession renvoie alors vers /login, page qui
  // n'appelle aucune route protégée (pas de boucle de redirection).
  useEffect(() => {
    if (!user) return undefined;
    setSessionExpiredHandler(() => {
      setSessionExpired(true);
      setUser(null);
    });
    return () => setSessionExpiredHandler(null);
  }, [user]);

  async function login(email: string, password: string) {
    setOtpInterrupted('');
    const response = await apiRequest<{ user: SessionUser } | OtpChallenge>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setServerUnreachable(false);
    if ('otpRequired' in response) {
      setOtpFlag(true);
      setPendingOtp({ ...response, receivedAt: Date.now() });
      return 'otp' as const;
    }
    setSessionExpired(false);
    setUser(response.user);
    return 'authenticated' as const;
  }

  function closeOtp(interruption = '') {
    setOtpFlag(false);
    setPendingOtp(null);
    setOtpInterrupted(interruption);
  }

  async function verifyOtp(code: string) {
    try {
      const response = await apiRequest<{ user: SessionUser }>('/auth/login/otp', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      closeOtp();
      setSessionExpired(false);
      setUser(response.user);
    } catch (error) {
      const interruption = error instanceof ApiError && error.code ? otpInterruptions[error.code] : undefined;
      if (!interruption) throw error;
      closeOtp(interruption);
    }
  }

  async function resendOtp() {
    try {
      const challenge = await apiRequest<OtpChallenge>('/auth/login/otp/resend', { method: 'POST' });
      setPendingOtp({ ...challenge, receivedAt: Date.now() });
    } catch (error) {
      // Plafond d'envois du compte : le code déjà reçu reste utilisable, l'écran est conservé.
      if (!(error instanceof ApiError) || error.code !== 'OTP_RESTART_REQUIRED') throw error;
      closeOtp(otpInterruptions[error.code]);
    }
  }

  async function cancelOtp() {
    try {
      await apiRequest<void>('/auth/login/otp', { method: 'DELETE' });
    } catch {
      // Le défi expire seul en 15 minutes au plus ; l'utilisateur ne doit pas rester bloqué ici.
    } finally {
      closeOtp();
    }
  }

  async function logout() {
    try {
      await apiRequest<void>('/auth/logout', { method: 'POST' });
    } finally {
      setSessionExpired(false);
      setUser(null);
    }
  }

  return (
    <AuthContext.Provider
      value={{
        user, loading, login, logout, sessionExpired, serverUnreachable, refreshSession,
        pendingOtp, verifyOtp, resendOtp, cancelOtp, otpInterrupted,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

type HealthCheck = 'checking' | 'down' | 'up';

/**
 * Bandeau de disponibilité de l'écran de connexion. Affiché seulement quand le serveur n'a pas pu
 * être joint ; son contenu reflète exclusivement le résultat réel de GET /api/v1/health
 * (backend et MongoDB — le service ML n'est pas vérifié par cette route).
 */
function ServerUnreachableBanner({ onRecovered }: { onRecovered: () => void }) {
  const [check, setCheck] = useState<HealthCheck>('checking');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    apiRequest<{ status?: string }>('/health')
      .then((result) => {
        if (!active) return;
        const up = result?.status === 'ok';
        setCheck(up ? 'up' : 'down');
        if (up) onRecovered();
      })
      .catch(() => {
        if (active) setCheck('down');
      });
    return () => { active = false; };
  }, [attempt, onRecovered]);

  if (check === 'up') return null;
  return (
    <Notice
      action={check === 'down' && (
        <button className={buttonSecondarySmall} onClick={() => { setCheck('checking'); setAttempt((value) => value + 1); }} type="button">
          <RetryIcon className="h-3.5 w-3.5" />
          Réessayer
        </button>
      )}
      className="mt-6"
      tone="warning"
    >
      {check === 'checking'
        ? 'Vérification de la disponibilité du serveur…'
        : <><strong className="font-semibold">Serveur AI-SOC injoignable.</strong> La vérification du backend et de la base de données a échoué. Démarrez le backend, puis réessayez.</>}
    </Notice>
  );
}

function LoginPage() {
  const { user, login, loading, sessionExpired, serverUnreachable, refreshSession, pendingOtp, otpInterrupted } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loginUnreachable, setLoginUnreachable] = useState(false);
  const [googleMessage, setGoogleMessage] = useState(() => googleResults[googleResult()] ?? '');
  useEffect(clearGoogleResult, []);
  const recovered = useCallback(() => {
    setLoginUnreachable(false);
    if (serverUnreachable) void refreshSession();
  }, [serverUnreachable, refreshSession]);

  if (loading) return <FullPageStatus>Chargement de la session…</FullPageStatus>;
  if (user) return <Navigate to="/" replace />;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setGoogleMessage('');
    // Le mot de passe est de nouveau masqué dès l'envoi du formulaire.
    setPasswordVisible(false);
    setSubmitting(true);
    try {
      const outcome = await login(email, password);
      // Le mot de passe ne reste pas en mémoire pendant la saisie du code.
      setPassword('');
      if (outcome === 'authenticated') navigate('/', { replace: true });
    } catch (requestError) {
      // Serveur injoignable : le bandeau de disponibilité l'explique (pas de message en double).
      if (isServerUnreachable(requestError)) {
        setLoginUnreachable(true);
      } else {
        setError(
          requestError instanceof ApiError
            ? requestError.message
            : 'Connexion impossible. Réessayez.',
        );
      }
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
          {pendingOtp ? <OtpStep pending={pendingOtp} /> : (
            <>
              <h1 className="text-2xl font-bold tracking-tight text-white">Connexion</h1>
              <p className="mt-2 text-sm text-slate-400">Accès réservé aux comptes validés par un administrateur.</p>
              {sessionExpired && (
                <Notice className="mt-6" tone="info">Votre session a expiré. Reconnectez-vous pour continuer.</Notice>
              )}
              {otpInterrupted && <Notice className="mt-6" tone="warning">{otpInterrupted}</Notice>}
              {googleMessage && <Notice className="mt-6" tone={googleMessage === googleResults.pending ? 'info' : 'warning'}>{googleMessage}</Notice>}
              {(serverUnreachable || loginUnreachable) && <ServerUnreachableBanner key={String(loginUnreachable)} onRecovered={recovered} />}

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

                <div>
                  <label className="block text-sm font-medium" htmlFor="password">Mot de passe</label>
                  <div className="relative mt-2">
                    <input
                      autoComplete="current-password"
                      className="password-field w-full rounded-lg border border-slate-700/80 bg-slate-950/70 pl-3 pr-12 py-2.5 text-base font-normal shadow-inner shadow-black/20 outline-none transition hover:border-slate-600 focus:border-cyan-400 focus:bg-slate-950 focus:ring-4 focus:ring-cyan-400/15"
                      id="password"
                      maxLength={128}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                      type={passwordVisible ? 'text' : 'password'}
                      value={password}
                    />
                    <button
                      aria-controls="password"
                      aria-label={passwordVisible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                      className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-lg text-slate-400 outline-none transition hover:text-cyan-200 focus-visible:text-cyan-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400"
                      onClick={() => setPasswordVisible((visible) => !visible)}
                      title={passwordVisible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                      type="button"
                    >
                      {passwordVisible ? <HideIcon /> : <ShowIcon />}
                    </button>
                  </div>
                </div>

                {error && <p className="text-sm text-rose-300" role="alert">{error}</p>}

                <button
                  className="btn-shine w-full rounded-lg bg-gradient-to-r from-cyan-400 to-sky-400 px-4 py-2.5 font-semibold text-slate-950 shadow-lg shadow-cyan-500/25 transition duration-200 hover:-translate-y-px hover:shadow-cyan-400/40 hover:brightness-110 active:translate-y-0 active:scale-[0.99] disabled:cursor-wait disabled:opacity-60 disabled:hover:translate-y-0"
                  disabled={submitting}
                  type="submit"
                >
                  {submitting ? 'Connexion…' : 'Se connecter'}
                </button>
              </form>
              <GoogleSignIn />
              <Link className={`${buttonSecondary} mt-3 w-full py-2.5`} to="/signup">S’inscrire</Link>
              <p className="mt-5 text-center">
                <Link className="rounded text-sm font-medium text-cyan-300 outline-none transition hover:text-cyan-100 focus-visible:ring-2 focus-visible:ring-cyan-400" to="/forgot-password">
                  Mot de passe oublié ?
                </Link>
              </p>
            </>
          )}
        </section>
        <p className="mt-6 text-center text-xs text-slate-400">Plateforme d’analyse des flux réseau · usage local</p>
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
  // La règle d'accès est inchangée (redirection) ; le tableau de bord explique désormais pourquoi.
  if (user?.role !== 'admin') return <Navigate to="/" replace state={{ accessDenied: 'Utilisateurs' }} />;
  return <Outlet />;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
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
          <Route path="/account/email" element={<ChangeEmailPage />} />
          <Route path="/account/google" element={<GoogleAccountPage />} />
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
