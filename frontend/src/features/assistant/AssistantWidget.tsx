import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { BotIcon, CloseIcon, RetryIcon, SendIcon } from '../../components/icons';
import { getAssistantStatus, MAX_MESSAGE_CHARS, sendAssistantMessage, type AssistantTurn } from './assistantApi';

// Mission ASSIST-01 — bouton flottant et panneau de discussion avec l'assistant (Gemini).
// Masqué si le serveur n'a pas de clé configurée. La conversation reste dans la page (aucun
// stockage) ; seule l'alerte cochée par l'utilisateur est jointe, sans adresse IP.

type Message = AssistantTurn & { withAlert?: boolean; truncated?: boolean };

const SUGGESTIONS = [
  'Que signifie un signal d’anomalie ?',
  'Comment traiter une alerte ouverte ?',
  'Comment importer des flux réseau ?',
];
const ALERT_PATH = /^\/alerts\/([a-f\d]{24})$/i;

export default function AssistantWidget() {
  const location = useLocation();
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  // Alerte pour laquelle la case a été cochée : sur une autre page, la case est décochée.
  const [attachedFor, setAttachedFor] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const alertId = ALERT_PATH.exec(location.pathname)?.[1];
  const attachAlert = Boolean(alertId) && attachedFor === alertId;

  useEffect(() => {
    const controller = new AbortController();
    getAssistantStatus(controller.signal)
      .then((status) => setAvailable(status.available))
      .catch(() => setAvailable(false));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, sending]);

  if (!available) return null;

  function close() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  async function send(text: string) {
    const question = text.trim();
    if (!question || sending) return;
    const withAlert = Boolean(alertId && attachAlert);
    const next: Message[] = [...messages, { role: 'user', text: question, ...(withAlert ? { withAlert } : {}) }];
    setMessages(next);
    setDraft('');
    setError(null);
    setSending(true);
    try {
      const result = await sendAssistantMessage(next, withAlert ? alertId : undefined);
      setMessages([...next, { role: 'model', text: result.reply, ...(result.truncated ? { truncated: true } : {}) }]);
    } catch (caught) {
      // Le message reste affiché ; l'utilisateur peut le renvoyer après correction.
      setMessages(messages);
      setDraft(question);
      setError(caught instanceof ApiError ? caught.message : 'L’assistant est momentanément indisponible.');
    } finally {
      setSending(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send(draft);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send(draft);
    }
  }

  function reset() {
    setMessages([]);
    setError(null);
    setDraft('');
    inputRef.current?.focus();
  }

  return (
    <>
      {open && (
        <section
          aria-label="Assistant IA"
          className="fixed bottom-24 right-4 z-40 flex h-[min(36rem,calc(100vh-8rem))] w-[min(25rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-950/95 shadow-2xl shadow-black/50 backdrop-blur sm:right-6"
          onKeyDown={(event) => { if (event.key === 'Escape') close(); }}
          role="dialog"
        >
          <header className="flex items-center gap-3 border-b border-slate-800 px-4 py-3">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-cyan-400/10 text-cyan-300"><BotIcon className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-100">Assistant IA</h2>
              <p className="text-xs text-slate-400">Propulsé par Gemini (Google)</p>
            </div>
            <button aria-label="Nouvelle conversation" className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40" disabled={sending || messages.length === 0} onClick={reset} title="Nouvelle conversation" type="button">
              <RetryIcon className="h-4 w-4" />
            </button>
            <button aria-label="Fermer l’assistant" className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100" onClick={close} type="button">
              <CloseIcon className="h-4 w-4" />
            </button>
          </header>

          <div aria-live="polite" className="flex-1 space-y-3 overflow-y-auto px-4 py-4" ref={listRef}>
            <p className="rounded-lg border border-amber-500/25 bg-amber-500/[0.07] px-3 py-2 text-xs leading-relaxed text-amber-200/90">
              Vos messages sont envoyés à Google Gemini. N’y écrivez ni mot de passe ni donnée personnelle. Les réponses peuvent être inexactes : vérifiez-les.
            </p>
            {messages.length === 0 && (
              <div className="space-y-2">
                <p className="text-sm text-slate-400">Posez une question sur la sécurité, une alerte ou l’utilisation d’AI-SOC.</p>
                {SUGGESTIONS.map((suggestion) => (
                  <button className="block w-full rounded-lg border border-slate-800 px-3 py-2 text-left text-sm text-slate-300 hover:border-cyan-400/40 hover:bg-cyan-400/[0.06] hover:text-cyan-100" key={suggestion} onClick={() => void send(suggestion)} type="button">
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
            {messages.map((message, index) => (
              <div className={message.role === 'user' ? 'flex justify-end' : 'flex justify-start'} key={index}>
                <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm leading-relaxed ${message.role === 'user' ? 'rounded-br-sm bg-cyan-500/20 text-cyan-50' : 'rounded-bl-sm bg-slate-800/80 text-slate-100'}`}>
                  <span className="sr-only">{message.role === 'user' ? 'Vous : ' : 'Assistant : '}</span>
                  {message.text}
                  {message.withAlert && <span className="mt-1 block text-[11px] text-cyan-200/70">Alerte jointe (sans adresses IP)</span>}
                  {message.truncated && <span className="mt-1 block text-[11px] text-amber-200/80">Réponse coupée : elle était trop longue.</span>}
                </div>
              </div>
            ))}
            {sending && <p className="animate-pulse text-sm text-slate-400">L’assistant rédige sa réponse…</p>}
          </div>

          <form className="space-y-2 border-t border-slate-800 px-4 py-3" onSubmit={onSubmit}>
            {error && <p className="text-xs text-rose-300" role="alert">{error}</p>}
            {alertId && (
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input checked={attachAlert} className="h-4 w-4 accent-cyan-400" disabled={sending} onChange={(event) => setAttachedFor(event.target.checked ? alertId : null)} type="checkbox" />
                Joindre l’alerte ouverte (sans adresses IP)
              </label>
            )}
            <div className="flex items-end gap-2">
              <label className="sr-only" htmlFor="assistant-message">Votre message</label>
              <textarea
                className="max-h-32 min-h-[2.75rem] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none focus:ring-1 focus:ring-cyan-400"
                disabled={sending}
                id="assistant-message"
                maxLength={MAX_MESSAGE_CHARS}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Écrivez votre question…"
                ref={inputRef}
                rows={2}
                value={draft}
              />
              <button aria-label="Envoyer" className="grid h-11 w-11 place-items-center rounded-xl bg-cyan-500 text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40" disabled={sending || !draft.trim()} type="submit">
                <SendIcon className="h-4 w-4" />
              </button>
            </div>
            {draft.length > MAX_MESSAGE_CHARS - 200 && <p className="text-right text-[11px] text-slate-500">{draft.length} / {MAX_MESSAGE_CHARS}</p>}
          </form>
        </section>
      )}

      <button
        aria-expanded={open}
        aria-label={open ? 'Fermer l’assistant IA' : 'Ouvrir l’assistant IA'}
        className="fixed bottom-6 right-4 z-40 grid h-14 w-14 place-items-center rounded-full bg-gradient-to-br from-cyan-400 to-sky-600 text-slate-950 shadow-lg shadow-cyan-500/30 transition hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 sm:right-6"
        onClick={() => (open ? close() : setOpen(true))}
        ref={buttonRef}
        title="Assistant IA"
        type="button"
      >
        {open ? <CloseIcon className="h-6 w-6" /> : <BotIcon className="h-6 w-6" />}
      </button>
    </>
  );
}
