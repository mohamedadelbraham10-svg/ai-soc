import { render, screen, within } from '@testing-library/react';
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

describe('structure de l’application et navigation', () => {
  beforeEach(() => window.history.replaceState({}, '', '/'));
  afterEach(() => vi.unstubAllGlobals());

  it('ouvre le tableau de bord avec une navigation latérale adaptée au rôle viewer', async () => {
    setupApp('viewer');
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' })).toBeInTheDocument();
    expect(screen.getByText('Bonjour viewer.')).toBeInTheDocument();
    expect(screen.getAllByText('Consultation').length).toBeGreaterThan(0);
    expect(document.title).toBe('Tableau de bord · AI-SOC');

    const navigation = screen.getByRole('navigation', { name: 'Navigation principale' });
    const expected: Array<[string, string]> = [
      ['Tableau de bord', '/'],
      ['Alertes', '/alerts'],
      ['Événements', '/events'],
      ['Prédictions', '/predictions'],
      ['Imports', '/imports'],
    ];
    for (const [name, href] of expected) {
      expect(within(navigation).getByRole('link', { name })).toHaveAttribute('href', href);
    }
    expect(within(navigation).getByRole('link', { name: 'Tableau de bord' })).toHaveAttribute('aria-current', 'page');
    expect(within(navigation).queryByRole('link', { name: 'Utilisateurs' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mot de passe' })).toHaveAttribute('href', '/account/password');
    expect(screen.getByRole('button', { name: 'Se déconnecter' })).toBeInTheDocument();
  });

  it('redirige viewer vers ImportsPage où il consulte l’historique sans formulaire', async () => {
    setupApp('viewer');
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('link', { name: 'Imports' }));

    expect(await screen.findByRole('heading', { name: 'Imports de données' })).toBeInTheDocument();
    expect(await screen.findByText('capture-septembre')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nouvel import' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Fichier')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).not.toBeInTheDocument();
  });

  it('permet à analyst d’ouvrir le formulaire d’import sans exposer le lien admin', async () => {
    setupApp('analyst');
    const user = userEvent.setup();
    render(<App />);

    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('link', { name: 'Imports' }));

    expect(await screen.findByRole('heading', { name: 'Nouvel import' })).toBeInTheDocument();
    expect(screen.getByLabelText('Fichier')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Utilisateurs' })).not.toBeInTheDocument();
  });

  it('regroupe les liens admin dans la navigation et préserve les parcours vers l’admin et les imports', async () => {
    setupApp('admin');
    const user = userEvent.setup();
    render(<App />);

    const navigation = await screen.findByRole('navigation', { name: 'Navigation principale' });
    const importsLink = screen.getByRole('link', { name: 'Imports' });
    const adminLink = screen.getByRole('link', { name: 'Utilisateurs' });
    expect(importsLink).toHaveAttribute('href', '/imports');
    expect(adminLink).toHaveAttribute('href', '/admin');
    expect(navigation).toContainElement(importsLink);
    expect(navigation).toContainElement(adminLink);

    await user.click(adminLink);
    expect(await screen.findByRole('heading', { name: 'Gestion des utilisateurs' })).toBeInTheDocument();
    expect(adminLink).toHaveAttribute('aria-current', 'page');
    expect(document.title).toBe('Utilisateurs · AI-SOC');
    await user.click(screen.getByRole('link', { name: 'Tableau de bord' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' })).toBeInTheDocument();
    await user.click(await screen.findByRole('link', { name: 'Imports' }));
    expect(await screen.findByRole('heading', { name: 'Imports de données' })).toBeInTheDocument();
  });

  it('ouvre et ferme le menu mobile (bouton, Échap, changement de page)', async () => {
    setupApp('analyst');
    const user = userEvent.setup();
    render(<App />);

    const toggle = await screen.findByRole('button', { name: 'Ouvrir le menu' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'navigation-laterale');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('Fermer le menu');

    await user.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await user.click(toggle);
    await user.click(screen.getByRole('link', { name: 'Imports' }));
    expect(await screen.findByRole('heading', { name: 'Imports de données' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ouvrir le menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('propose un lien d’évitement vers le contenu principal', async () => {
    setupApp('viewer');
    render(<App />);

    const skip = await screen.findByRole('link', { name: 'Aller au contenu' });
    expect(skip).toHaveAttribute('href', '#contenu');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'contenu');
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });
});
