import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import ServiceStatus from './components/ServiceStatus';

// Mission F-02 : états de l'application (session expirée, serveur injoignable, service ML
// indisponible, accès refusé) et indicateur de disponibilité fondé sur GET /api/v1/health.

type MockResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
type Route = (url: string, init?: RequestInit) => MockResponse | Promise<MockResponse>;

function response(status: number, body: unknown): MockResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Réponse d'une passerelle sans backend derrière elle (corps non JSON). */
function gatewayDown(): MockResponse {
  return { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } };
}

const analyst = { id: '64a1000000000000000000a1', email: 'analyst@example.test', displayName: 'Analyste', role: 'analyst' };
const viewer = { id: '64a1000000000000000000a2', email: 'viewer@example.test', displayName: 'Lecteur', role: 'viewer' };

function stubFetch(route: Route) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(String(input), init));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const emptySummary = {
  totalEvents: 0, totalAnalyzedFlows: 0, totalPredictions: 0, anomalySignals: 0, normalPredictions: 0,
  anomalyTrend: [], protocolDistribution: [], recentAnalyses: [],
  alerts: { available: true, counts: { open: 0, investigating: 0, resolved: 0 }, recent: [] },
};

describe('Mission F-02 — session et disponibilité', () => {
  beforeEach(() => window.history.replaceState({}, '', '/'));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('ramène à la connexion quand une session ouverte expire, sans boucle de redirection', async () => {
    const fetchMock = stubFetch((url) => {
      if (url === '/api/v1/auth/me') return response(200, { user: analyst });
      if (url === '/api/v1/dashboard/summary') return response(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' } });
      return response(404, { error: { message: 'Introuvable' } });
    });
    render(<App />);

    // Attente sur le texte : répétée sur tout le tableau de bord, une recherche par rôle est assez
    // lente pour épuiser le délai quand toute la suite s'exécute.
    expect(await screen.findByText('Votre session a expiré. Reconnectez-vous pour continuer.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
    // Une seule vérification de session : la page de connexion n'appelle aucune route protégée.
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/v1/auth/me')).toHaveLength(1);
  });

  it('garde le comportement normal d’un échec de connexion (401 INVALID_CREDENTIALS)', async () => {
    stubFetch((url) => {
      if (url === '/api/v1/auth/me') return response(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' } });
      if (url === '/api/v1/auth/login') return response(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Email ou mot de passe invalide.' } });
      return response(404, {});
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { name: 'Connexion' });
    // La vérification initiale (401 attendu hors session) n'est pas une expiration de session.
    expect(screen.queryByText(/Votre session a expiré/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Adresse email'), 'unknown@example.test');
    await user.type(screen.getByLabelText('Mot de passe'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Email ou mot de passe invalide.');
    expect(screen.queryByText(/Votre session a expiré/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
  });

  it('signale un serveur injoignable au démarrage, d’après la vérification réelle de /health', async () => {
    const fetchMock = stubFetch((url) => {
      if (url === '/api/v1/auth/me') return gatewayDown();
      if (url === '/api/v1/health') return response(503, { status: 'unavailable' });
      return response(404, {});
    });
    render(<App />);

    expect(await screen.findByText('Serveur AI-SOC injoignable.')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/v1/health')).toBe(true);
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it('traduit une erreur réseau à la connexion en message de serveur injoignable', async () => {
    stubFetch((url) => {
      if (url === '/api/v1/auth/me') return response(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentification requise.' } });
      if (url === '/api/v1/auth/login') throw new TypeError('Failed to fetch');
      if (url === '/api/v1/health') throw new TypeError('Failed to fetch');
      return response(404, {});
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { name: 'Connexion' });
    await user.type(screen.getByLabelText('Adresse email'), 'analyst@example.test');
    await user.type(screen.getByLabelText('Mot de passe'), 'a-long-test-password');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));

    expect(await screen.findByText('Serveur AI-SOC injoignable.')).toBeInTheDocument();
    expect(screen.queryByText('La requête a échoué.')).not.toBeInTheDocument();
  });

  it('explique le refus d’accès à la page Utilisateurs sans changer la règle', async () => {
    window.history.replaceState({}, '', '/admin');
    stubFetch((url) => {
      if (url === '/api/v1/auth/me') return response(200, { user: viewer });
      if (url === '/api/v1/dashboard/summary') return response(200, { summary: emptySummary });
      return response(404, {});
    });
    render(<App />);

    expect(await screen.findByText('Bonjour Lecteur.')).toBeInTheDocument();
    expect(screen.getByText(/est réservée aux administrateurs/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Gestion des utilisateurs' })).not.toBeInTheDocument();
  });

  it('présente des états vides explicites sur un tableau de bord sans données', async () => {
    stubFetch((url) => {
      if (url === '/api/v1/auth/me') return response(200, { user: analyst });
      if (url === '/api/v1/dashboard/summary') return response(200, { summary: emptySummary });
      return response(404, {});
    });
    render(<App />);

    expect(await screen.findByText('Aucune analyse sur les 14 derniers jours')).toBeInTheDocument();
    expect(screen.getByText('Aucun flux réseau disponible.')).toBeInTheDocument();
    expect(screen.getByText('Aucune analyse enregistrée.')).toBeInTheDocument();
  });

  it('identifie l’indisponibilité du service ML lors d’une analyse', async () => {
    const eventId = '64a100000000000000000001';
    window.history.replaceState({}, '', `/events/${eventId}`);
    stubFetch((url, init) => {
      if (url === '/api/v1/auth/me') return response(200, { user: analyst });
      if (url === `/api/v1/events/${eventId}`) {
        return response(200, { event: {
          id: eventId, importId: '64a100000000000000000010', recordNumber: 1, profile: 'network-flow-v1', kind: 'network_flow',
          observedAt: '2026-09-25T10:00:00.000Z', ingestedAt: '2026-09-25T10:01:00.000Z', protocol: 'tcp',
          source: { ip: '192.0.2.10', port: 50123 }, destination: { ip: '198.51.100.20', port: 443 },
        } });
      }
      if (url.startsWith('/api/v1/predictions?')) return response(200, { items: [], nextCursor: null });
      if (url === '/api/v1/analysis' && init?.method === 'POST') {
        return response(503, { error: { code: 'ML_SERVICE_UNAVAILABLE', message: 'Le service ML est indisponible ou sa réponse est invalide.' } });
      }
      return response(404, {});
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Analyser' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Service d’analyse (API ML) indisponible.');
    expect(alert).toHaveTextContent('Le service ML est indisponible ou sa réponse est invalide.');
  });
});

describe('Mission F-02 — indicateur de disponibilité (GET /api/v1/health)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('affiche « Serveur opérationnel » uniquement si /health répond { status: "ok" }', async () => {
    const fetchMock = stubFetch((url) => (url === '/api/v1/health' ? response(200, { status: 'ok' }) : response(404, {})));
    render(<ServiceStatus />);

    expect(await screen.findByText('Serveur opérationnel')).toBeInTheDocument();
    expect(screen.queryByText(/Backend|MongoDB/)).not.toBeInTheDocument();
    expect(screen.getByTitle(/Le service ML n’est pas vérifié par cet indicateur/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/health', expect.objectContaining({ method: 'GET' }));
  });

  it('affiche « Serveur injoignable » si /health répond 503 (MongoDB indisponible)', async () => {
    stubFetch(() => response(503, { status: 'unavailable' }));
    render(<ServiceStatus />);
    expect(await screen.findByText('Serveur injoignable')).toBeInTheDocument();
  });

  it('n’envoie pas de requêtes simultanées et s’arrête proprement au démontage', async () => {
    let tick: (() => void) | undefined;
    const setIntervalSpy = vi.spyOn(window, 'setInterval').mockImplementation(((handler: TimerHandler) => {
      tick = handler as () => void;
      return 4242;
    }) as typeof window.setInterval);
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    // Réponse jamais reçue : la vérification reste en cours.
    const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => new Promise<MockResponse>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = render(<ServiceStatus />);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Échéance suivante alors que la première vérification n'a pas répondu : aucune requête de plus.
    act(() => tick?.());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const signal = fetchMock.mock.calls[0]?.[1]?.signal as AbortSignal;
    unmount();
    expect(clearIntervalSpy).toHaveBeenCalledWith(4242);
    await waitFor(() => expect(signal.aborted).toBe(true));
  });
});
