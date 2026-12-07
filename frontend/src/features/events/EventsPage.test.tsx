import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

type MockResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function response(status: number, body: unknown): MockResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const networkEvent = {
  id: '64a100000000000000000001',
  importId: '64a100000000000000000010',
  recordNumber: 4,
  profile: 'network-flow-v1',
  kind: 'network_flow',
  observedAt: '2026-09-25T10:00:00.000Z',
  ingestedAt: '2026-09-25T10:01:00.000Z',
  source: { ip: '192.0.2.10', port: 50123 },
  destination: { ip: '198.51.100.20', port: 443 },
  protocol: 'tcp',
  flow: { bytes: 321, packets: 8, durationMs: 1200 },
};

const savedPrediction = {
  id: '64a100000000000000000099',
  eventId: networkEvent.id,
  importId: networkEvent.importId,
  model: 'isolation-forest-v1',
  modelVersion: 'v1',
  preprocessingVersion: 'ai-soc-flow-v1',
  result: { anomaly: true, score: 0.7, threshold: 0.5 },
  createdAt: '2026-09-25T10:02:00.000Z',
  triggeredBy: '64a100000000000000000098',
};

function setupApp(
  role: 'admin' | 'analyst' | 'viewer',
  eventList: () => Promise<MockResponse> | MockResponse = () => response(200, { events: [networkEvent], nextCursor: null }),
  includeExistingPrediction = false,
) {
  window.history.replaceState({}, '', '/');
  const activeUser = { id: `user-${role}`, email: `${role}@example.test`, displayName: role, role };
  let predictionExists = includeExistingPrediction;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/auth/me') return response(200, { user: activeUser });
    if (url === '/api/v1/dashboard/summary') return response(200, { summary: { totalEvents: 1, totalPredictions: 0, anomalySignals: 0, normalPredictions: 0 } });
    if (url === '/api/v1/analysis' && init?.method === 'POST') {
      predictionExists = true;
      return response(201, { prediction: savedPrediction });
    }
    if (url.startsWith('/api/v1/predictions?')) return response(200, { items: predictionExists ? [savedPrediction] : [], nextCursor: null });
    if (url.startsWith('/api/v1/events?')) return eventList();
    if (url === `/api/v1/events/${networkEvent.id}`) return response(200, { event: networkEvent });
    return response(404, { error: { message: 'Introuvable' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function openEvents(role: 'admin' | 'analyst' | 'viewer') {
  setupApp(role);
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
  return user;
}

describe('page Événements', () => {
  beforeEach(() => window.history.replaceState({}, '', '/'));
  afterEach(() => vi.unstubAllGlobals());

  it.each(['admin', 'analyst', 'viewer'] as const)('%s peut consulter la liste et le détail', async (role) => {
    const user = await openEvents(role);

    expect(await screen.findByRole('heading', { name: 'Événements' })).toBeInTheDocument();
    expect(await screen.findByText('192.0.2.10:50123')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Consulter' }));
    expect(await screen.findByRole('heading', { name: "Détail de l'événement" })).toBeInTheDocument();
    expect(await screen.findByText(networkEvent.importId)).toBeInTheDocument();
    expect(Boolean(screen.queryByRole('button', { name: 'Analyser' }))).toBe(role !== 'viewer');
    expect(screen.getByRole('link', { name: 'Retour à la liste' })).toBeInTheDocument();
  });

  it('affiche le résultat après analyse et poste uniquement l’identifiant de l’événement', async () => {
    const fetchMock = setupApp('analyst');
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
    await screen.findByText('192.0.2.10:50123');
    await user.click(screen.getByRole('link', { name: 'Consulter' }));
    await user.click(await screen.findByRole('button', { name: 'Analyser' }));

    expect(await screen.findByText('Signal d’anomalie')).toBeInTheDocument();
    expect(await screen.findByText('Score 0.7 · seuil 0.5')).toBeInTheDocument();
    expect(screen.getByText(/ne constitue pas une confirmation d’attaque/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Consulter la prédiction' })).toHaveAttribute('href', `/predictions/${savedPrediction.id}`);
    const analysisCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/v1/analysis');
    expect(analysisCall?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(analysisCall?.[1]?.body))).toEqual({ eventId: networkEvent.id });
  });

  it('affiche les prédictions déjà associées et permet au viewer de les consulter', async () => {
    setupApp('viewer', undefined, true);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
    await screen.findByText('192.0.2.10:50123');
    await user.click(screen.getByRole('link', { name: 'Consulter' }));

    expect(await screen.findByText('Dernière analyse')).toBeInTheDocument();
    expect(screen.getByText('Signal d’anomalie')).toBeInTheDocument();
    expect(screen.getByText('Score 0.7 · seuil 0.5')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Consulter la prédiction' })).toHaveAttribute('href', `/predictions/${savedPrediction.id}`);
    expect(screen.queryByRole('button', { name: 'Analyser' })).not.toBeInTheDocument();
  });

  it('expose une attente puis l’état vide', async () => {
    let finishList!: (result: MockResponse) => void;
    const fetchList = vi.fn(() => new Promise<MockResponse>((resolve) => { finishList = resolve; }));
    setupApp('viewer', fetchList);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
    expect(screen.getByRole('status')).toHaveTextContent('Chargement des événements');
    finishList(response(200, { events: [], nextCursor: null }));
    expect(await screen.findByText('Aucun événement ne correspond aux filtres.')).toBeInTheDocument();
  });

  it('affiche une erreur de chargement', async () => {
    const user = userEvent.setup();
    setupApp('analyst', () => response(503, { error: { message: 'Service indisponible' } }));
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Service indisponible');
  });

  it('transmet des filtres bornés et permet de charger la page suivante', async () => {
    const fetchMock = setupApp('analyst', vi.fn()
      .mockResolvedValueOnce(response(200, { events: [networkEvent], nextCursor: null }))
      .mockResolvedValueOnce(response(200, { events: [networkEvent], nextCursor: '64a100000000000000000001' }))
      .mockResolvedValueOnce(response(200, { events: [], nextCursor: null })));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
    await screen.findByText('192.0.2.10:50123');

    await user.selectOptions(screen.getByLabelText('Profil'), 'network-flow-v1');
    await user.selectOptions(screen.getByLabelText('Protocole'), 'tcp');
    await user.type(screen.getByLabelText('IP source'), '192.0.2.10');
    await user.click(screen.getByRole('button', { name: 'Appliquer' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('profile=network-flow-v1'))).toBe(true));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('protocol=tcp'))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('sourceIp=192.0.2.10'))).toBe(true);

    await user.click(await screen.findByRole('button', { name: 'Charger plus' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('before=64a100000000000000000001'))).toBe(true));
  });

  it('ignore une page suivante arrivée après un changement de filtres (Mission 23)', async () => {
    let finishLoadMore!: (result: MockResponse) => void;
    const otherEvent = { ...networkEvent, id: '64a100000000000000000002', source: { ip: '203.0.113.99', port: 1234 } };
    setupApp('analyst', vi.fn()
      .mockResolvedValueOnce(response(200, { events: [networkEvent], nextCursor: '64a100000000000000000001' }))
      .mockImplementationOnce(() => new Promise<MockResponse>((resolve) => { finishLoadMore = resolve; }))
      .mockResolvedValueOnce(response(200, { events: [], nextCursor: null })));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
    await screen.findByText('192.0.2.10:50123');
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));

    await user.selectOptions(screen.getByLabelText('Protocole'), 'udp');
    await user.click(screen.getByRole('button', { name: 'Appliquer' }));
    expect(await screen.findByText('Aucun événement ne correspond aux filtres.')).toBeInTheDocument();

    finishLoadMore(response(200, { events: [otherEvent], nextCursor: null }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Aucun événement ne correspond aux filtres.')).toBeInTheDocument();
    expect(screen.queryByText('203.0.113.99:1234')).not.toBeInTheDocument();
  });

  it('ouvre le panneau de détail depuis un lien /events?eventId=… puis le ferme (Mission 23)', async () => {
    const fetchMock = setupApp('analyst');
    window.history.replaceState({}, '', `/events?eventId=${networkEvent.id}`);
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Détail de l’événement' })).toBeInTheDocument();
    expect(await screen.findByText('Aucune prédiction enregistrée pour cet événement.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Analyser' }));
    expect(await screen.findByText('Dernière analyse')).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/v1/analysis')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Fermer le détail' }));
    expect(screen.queryByRole('heading', { name: 'Détail de l’événement' })).not.toBeInTheDocument();
  });

  it('indique les dates inversées sans lancer une requête de filtre', async () => {
    const fetchMock = setupApp('viewer');
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Consulter les événements' }));
    await screen.findByText('192.0.2.10:50123');
    const beforeSubmit = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/events?')).length;

    await user.type(screen.getByLabelText('Après le'), '2026-09-26T10:00');
    await user.type(screen.getByLabelText('Avant le'), '2026-09-25T10:00');
    await user.click(screen.getByRole('button', { name: 'Appliquer' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('La date de début doit précéder la date de fin.');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/events?'))).toHaveLength(beforeSubmit);
  });
});
