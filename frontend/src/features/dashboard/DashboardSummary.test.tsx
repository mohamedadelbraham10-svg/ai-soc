import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DashboardSummary from './DashboardSummary';

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const summary = {
  totalEvents: 12,
  totalAnalyzedFlows: 4,
  totalPredictions: 5,
  anomalySignals: 2,
  normalPredictions: 3,
  anomalyTrend: [{ date: '2026-11-06', anomalies: 2, normalPredictions: 3 }],
  protocolDistribution: [{ protocol: 'tcp', count: 8 }],
  recentAnalyses: [{
    id: 'prediction-id',
    eventId: 'event-id',
    createdAt: '2026-11-06T12:00:00.000Z',
    result: { anomaly: true, score: 0.7, threshold: 0.5 },
    source: { ip: '192.0.2.1', port: 40000 },
    destination: { ip: '198.51.100.2', port: 443 },
    protocol: 'tcp',
  }],
  alerts: {
    available: true,
    counts: { open: 1, investigating: 1, resolved: 0 },
    recent: [{
      id: 'alert-id',
      title: 'Signal d’anomalie réseau',
      createdAt: '2026-11-06T12:00:00.000Z',
      priority: 'medium',
      status: 'open',
    }],
  },
};

describe('synthèse du dashboard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('affiche les compteurs renvoyés par l’API', async () => {
    const fetchMock = vi.fn(async () => response(200, {
      summary,
    }));
    vi.stubGlobal('fetch', fetchMock);
    render(<MemoryRouter><DashboardSummary /></MemoryRouter>);

    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('5 analyses enregistrées')).toBeInTheDocument();
    // Le résumé du graphique répète ce total : la vérification porte sur la rangée d'indicateurs.
    expect(within(document.querySelector('dl')!).getByText('2')).toBeInTheDocument();
    expect(screen.getByText('Pic journalier')).toBeInTheDocument();
    expect(screen.getByText(/3 normales/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Activité des 14 derniers jours' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Flux par protocole' })).toBeInTheDocument();
    expect(screen.getByText('192.0.2.1:40000')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Signal d’anomalie' })).toHaveAttribute('href', '/predictions/prediction-id');
    expect(screen.getAllByText('1')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Gérer les alertes' })).toHaveAttribute('href', '/alerts');
    expect(screen.getByRole('link', { name: 'Signal d’anomalie réseau' })).toHaveAttribute('href', '/alerts/alert-id');
    expect(screen.getByRole('heading', { name: 'Alertes par statut' })).toBeInTheDocument();
    // Alertes récentes : libellés français (la priorité et le statut s'affichaient en code brut).
    expect(screen.getByText('Modérée')).toBeInTheDocument();
    expect(screen.getByText('Ouverte')).toBeInTheDocument();
    expect(screen.queryByText(/medium · open/)).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/dashboard/summary', expect.objectContaining({ method: 'GET' }));
  });

  it('gère chargement, erreur et absence de données', async () => {
    let finishRequest!: (value: ReturnType<typeof response>) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { finishRequest = resolve; })));
    const first = render(<MemoryRouter><DashboardSummary /></MemoryRouter>);
    expect(screen.getByRole('status')).toHaveTextContent('Chargement de la synthèse');
    finishRequest(response(200, {
      summary: {
        ...summary,
        totalEvents: 0,
        totalAnalyzedFlows: 0,
        totalPredictions: 0,
        anomalySignals: 0,
        normalPredictions: 0,
        anomalyTrend: [],
        protocolDistribution: [],
        recentAnalyses: [],
      },
    }));
    expect(await screen.findByText(/aucune donnée disponible/i)).toBeInTheDocument();
    first.unmount();

    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn(async () => response(503, { error: { message: 'Synthèse indisponible' } })));
    render(<MemoryRouter><DashboardSummary /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Synthèse indisponible');
  });
});
