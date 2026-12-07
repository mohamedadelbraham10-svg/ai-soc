import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import type { PredictionRecord } from './predictionsApi';

type MockResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function response(status: number, body: unknown): MockResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const normalPrediction: PredictionRecord = {
  id: '66f2a4b8c123456789012345',
  eventId: '66f2a4b8c123456789012346',
  importId: '66f2a4b8c123456789012347',
  model: 'isolation-forest-v1',
  modelVersion: 'v1',
  preprocessingVersion: 'ai-soc-flow-v1',
  result: { anomaly: false, score: 0.12, threshold: 0.5 },
  createdAt: '2026-10-01T12:00:00.000Z',
  triggeredBy: '66f2a4b8c123456789012348',
};

const anomalyPrediction: PredictionRecord = {
  ...normalPrediction,
  id: '66f2a4b8c123456789012349',
  result: { anomaly: true, score: 0.7, threshold: 0.5 },
};

function setupApp(
  role: 'admin' | 'analyst' | 'viewer',
  fetchPredictions: (url: string) => Promise<MockResponse> | MockResponse = () => response(200, { items: [normalPrediction, anomalyPrediction], nextCursor: null }),
  initialPath = '/',
) {
  window.history.replaceState({}, '', initialPath);
  const activeUser = { id: `user-${role}`, email: `${role}@example.test`, displayName: role, role };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/v1/auth/me') return response(200, { user: activeUser });
    if (url === '/api/v1/dashboard/summary') return response(200, { summary: { totalEvents: 1, totalPredictions: 2, anomalySignals: 1, normalPredictions: 1 } });
    if (url === `/api/v1/predictions/${normalPrediction.id}`) return response(200, { prediction: normalPrediction });
    if (url === `/api/v1/predictions/${anomalyPrediction.id}`) return response(200, { prediction: anomalyPrediction });
    if (url.startsWith('/api/v1/predictions?')) return fetchPredictions(url);
    return response(404, { error: { message: 'Introuvable' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function openPredictions(role: 'admin' | 'analyst' | 'viewer') {
  setupApp(role);
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole('link', { name: 'Consulter les prédictions' }));
  return user;
}

describe('page Prédictions', () => {
  beforeEach(() => window.history.replaceState({}, '', '/'));
  afterEach(() => vi.unstubAllGlobals());

  it('affiche les résultats normaux et les signaux d’anomalie sans affirmer une attaque', async () => {
    await openPredictions('viewer');
    expect(await screen.findByRole('cell', { name: 'Normal' })).toBeInTheDocument();
    expect(await screen.findByRole('cell', { name: 'Signal d’anomalie' })).toBeInTheDocument();
    expect(screen.getByText('0,12')).toBeInTheDocument();
    expect(screen.getByText('0,7')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: normalPrediction.eventId })[0]).toHaveAttribute('href', `/events?eventId=${normalPrediction.eventId}`);
    expect(screen.getAllByText(normalPrediction.triggeredBy)).toHaveLength(2);
    expect(screen.getByText(/ne confirme pas une attaque/)).toBeInTheDocument();
  });

  it('affiche les états loading, erreur et vide', async () => {
    let finishList!: (result: MockResponse) => void;
    setupApp('viewer', () => new Promise((resolve) => { finishList = resolve; }));
    const user = userEvent.setup();
    const firstRender = render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les prédictions' }));
    expect(screen.getByRole('status')).toHaveTextContent('Chargement des prédictions');
    finishList(response(200, { items: [], nextCursor: null }));
    expect(await screen.findByText('Aucune prédiction ne correspond aux filtres.')).toBeInTheDocument();
    firstRender.unmount();

    vi.unstubAllGlobals();
    window.history.replaceState({}, '', '/');
    setupApp('analyst', () => response(503, { error: { message: 'Stockage indisponible' } }));
    render(<App />);
    const errorUser = userEvent.setup();
    await errorUser.click(await screen.findByRole('link', { name: 'Consulter les prédictions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Stockage indisponible');
  });

  it('permet uniquement à l’administrateur de supprimer puis actualise l’historique', async () => {
    let deleted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') return response(200, { user: {
        id: 'admin-user', email: 'admin@example.test', displayName: 'Administrateur', role: 'admin',
      } });
      if (url === `/api/v1/predictions/${normalPrediction.id}` && init?.method === 'DELETE') {
        deleted = true;
        return response(200, { prediction: normalPrediction, deleted: true });
      }
      if (url.startsWith('/api/v1/predictions?')) {
        return response(200, {
          items: deleted ? [anomalyPrediction] : [normalPrediction, anomalyPrediction],
          nextCursor: null,
        });
      }
      return response(404, { error: { message: 'Introuvable' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/');
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les prédictions' }));
    await screen.findByRole('cell', { name: 'Normal' });
    await user.click(screen.getAllByRole('button', { name: 'Supprimer' })[0]);
    expect(await screen.findByText('Prédiction supprimée de l’historique.')).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'Normal' })).not.toBeInTheDocument();
  });

  it('ne montre aucun bouton Supprimer aux rôles analyst et viewer', async () => {
    for (const role of ['analyst', 'viewer'] as const) {
      await openPredictions(role);
      expect(screen.queryByRole('button', { name: 'Supprimer' })).not.toBeInTheDocument();
      vi.unstubAllGlobals();
      window.history.replaceState({}, '', '/');
    }
  });

  it('applique les filtres autorisés et charge la page suivante', async () => {
    const fetchMock = setupApp('analyst', (url) => {
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.has('eventId')) return response(200, { items: [], nextCursor: null });
      if (params.has('before')) return response(200, { items: [anomalyPrediction], nextCursor: null });
      return response(200, { items: [normalPrediction], nextCursor: '2026-10-01T12:00:00.000Z~66f2a4b8c123456789012345' });
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les prédictions' }));
    await screen.findByRole('cell', { name: 'Normal' });
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(await screen.findByRole('cell', { name: 'Signal d’anomalie' })).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => new URL(String(url), 'http://localhost').searchParams.has('before'))).toBe(true));

    await user.type(screen.getByLabelText('Identifiant de l’événement'), normalPrediction.eventId);
    await user.click(screen.getByRole('button', { name: 'Appliquer' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => new URL(String(url), 'http://localhost').searchParams.get('eventId') === normalPrediction.eventId)).toBe(true));
    expect(await screen.findByText('Aucune prédiction ne correspond aux filtres.')).toBeInTheDocument();
  });

  it('ignore une page suivante arrivée après un changement de filtres (Mission 23)', async () => {
    let finishLoadMore!: (result: MockResponse) => void;
    setupApp('analyst', (url) => {
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.has('eventId')) return response(200, { items: [], nextCursor: null });
      if (params.has('before')) return new Promise<MockResponse>((resolve) => { finishLoadMore = resolve; });
      return response(200, { items: [normalPrediction], nextCursor: '2026-10-01T12:00:00.000Z~66f2a4b8c123456789012345' });
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les prédictions' }));
    await screen.findByRole('cell', { name: 'Normal' });
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));

    await user.type(screen.getByLabelText('Identifiant de l’événement'), normalPrediction.eventId);
    await user.click(screen.getByRole('button', { name: 'Appliquer' }));
    expect(await screen.findByText('Aucune prédiction ne correspond aux filtres.')).toBeInTheDocument();

    finishLoadMore(response(200, { items: [anomalyPrediction], nextCursor: null }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Aucune prédiction ne correspond aux filtres.')).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'Signal d’anomalie' })).not.toBeInTheDocument();
  });

  it('affiche l’empreinte du modèle, ou indique son absence pour une ancienne prédiction (Mission 25B)', async () => {
    const traced = { ...anomalyPrediction, modelSha256: 'ab'.repeat(32) };
    window.history.replaceState({}, '', `/predictions/${normalPrediction.id}`);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') return response(200, { user: { id: 'u', email: 'v@example.test', displayName: 'v', role: 'viewer' } });
      if (url === `/api/v1/predictions/${normalPrediction.id}`) return response(200, { prediction: normalPrediction });
      if (url === `/api/v1/predictions/${traced.id}`) return response(200, { prediction: traced });
      return response(404, { error: { message: 'Introuvable' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<App />);
    expect(await screen.findByText('Non enregistrée (prédiction antérieure à la Mission 25B)')).toBeInTheDocument();
    unmount();

    window.history.replaceState({}, '', `/predictions/${traced.id}`);
    render(<App />);
    expect(await screen.findByText(traced.modelSha256)).toBeInTheDocument();
  });

  it.each([
    [normalPrediction, 'Le score est inférieur ou égal au seuil. Aucun signal d’anomalie n’a été produit par le modèle.'],
    [anomalyPrediction, 'Le score est supérieur au seuil défini par le modèle. L’événement est considéré comme atypique par le modèle. Ce résultat ne constitue pas une confirmation d’attaque.'],
  ] as const)('explique le résultat depuis le détail de la prédiction', async (prediction, explanation) => {
    setupApp('viewer', undefined, `/predictions/${prediction.id}`);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Détail de la prédiction' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: prediction.result.anomaly ? 'Signal d’anomalie' : 'Normal' })).toBeInTheDocument();
    expect(screen.getByText(explanation)).toBeInTheDocument();
    expect(screen.getByText(String(prediction.result.score))).toBeInTheDocument();
    expect(screen.getByText(String(prediction.result.threshold))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: prediction.eventId })).toHaveAttribute('href', `/events?eventId=${prediction.eventId}`);
  });
});
