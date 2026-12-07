import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

type MockResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};

function response(status: number, body: unknown): MockResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const importProfiles = [
  {
    id: 'network-flow-v1',
    label: 'Flux réseau v1',
    kind: 'network_flow',
    requiredFields: ['timestamp', 'source_ip', 'destination_ip', 'protocol'],
    optionalFields: ['source_port', 'destination_port', 'bytes', 'packets', 'duration_ms'],
  },
  {
    id: 'security-event-v1',
    label: 'Événement de sécurité v1',
    kind: 'security_event',
    requiredFields: ['timestamp', 'event_type', 'severity'],
    optionalFields: ['source_ip', 'destination_ip', 'protocol', 'action', 'message'],
  },
];

const importHistory = {
  id: 'import-history-1',
  createdBy: '12345678abcdef1234567890',
  createdAt: '2026-09-25T10:00:00.000Z',
  updatedAt: '2026-09-25T10:00:01.000Z',
  logicalName: 'capture-septembre',
  format: 'csv',
  profile: 'network-flow-v1',
  status: 'completed',
  recordCount: 1,
  acceptedCount: 1,
  rejectedCount: 0,
  errorCount: 0,
  errors: [],
  errorsTruncated: false,
  fileSizeBytes: 100,
};

function setupApp(role: 'admin' | 'analyst' | 'viewer') {
  window.history.replaceState({}, '', '/');
  const activeUser = {
    id: `user-${role}`,
    email: `${role}@example.test`,
    displayName: role,
    role,
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/v1/auth/me') return response(200, { user: activeUser });
    if (url === '/api/v1/dashboard/summary') return response(200, { summary: { totalEvents: 1, totalPredictions: 0, anomalySignals: 0, normalPredictions: 0 } });
    if (url === '/api/v1/admin/users') return response(200, { users: [activeUser] });
    if (url === '/api/v1/imports/profiles') return response(200, { profiles: importProfiles });
    if (url.startsWith('/api/v1/imports?')) {
      return response(200, { imports: [importHistory], nextCursor: null });
    }
    return response(404, { error: { message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('navigation et intégration Sprint 2', () => {
  beforeEach(() => window.history.replaceState({}, '', '/'));
  afterEach(() => vi.unstubAllGlobals());

  it('présente les fonctions d’import réelles dans la carte Sprint 2', async () => {
    setupApp('viewer');
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sprint 2 — Import et gestion des événements' })).toBeInTheDocument();
    expect(screen.getByText('Import contrôlé des événements de sécurité, validation, normalisation, stockage et consultation de l’historique.')).toBeInTheDocument();
    expect(screen.getByText('Import CSV UTF-8')).toBeInTheDocument();
    expect(screen.getByText('Import JSONL UTF-8')).toBeInTheDocument();
    expect(screen.getByText(/network-flow-v1/)).toBeInTheDocument();
    expect(screen.getByText(/security-event-v1/)).toBeInTheDocument();
    expect(screen.getByText('Validation et normalisation côté backend')).toBeInTheDocument();
    expect(screen.getByText('Historique des imports')).toBeInTheDocument();
    expect(screen.getByText('Gestion des erreurs d’import')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sprint 1' })).toBeInTheDocument();
  });

  it('redirige viewer vers ImportsPage où il consulte l’historique sans formulaire', async () => {
    setupApp('viewer');
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('link', { name: 'Consulter les imports' }));

    expect(await screen.findByRole('heading', { name: 'Imports de données' })).toBeInTheDocument();
    expect(await screen.findByText('capture-septembre')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nouvel import' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Fichier')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ouvrir l’espace administrateur' })).not.toBeInTheDocument();
  });

  it('permet à analyst d’ouvrir le formulaire d’import sans exposer le lien admin', async () => {
    setupApp('analyst');
    const user = userEvent.setup();
    render(<App />);

    expect(screen.queryByRole('link', { name: 'Ouvrir l’espace administrateur' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('link', { name: 'Consulter les imports' }));

    expect(await screen.findByRole('heading', { name: 'Nouvel import' })).toBeInTheDocument();
    expect(screen.getByLabelText('Fichier')).toBeInTheDocument();
  });

  it('espace les liens admin et préserve les parcours vers l’admin et les imports', async () => {
    setupApp('admin');
    const user = userEvent.setup();
    render(<App />);

    const navigation = await screen.findByRole('navigation', { name: 'Navigation principale' });
    const importsLink = screen.getByRole('link', { name: 'Consulter les imports' });
    const adminLink = screen.getByRole('link', { name: 'Ouvrir l’espace administrateur' });
    expect(importsLink).toHaveAttribute('href', '/imports');
    expect(adminLink).toHaveAttribute('href', '/admin');
    expect(importsLink.parentElement).toBe(navigation);
    expect(adminLink.parentElement).toBe(navigation);
    expect(navigation).toHaveClass('gap-x-6');

    await user.click(adminLink);
    expect(await screen.findByRole('heading', { name: 'Gestion des utilisateurs' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: "Retour à l'accueil" }));
    await user.click(await screen.findByRole('link', { name: 'Consulter les imports' }));
    expect(await screen.findByRole('heading', { name: 'Imports de données' })).toBeInTheDocument();
  });
});
