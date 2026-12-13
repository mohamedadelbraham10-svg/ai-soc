import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import type { AlertCommentRecord, AlertHistoryRecord, AlertStatus } from './alertsApi';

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
  assignedBy: null,
  assignedAt: null,
  createdAt: '2026-11-06T12:00:00.000Z',
  updatedAt: '2026-11-06T12:00:00.000Z',
  resolvedAt: null,
};

function setup(
  role: 'admin' | 'analyst' | 'viewer',
  initialPath = '/alerts',
  initialStatus: AlertStatus = 'open',
  initialAssignee: string | null = null,
) {
  window.history.replaceState({}, '', initialPath);
  let currentStatus = initialStatus;
  let assignedTo: string | null = initialAssignee;
  let comments: AlertCommentRecord[] = [];
  let failStatus: { code: string; message: string } | null = null;
  let history: AlertHistoryRecord[] = [{
    action: 'created',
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
      return response(200, {
        items: [{ ...alert, status: currentStatus, assignedTo }],
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
      });
    }
    if (url === `/api/v1/alerts/${alert.id}`) {
      return response(200, {
        alert: { ...alert, status: currentStatus, assignedTo, history, comments },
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
      if (failStatus) return response(409, { error: failStatus });
      const body = JSON.parse(String(init.body)) as { status: AlertStatus; comment?: string; justification?: string };
      history = [...history, {
        action: 'status_changed',
        previousStatus: currentStatus,
        newStatus: body.status,
        changedBy: `user-${role}`,
        changedByName: role,
        changedAt: '2026-11-06T12:05:00.000Z',
        ...(body.comment ? { comment: body.comment } : {}),
        ...(body.justification ? { justification: body.justification } : {}),
      }];
      currentStatus = body.status;
      return response(200, { alert: { ...alert, status: currentStatus } });
    }
    if (url === `/api/v1/alerts/${alert.id}/assignment` && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { analystId: string | null };
      assignedTo = body.analystId;
      return response(200, { alert: { ...alert, status: currentStatus, assignedTo } });
    }
    if (url === `/api/v1/alerts/${alert.id}/comments` && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { text: string };
      const comment = {
        id: `comment-${comments.length + 1}`,
        alertId: alert.id,
        text: body.text,
        authorId: `user-${role}`,
        authorName: role,
        createdAt: '2026-11-06T12:06:00.000Z',
      };
      comments = [...comments, comment];
      history = [...history, {
        action: 'comment',
        previousStatus: currentStatus,
        newStatus: currentStatus,
        changedBy: `user-${role}`,
        changedByName: role,
        changedAt: comment.createdAt,
        comment: comment.text,
      }];
      return response(201, { alert: { ...alert, status: currentStatus, assignedTo } });
    }
    if (url === `/api/v1/alerts/${alert.id}/reopen` && init?.method === 'POST') {
      history = [...history, {
        action: 'reopened',
        previousStatus: 'resolved',
        newStatus: 'investigating',
        changedBy: `user-${role}`,
        changedByName: role,
        changedAt: '2026-11-06T12:07:00.000Z',
      }];
      currentStatus = 'investigating';
      return response(200, { alert: { ...alert, status: currentStatus } });
    }
    return response(404, { error: { message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    failStatus(error = { code: 'INVALID_TRANSITION', message: 'Cette transition est refusée.' }) { failStatus = error; },
  };
}

describe('gestion des alertes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('liste les statuts à un viewer et lui refuse toutes les actions de modification', async () => {
    setup('viewer', '/');
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('link', { name: 'Alertes' }));
    expect(await screen.findByRole('heading', { name: 'Gestion des alertes' })).toBeInTheDocument();
    expect(await screen.findByText('Signal d’anomalie réseau')).toBeInTheDocument();
    expect(screen.getAllByText('Élevée')).toHaveLength(2);
    await user.click(screen.getByRole('link', { name: 'Consulter' }));

    expect(await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' })).toBeInTheDocument();
    expect(screen.getByText('192.0.2.10:4444')).toBeInTheDocument();
    expect(screen.getByText('Score (pas une probabilité)')).toBeInTheDocument();
    expect(screen.getByText('Ouverte')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Historique des changements' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Actions analyste' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter un commentaire' })).not.toBeInTheDocument();
  });

  it.each(['admin', 'analyst'] as const)('affiche les actions de gestion au rôle %s', async (role) => {
    setup(role, `/alerts/${alert.id}`);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Actions analyste' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Affecter l’alerte' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajouter un commentaire' })).toBeInTheDocument();
  });

  it('permet à un analyste de modifier le statut avec une note et affiche le succès', async () => {
    const { fetchMock } = setup('analyst', `/alerts/${alert.id}`);
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' });
    await user.type(screen.getByLabelText('Note de statut (facultative)'), 'Vérification en cours');
    await user.selectOptions(screen.getByLabelText('Statut'), 'investigating');
    await user.click(screen.getByRole('button', { name: 'Mettre à jour le statut' }));

    expect(await screen.findByText('Le statut de l’alerte a été mis à jour.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/alerts/${alert.id}/status`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'investigating', comment: 'Vérification en cours' }),
      }),
    );
  });

  it('permet d’ajouter un commentaire et d’affecter un analyste', async () => {
    // Mission 24 (V-04) : affecter l'alerte à un autre analyste est réservé aux administrateurs
    // (avant : scénario joué par un analyste).
    const { fetchMock } = setup('admin', `/alerts/${alert.id}`);
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' });
    await user.type(screen.getByLabelText('Commentaire d’investigation'), 'Vérifier le flux.');
    await user.click(screen.getByRole('button', { name: 'Ajouter un commentaire' }));
    expect(await screen.findByText('Vérifier le flux.')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Affectation'), 'analyst-id');
    await user.click(screen.getByRole('button', { name: 'Affecter l’alerte' }));
    expect(await screen.findByText('L’affectation de l’alerte a été mise à jour.')).toBeInTheDocument();
    expect(screen.getByText('SOC Analyst')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/alerts/${alert.id}/assignment`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ analystId: 'analyst-id' }),
      }),
    );
  });

  it.each(['admin', 'analyst'] as const)('masque le formulaire de commentaire sur une alerte résolue pour le rôle %s', async (role) => {
    setup(role, `/alerts/${alert.id}`, 'resolved');
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Actions analyste' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Commentaire d’investigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter un commentaire' })).not.toBeInTheDocument();
    expect(screen.getByText(/Les commentaires sont désactivés sur une alerte résolue/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rouvrir l’alerte' })).toBeInTheDocument();
  });

  it('demande confirmation avant la réouverture d’une alerte résolue', async () => {
    setup('admin', `/alerts/${alert.id}`, 'resolved');
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Rouvrir l’alerte' }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(await screen.findByText('L’alerte a été rouverte et replacée en investigation.')).toBeInTheDocument();
    expect(screen.getAllByText('En investigation').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Ajouter un commentaire' })).toBeInTheDocument();
  });

  it('affiche les erreurs du serveur lors d’un changement de statut', async () => {
    const harness = setup('analyst', `/alerts/${alert.id}`);
    harness.failStatus();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' });
    await user.selectOptions(screen.getByLabelText('Statut'), 'investigating');
    await user.click(screen.getByRole('button', { name: 'Mettre à jour le statut' }));
    expect(await screen.findByText('Cette transition est refusée.')).toBeInTheDocument();
  });

  it('Mission 22B : affiche le message ALERT_RESOLVED quand l’alerte a été résolue entre-temps', async () => {
    const harness = setup('analyst', `/alerts/${alert.id}`);
    harness.failStatus({
      code: 'ALERT_RESOLVED',
      message: 'Cette alerte est résolue : rouvrez-la avant de la modifier ou de la commenter.',
    });
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' });
    await user.selectOptions(screen.getByLabelText('Statut'), 'investigating');
    await user.click(screen.getByRole('button', { name: 'Mettre à jour le statut' }));
    expect(await screen.findByText('Cette alerte est résolue : rouvrez-la avant de la modifier ou de la commenter.'))
      .toBeInTheDocument();
  });

  it('Mission 24 (V-04) : sur l’alerte d’un collègue, un analyste peut seulement commenter', async () => {
    const { fetchMock } = setup('analyst', `/alerts/${alert.id}`, 'open', 'analyst-id');
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' });
    expect(await screen.findByText(/seuls cet analyste et les administrateurs peuvent en changer le statut/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Actions analyste' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Affectation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mettre à jour le statut' })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Commentaire d’investigation'), 'Avis d’un collègue.');
    await user.click(screen.getByRole('button', { name: 'Ajouter un commentaire' }));
    expect(await screen.findByText('Avis d’un collègue.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/alerts/${alert.id}/comments`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ text: 'Avis d’un collègue.' }) }),
    );
  });

  it('Mission 24 (V-04) : un viewer ne voit ni actions ni formulaire de commentaire', async () => {
    setup('viewer', `/alerts/${alert.id}`, 'open', 'analyst-id');
    render(<App />);

    await screen.findByRole('heading', { name: 'Signal d’anomalie réseau' });
    expect(screen.queryByRole('heading', { name: 'Actions analyste' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Commentaire d’investigation')).not.toBeInTheDocument();
  });

  it('Mission 24 (V-04) : sur une alerte libre, un analyste ne peut l’affecter qu’à lui-même', async () => {
    setup('analyst', `/alerts/${alert.id}`);
    render(<App />);

    await screen.findByRole('heading', { name: 'Actions analyste' });
    const options = Array.from((screen.getByLabelText('Affectation') as HTMLSelectElement).options).map((option) => option.value);
    expect(options).toEqual(['']);
  });

  it('n’affiche pas de lien mort quand la prédiction associée a été supprimée', async () => {
    const { fetchMock } = setup('admin', `/alerts/${alert.id}`);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const result = await original(input, init);
      if (String(input) !== `/api/v1/alerts/${alert.id}`) return result;
      return response(200, { ...(await result.json() as object), prediction: null });
    });
    render(<App />);

    expect(await screen.findByText('Prédiction supprimée ou introuvable')).toBeInTheDocument();
    expect(screen.getByText(alert.predictionId)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: alert.predictionId })).not.toBeInTheDocument();
  });

  it('signale un analyste affecté indisponible et permet à l’administrateur de retirer l’affectation', async () => {
    const { fetchMock } = setup('admin', `/alerts/${alert.id}`, 'open', 'compte-desactive');
    const user = userEvent.setup();
    render(<App />);

    const select = await screen.findByLabelText('Affectation');
    expect(select).toHaveValue('compte-desactive');
    expect(screen.getByRole('option', { name: 'Compte indisponible' })).toBeInTheDocument();

    await user.selectOptions(select, '');
    await user.click(screen.getByRole('button', { name: 'Réaffecter l’alerte' }));
    expect(await screen.findByText('L’affectation de l’alerte a été mise à jour.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/alerts/${alert.id}/assignment`,
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ analystId: null }) }),
    );
  });
});
