import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

// Mission 26 : convention commune des tableaux et formatage des nombres de la page Imports.

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const admin = { id: 'u-admin', email: 'admin@example.test', displayName: 'Admin', role: 'admin' as const };

const importRecord = {
  id: 'import-1',
  createdBy: '12345678abcdef1234567890',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:05.000Z',
  logicalName: 'capture-volumineuse',
  format: 'csv',
  profile: 'network-flow-v1',
  status: 'completed_with_errors',
  recordCount: 13579,
  acceptedCount: 12345,
  rejectedCount: 1234,
  errorCount: 1234,
  errors: [{ lineNumber: 10234, field: 'source_ip', message: 'Adresse invalide.' }],
  errorsTruncated: true,
  fileSizeBytes: Math.round(2.5 * 1024 * 1024),
};

function stubApi(path: string) {
  window.history.replaceState({}, '', path);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/v1/auth/me') return response(200, { user: admin });
    if (url === '/api/v1/imports/profiles') return response(200, { profiles: [] });
    if (url.startsWith('/api/v1/imports?')) return response(200, { imports: [importRecord], nextCursor: null });
    if (url === '/api/v1/admin/users') return response(200, { users: [{ ...admin, active: true, lastLoginAt: null, createdAt: '2026-12-01T10:00:00.000Z' }] });
    if (url.startsWith('/api/v1/events?')) return response(200, { events: [{ id: 'e'.repeat(24), importId: 'f'.repeat(24), recordNumber: 1, profile: 'network-flow-v1', kind: 'network_flow', observedAt: '2026-12-01T10:00:00.000Z', ingestedAt: '2026-12-01T10:00:00.000Z', protocol: 'tcp', flow: { bytes: 1200 } }], nextCursor: null });
    if (url.startsWith('/api/v1/predictions?')) return response(200, { items: [], nextCursor: null });
    if (url === '/api/v1/alerts/assignees') return response(200, { assignees: [] });
    if (url.startsWith('/api/v1/alerts?')) return response(200, { items: [], page: 1, limit: 20, total: 0, totalPages: 1 });
    return response(404, { error: { message: 'Non simulé.' } });
  }));
}

describe('Mission 26 — page Imports : nombres au format français', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('groupe les milliers des effectifs et des erreurs, et affiche la taille avec une virgule', async () => {
    stubApi('/imports');
    render(<App />);

    const table = await screen.findByRole('table', { name: 'Historique des imports' });
    const row = within(table).getByText('capture-volumineuse').closest('tr')!;
    expect(row).toHaveTextContent(/12\s345 acceptée\(s\)/);
    expect(row).toHaveTextContent(/1\s234 rejetée\(s\)/);
    expect(within(row).getByText(/^1\s234 erreur\(s\)$/)).toBeInTheDocument();
    expect(row).toHaveTextContent('Taille : 2,5 Mio');
  });

  it('ne formate ni les numéros de ligne ni les identifiants', async () => {
    stubApi('/imports');
    render(<App />);

    const table = await screen.findByRole('table', { name: 'Historique des imports' });
    expect(within(table).getByText(/Ligne 10234/)).toBeInTheDocument();
    expect(within(table).getByText(/Créateur : 12345678/)).toBeInTheDocument();
  });
});

describe('Mission 26 — convention commune des tableaux', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['/imports', 'Historique des imports', 6],
    ['/admin', 'Comptes utilisateurs', 5],
    ['/events', 'Historique des événements', 8],
  ])('%s : tableau nommé, en-têtes de colonne déclarés, casse normale', async (path, name, columns) => {
    stubApi(path);
    render(<App />);

    const table = await screen.findByRole('table', { name });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers).toHaveLength(columns);
    for (const header of headers) {
      expect(header).toHaveAttribute('scope', 'col');
      expect(header.className).not.toMatch(/\buppercase\b/);
      expect(header.closest('thead, tr')?.className ?? '').not.toMatch(/\buppercase\b/);
    }
  });
});
