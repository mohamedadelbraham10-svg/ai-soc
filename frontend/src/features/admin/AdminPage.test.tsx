import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const admin = {
  id: '64a100000000000000000001',
  email: 'admin@example.test',
  displayName: 'Administratrice',
  role: 'admin',
  active: true,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
};

describe('page administration', () => {
  beforeEach(() => window.history.replaceState({}, '', '/admin'));
  afterEach(() => vi.unstubAllGlobals());

  it('liste les utilisateurs et permet la création synthétique', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') return response(200, { user: admin });
      if (url === '/api/v1/admin/users' && (!init || init.method === undefined || init.method === 'GET')) {
        return response(200, { users: [admin] });
      }
      if (url === '/api/v1/admin/users' && init?.method === 'POST') {
        return response(201, { user: {
          id: '64a100000000000000000002',
          email: 'analyst@example.test',
          displayName: 'Analyste synthétique',
          role: 'analyst',
          active: true,
          createdAt: '2026-12-01T12:00:00.000Z',
          updatedAt: '2026-12-01T12:00:00.000Z',
        } });
      }
      return response(404, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Gestion des utilisateurs' })).toBeInTheDocument();
    expect(await screen.findByText('admin@example.test')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter un utilisateur' }));
    await user.type(screen.getByLabelText('Email'), 'analyst@example.test');
    await user.type(screen.getByLabelText('Nom affiché'), 'Analyste synthétique');
    await user.type(screen.getByLabelText('Mot de passe'), 'strong-synthetic-password');
    await user.selectOptions(screen.getByLabelText('Rôle'), 'analyst');
    await user.click(screen.getByRole('button', { name: 'Créer l’utilisateur' }));

    expect(await screen.findByText('Utilisateur créé.')).toBeInTheDocument();
  });

  it('reste inaccessible pour analyst et viewer', async () => {
    for (const role of ['analyst', 'viewer'] as const) {
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') return response(200, {
          user: { id: `user-${role}`, email: `${role}@example.test`, displayName: role, role },
        });
        return response(403, { error: { message: 'Accès administrateur requis.' } });
      }));
      window.history.replaceState({}, '', '/admin');
      const { unmount } = render(<App />);
      await screen.findByText('Bonjour ' + role + '.');
      expect(screen.queryByRole('heading', { name: 'Gestion des utilisateurs' })).not.toBeInTheDocument();
      unmount();
      vi.unstubAllGlobals();
    }
  });
});
