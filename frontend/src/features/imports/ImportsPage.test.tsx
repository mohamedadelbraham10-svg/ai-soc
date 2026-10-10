import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

type MockResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};

function response(status: number, body: unknown): MockResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

const profiles = [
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

const importedFile = {
  id: 'import-1',
  createdBy: '12345678abcdef1234567890',
  createdAt: '2026-09-25T10:00:00.000Z',
  updatedAt: '2026-09-25T10:00:01.000Z',
  logicalName: 'network',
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

function setupApp(role: 'admin' | 'analyst' | 'viewer', overrides: { failUpload?: boolean } = {}) {
  window.history.replaceState({}, '', '/imports');
  const activeUser = {
    id: `user-${role}`,
    email: `${role}@example.test`,
    displayName: role,
    role,
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/auth/me') return response(200, { user: activeUser });
    if (url === '/api/v1/dashboard/summary') return response(200, { summary: { totalEvents: 0, totalPredictions: 0, anomalySignals: 0, normalPredictions: 0 } });
    if (url === '/api/v1/imports/profiles') return response(200, { profiles });
    if (url.startsWith('/api/v1/imports?') && init?.method !== 'POST') {
      return response(200, { imports: [], nextCursor: null });
    }
    if (url.startsWith('/api/v1/imports?') && init?.method === 'POST') {
      if (overrides.failUpload) {
        return response(413, { error: { code: 'FILE_TOO_LARGE', message: 'Le fichier dépasse la limite de 25 Mio.' } });
      }
      return response(201, { import: importedFile });
    }
    return response(404, { error: { message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('interface des imports', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/imports');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('permet à admin de choisir un profil et d’envoyer un fichier FormData', async () => {
    const fetchMock = setupApp('admin');
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Nouvel import' })).toBeInTheDocument();
    expect(screen.getByText('Importez des événements réseau et de sécurité au format CSV UTF-8 ou JSON Lines UTF-8. Les données sont validées et normalisées par le serveur avant leur enregistrement.')).toBeInTheDocument();
    expect(screen.getByText(/25 Mio · 100 000 enregistrements · ZIP refusés/)).toBeInTheDocument();
    expect(screen.getByLabelText('Profil de données')).toBeInTheDocument();
    expect(screen.getByLabelText('Format déclaré')).toBeInTheDocument();
    expect(await screen.findByText('timestamp, source_ip, destination_ip, protocol')).toBeInTheDocument();
    expect(screen.getByText(/Colonnes facultatives/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Nom logique'), 'capture-septembre');
    const file = new File([
      'timestamp,source_ip,destination_ip,protocol\n2026-09-25T10:00:00Z,192.0.2.1,198.51.100.7,tcp',
    ], 'network.csv', { type: 'text/csv' });
    await user.upload(screen.getByLabelText('Fichier'), file);
    await user.click(screen.getByRole('button', { name: 'Importer le fichier' }));

    expect(await screen.findByRole('status')).toHaveTextContent('1 enregistrement(s) importé(s).');
    const upload = fetchMock.mock.calls.find(([url, init]) => String(url).startsWith('/api/v1/imports?') && init?.method === 'POST');
    expect(upload).toBeDefined();
    const [, requestInit] = upload as [RequestInfo | URL, RequestInit];
    expect(requestInit.body).toBeInstanceOf(FormData);
    const headers = new Headers(requestInit.headers);
    expect(headers.get('X-CSRF-Guard')).toBe('1');
    expect(headers.has('Content-Type')).toBe(false);
  });

  it('laisse viewer en lecture seule', async () => {
    setupApp('viewer');
    render(<App />);

    expect(await screen.findByText(/Ton rôle permet la consultation/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nouvel import' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Fichier')).not.toBeInTheDocument();
  });

  it('affiche les erreurs serveur de taille et évite de soumettre le fichier', async () => {
    setupApp('analyst', { failUpload: true });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('heading', { name: 'Nouvel import' });

    await user.type(screen.getByLabelText('Nom logique'), 'grand-fichier');
    const file = new File(['abc'], 'network.csv', { type: 'text/csv' });
    await user.upload(screen.getByLabelText('Fichier'), file);
    await user.click(screen.getByRole('button', { name: 'Importer le fichier' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Le fichier dépasse la limite de 25 Mio.'));
  });
});
