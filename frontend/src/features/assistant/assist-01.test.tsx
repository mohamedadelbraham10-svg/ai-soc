// Mission ASSIST-01 — bouton flottant de l'assistant IA (Gemini).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { recentTurns } from './assistantApi';

function response(status: number, body?: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
const analyst = { id: '64a100000000000000000002', email: 'analyste@example.test', displayName: 'Analyste', role: 'analyst' };
const alertId = '64a1000000000000000000aa';

function stubApi(routes: Record<string, (init?: RequestInit) => ReturnType<typeof response>>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '').split('?')[0];
    const handler = routes[`${init?.method ?? 'GET'} ${path}`];
    return handler ? handler(init) : response(404, { error: { code: 'NOT_FOUND', message: 'x' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
function open(path: string) {
  window.history.replaceState({}, '', path);
  render(<App />);
  return userEvent.setup();
}
const chatBodies = (fetchMock: ReturnType<typeof stubApi>) => fetchMock.mock.calls
  .filter(([input, init]) => String(input).endsWith('/assistant/chat') && init?.method === 'POST')
  .map(([, init]) => JSON.parse(String(init!.body)));

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('ASSIST-01 — assistant IA', () => {
  it('reste masqué quand le serveur n’a pas de clé Gemini', async () => {
    stubApi({
      'GET /auth/me': () => response(200, { user: analyst }),
      'GET /assistant': () => response(200, { available: false }),
    });
    open('/');
    await screen.findByRole('button', { name: /Se déconnecter/ });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ouvrir l’assistant IA' })).not.toBeInTheDocument());
  });

  it('ouvre le panneau, envoie une question et affiche la réponse', async () => {
    const fetchMock = stubApi({
      'GET /auth/me': () => response(200, { user: analyst }),
      'GET /assistant': () => response(200, { available: true, model: 'gemini-test' }),
      'POST /assistant/chat': () => response(200, { reply: 'Un signal d’anomalie n’est pas une attaque confirmée.', truncated: false }),
    });
    const user = open('/');
    await user.click(await screen.findByRole('button', { name: 'Ouvrir l’assistant IA' }));
    const dialog = screen.getByRole('dialog', { name: 'Assistant IA' });
    expect(dialog).toHaveTextContent('Vos messages sont envoyés à Google Gemini');
    await user.type(screen.getByLabelText('Votre message'), 'Que veut dire ce score ?{Enter}');
    expect(await screen.findByText('Un signal d’anomalie n’est pas une attaque confirmée.')).toBeInTheDocument();
    expect(chatBodies(fetchMock)).toEqual([{ messages: [{ role: 'user', text: 'Que veut dire ce score ?' }] }]);
    const post = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/assistant/chat'))!;
    expect(new Headers(post[1]!.headers).get('X-CSRF-Guard')).toBe('1');
  });

  it('ne joint l’alerte ouverte que si la case est cochée', async () => {
    const fetchMock = stubApi({
      'GET /auth/me': () => response(200, { user: analyst }),
      'GET /assistant': () => response(200, { available: true }),
      'POST /assistant/chat': () => response(200, { reply: 'Analyse prudente.', truncated: false }),
    });
    const user = open(`/alerts/${alertId}`);
    await user.click(await screen.findByRole('button', { name: 'Ouvrir l’assistant IA' }));
    const checkbox = screen.getByRole('checkbox', { name: 'Joindre l’alerte ouverte (sans adresses IP)' });
    expect(checkbox).not.toBeChecked();
    await user.type(screen.getByLabelText('Votre message'), 'Question générale{Enter}');
    await screen.findByText('Analyse prudente.');
    await user.click(checkbox);
    await user.type(screen.getByLabelText('Votre message'), 'Et cette alerte ?{Enter}');
    await screen.findByText('Alerte jointe (sans adresses IP)');
    const bodies = chatBodies(fetchMock);
    expect(bodies[0]).not.toHaveProperty('alertId');
    expect(bodies[1].alertId).toBe(alertId);
  });

  it('affiche l’erreur du serveur et rend le message pour le renvoyer', async () => {
    stubApi({
      'GET /auth/me': () => response(200, { user: analyst }),
      'GET /assistant': () => response(200, { available: true }),
      'POST /assistant/chat': () => response(429, { error: { code: 'ASSISTANT_QUOTA', message: 'Le quota du service Gemini est atteint. Réessayez plus tard.' } }),
    });
    const user = open('/');
    await user.click(await screen.findByRole('button', { name: 'Ouvrir l’assistant IA' }));
    await user.click(screen.getByRole('button', { name: 'Que signifie un signal d’anomalie ?' }));
    const dialog = screen.getByRole('dialog', { name: 'Assistant IA' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Le quota du service Gemini est atteint');
    expect(screen.getByLabelText('Votre message')).toHaveValue('Que signifie un signal d’anomalie ?');
  });

  it('se ferme avec Échap et rend le focus au bouton', async () => {
    stubApi({
      'GET /auth/me': () => response(200, { user: analyst }),
      'GET /assistant': () => response(200, { available: true }),
    });
    const user = open('/');
    await user.click(await screen.findByRole('button', { name: 'Ouvrir l’assistant IA' }));
    expect(screen.getByLabelText('Votre message')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ouvrir l’assistant IA' })).toHaveFocus();
  });
});

describe('ASSIST-01 — recentTurns', () => {
  it('garde les derniers échanges sous la limite et commence par l’utilisateur', () => {
    const long = 'x'.repeat(2000);
    const turns = [
      { role: 'user' as const, text: 'ancien' },
      { role: 'model' as const, text: long },
      { role: 'user' as const, text: long },
      { role: 'model' as const, text: long },
      { role: 'user' as const, text: 'dernière question' },
    ];
    const kept = recentTurns(turns);
    expect(kept[0]!.role).toBe('user');
    expect(kept[kept.length - 1]!.text).toBe('dernière question');
    expect(kept.reduce((sum, t) => sum + t.text.length, 0)).toBeLessThanOrEqual(6000);
    expect(recentTurns([{ role: 'user', text: 'y'.repeat(2500) }])[0]!.text).toHaveLength(2000);
  });
});
