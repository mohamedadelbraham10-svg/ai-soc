import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import type { AlertHistoryRecord, AlertStatus } from './alertsApi';

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const alert = {
  id: '0123456789abcdef01234567',
  predictionId: '1123456789abcdef01234567',
  eventId: '2123456789abcdef01234567',
  title: 'Signal d’anomalie réseau',
  description: 'Le modèle a signalé ce flux comme atypique. Ce signal ne confirme pas une attaque.',
  score: 0.8,
  threshold: 0.5,
  priority: 'high',
  status: 'open',
  assignedTo: null,
  createdAt: '2026-11-06T12:00:00.000Z',
  updatedAt: '2026-11-06T12:00:00.000Z',
  resolvedAt: null,
};

function setup(role: 'analyst' | 'viewer', initialPath = '/alerts') {
  window.history.replaceState({}, '', initialPath);
  let currentStatus: AlertStatus = 'open';
  let history: AlertHistoryRecord[] = [{
    previousStatus: 'open',
    newStatus: 'open',
    changedBy: 'creator-id',
    changedByName: 'Admin',
    changedAt: alert.createdAt,
    comment: 'Création automatique',
  }];
  const activeUser = {
    id: `user-${role}`,
    email: `${role}@example.test`,
    displayName: role,
    role,
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/auth/me') return response(200, { user: activeUser });
    if (url === '/api/v1/alerts/assignees') {
      return response(200, { assignees: [{ id: 'analyst-id', displayName: 'SOC Analyst', role: 'analyst' }] });
    }
    if (url.startsWith('/api/v1/alerts?')) {
      return response(200, { items: [alert], page: 1, limit: 20, total: 1, totalPages: 1 });
    }
    if (url === `/api/v1/alerts/${alert.id}`) {
      return response(200, {
        alert: { ...alert, status: currentStatus, history },
        event: {
          id: alert.eventId,
          observedAt: alert.createdAt,
          source: { ip: '192.0.2.10', port: 4444 },
          destination: { ip: '198.51.100.10', port: 443 },
          protocol: 'tcp',
          flow: { packets: 3, bytes: 120, durationMs: 42 },
        },
        prediction: {
          id: alert.predictionId,
          model: 'isolation-forest-v1',
          modelVersion: 'v1',
          result: { anomaly: true, score: alert.score, threshold: alert.threshold },
          createdAt: alert.createdAt,
        },
      });
    }
    if (url === `/api/v1/alerts/${alert.id}/status` && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { status: AlertStatus; comment?: string };
      history = [...history, {
        previousStatus: currentStatus,
        newStatus: body.status,
        changedBy: `user-${role}`,
        changedByName: role,
        changedAt: '2026-11-06T12:05:00.000Z',
        ...(body.comment ? { comment: body.comment } : {}),
      }];
      currentStatus = body.status;
      return response(200, { alert: { ...alert, status: currentStatus } });
    }
    return response(404, { error: { message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('gestion des alertes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('liste et montre les détails des alertes à un viewer en lecture seule', async () => {
    setup('viewer', '/');
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('link', { name: 'Gérer les alertes' }));
    expect(await screen.findByRole('heading', { name: 'Gestion des alertes' })).toBeInTheDocument();
    expect(await screen.findByText('Signal d’anomalie réseau')).toBeInTheDocument();
    expect(screen.getAllByText('Élevée')).toHaveLength(2);
    await user.click(screen.getByRole('link', { name: 'Consulter' }));

    expect(await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' })).toBeInTheDocument();
    expect(screen.getByText('192.0.2.10:4444')).toBeInTheDocument();
    expect(screen.getByText('Score (pas une probabilité)')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Historique des changements' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Actions analyste' })).not.toBeInTheDocument();
  });

  it('permet à un analyste de modifier le statut avec un commentaire', async () => {
    const fetchMock = setup('analyst', `/alerts/${alert.id}`);
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' });
    await user.type(screen.getByLabelText('Commentaire (facultatif)'), 'Vérification en cours');
    await user.selectOptions(screen.getByLabelText('Statut'), 'investigating');
    await user.click(screen.getByRole('button', { name: 'Mettre à jour le statut' }));

    expect(await screen.findByText('Vérification en cours')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/alerts/${alert.id}/status`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'investigating', comment: 'Vérification en cours' }),
      }),
    );
  });
});
