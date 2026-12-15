import { apiRequest } from '../../lib/api';

// Mission ASSIST-01 — assistant conversationnel (Gemini, appelé par le serveur AI-SOC).

export type AssistantTurn = { role: 'user' | 'model'; text: string };
export type AssistantStatus = { available: boolean; model?: string };
export type AssistantReply = { reply: string; truncated: boolean };

/** Mêmes limites que le serveur (assistant.routes.ts). */
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_CONVERSATION_CHARS = 6000;
export const MAX_TURNS = 20;

export function getAssistantStatus(signal?: AbortSignal): Promise<AssistantStatus> {
  return apiRequest<AssistantStatus>('/assistant', signal ? { signal } : {});
}

export function sendAssistantMessage(messages: AssistantTurn[], alertId?: string): Promise<AssistantReply> {
  return apiRequest<AssistantReply>('/assistant/chat', {
    method: 'POST',
    body: JSON.stringify({ messages: recentTurns(messages), ...(alertId ? { alertId } : {}) }),
  });
}

/**
 * Derniers échanges qui tiennent dans les limites du serveur. La conversation envoyée commence
 * toujours par un message de l'utilisateur, comme Gemini l'attend.
 */
export function recentTurns(messages: AssistantTurn[]): AssistantTurn[] {
  const kept: AssistantTurn[] = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0 && kept.length < MAX_TURNS; i -= 1) {
    const turn = messages[i]!;
    const text = turn.text.slice(0, MAX_MESSAGE_CHARS);
    if (total + text.length > MAX_CONVERSATION_CHARS) break;
    total += text.length;
    kept.unshift({ role: turn.role, text });
  }
  while (kept.length > 0 && kept[0]!.role !== 'user') kept.shift();
  return kept;
}
