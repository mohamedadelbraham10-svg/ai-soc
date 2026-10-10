import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DashboardSummary from './DashboardSummary';

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('synthèse du dashboard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('affiche les compteurs renvoyés par l’API', async () => {
    const fetchMock = vi.fn(async () => response(200, {
      summary: { totalEvents: 12, totalPredictions: 5, anomalySignals: 2, normalPredictions: 3 },
    }));
    vi.stubGlobal('fetch', fetchMock);
    render(<DashboardSummary />);

    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/dashboard/summary', expect.objectContaining({ method: 'GET' }));
  });

  it('gère chargement, erreur et absence de données', async () => {
    let finishRequest!: (value: ReturnType<typeof response>) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { finishRequest = resolve; })));
    const first = render(<DashboardSummary />);
    expect(screen.getByRole('status')).toHaveTextContent('Chargement de la synthèse');
    finishRequest(response(200, { summary: { totalEvents: 0, totalPredictions: 0, anomalySignals: 0, normalPredictions: 0 } }));
    expect(await screen.findByText('Aucune donnée disponible')).toBeInTheDocument();
    first.unmount();

    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn(async () => response(503, { error: { message: 'Synthèse indisponible' } })));
    render(<DashboardSummary />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Synthèse indisponible');
  });
});
