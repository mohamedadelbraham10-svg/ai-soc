import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Notice } from '../../components/states';
import { ApiError } from '../../lib/api';
import { useAuth, type PendingOtp } from '../../lib/auth';

// Mission AUTH-01 — saisie du code à 6 chiffres reçu par e-mail. Les durées affichées sont
// indicatives : seul le serveur décide si un code est valable.

const CODE_LENGTH = 6;

function formatDuration(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`;
}

function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Vérification impossible. Réessayez.';
  switch (error.code) {
    case 'OTP_RESEND_TOO_SOON': return 'Patientez une minute avant de demander un nouveau code.';
    case 'OTP_RESEND_LIMIT': return 'Nombre maximal de renvois atteint. Revenez à la connexion pour recevoir un nouveau code.';
    case 'OTP_RATE_LIMITED': return 'Trop de codes demandés. Réessayez plus tard.';
    case 'LOGIN_RATE_LIMITED': return 'Trop de tentatives. Réessayez plus tard.';
    default: return error.message;
  }
}

export default function OtpStep({ pending }: { pending: PendingOtp }) {
  const { verifyOtp, resendOtp, cancelOtp } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'verify' | 'resend' | 'cancel' | null>(null);
  const [resent, setResent] = useState(false);
  const [now, setNow] = useState(pending.receivedAt);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const elapsed = Math.max(0, Math.floor((now - pending.receivedAt) / 1000));
  const codeSeconds = Math.max(0, pending.codeExpiresInSeconds - elapsed);
  const resendSeconds = pending.resendInSeconds === null ? null : Math.max(0, pending.resendInSeconds - elapsed);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || code.length !== CODE_LENGTH) return;
    setError('');
    setResent(false);
    setBusy('verify');
    try {
      await verifyOtp(code);
    } catch (requestError) {
      setError(errorMessage(requestError));
      setCode('');
      input.current?.focus();
    } finally {
      setBusy(null);
    }
  }

  async function handleResend() {
    setError('');
    setResent(false);
    setBusy('resend');
    try {
      await resendOtp();
      setCode('');
      setResent(true);
      input.current?.focus();
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setBusy(null);
    }
  }

  async function handleCancel() {
    setBusy('cancel');
    await cancelOtp();
  }

  const linkClass = 'rounded text-sm font-medium text-cyan-300 outline-none transition hover:text-cyan-100 focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-not-allowed disabled:text-slate-400';

  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight text-white">Vérification en deux étapes</h1>
      {pending.delivery === 'failed' ? (
        <Notice className="mt-6" tone="warning">
          <strong className="font-semibold">Le code n’a pas pu être envoyé.</strong> Demandez un nouveau code dans un instant. Si le problème continue, contactez l’administrateur.
        </Notice>
      ) : (
        <p className="mt-2 text-sm leading-6 text-slate-400">
          Un code à {CODE_LENGTH} chiffres a été envoyé à <span className="font-medium text-slate-200">{pending.maskedEmail}</span>. Pensez à vérifier vos courriers indésirables.
        </p>
      )}
      {resent && pending.delivery === 'sent' && (
        <Notice className="mt-6" tone="success">Nouveau code envoyé. L’ancien code n’est plus valable.</Notice>
      )}

      <form className="mt-8 space-y-5" onSubmit={handleSubmit}>
        <div>
          <label className="block text-sm font-medium" htmlFor="otp-code">Code de vérification</label>
          <input
            aria-describedby="otp-validity"
            aria-invalid={error ? true : undefined}
            autoComplete="one-time-code"
            className="mt-2 w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-3 text-center font-mono text-2xl tracking-[0.5em] shadow-inner shadow-black/20 outline-none transition hover:border-slate-600 focus:border-cyan-400 focus:bg-slate-950 focus:ring-4 focus:ring-cyan-400/15"
            id="otp-code"
            inputMode="numeric"
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH))}
            ref={input}
            required
            type="text"
            value={code}
          />
          <p className="mt-2 text-xs text-slate-400" id="otp-validity">
            {pending.delivery === 'failed'
              ? 'Aucun code n’est parti par e-mail.'
              : codeSeconds > 0
                ? `Code valable encore ${formatDuration(codeSeconds)}`
                : 'Ce code a expiré. Demandez-en un nouveau.'}
          </p>
        </div>

        {error && <p className="text-sm text-rose-300" role="alert">{error}</p>}

        <button
          className="btn-shine w-full rounded-lg bg-gradient-to-r from-cyan-400 to-sky-400 px-4 py-2.5 font-semibold text-slate-950 shadow-lg shadow-cyan-500/25 transition duration-200 hover:-translate-y-px hover:shadow-cyan-400/40 hover:brightness-110 active:translate-y-0 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"
          disabled={busy !== null || code.length !== CODE_LENGTH}
          type="submit"
        >
          {busy === 'verify' ? 'Vérification…' : 'Valider le code'}
        </button>
      </form>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <button className={linkClass} disabled={busy !== null} onClick={() => void handleCancel()} type="button">
          Retour à la connexion
        </button>
        {resendSeconds === null ? (
          <span className="text-sm text-slate-400">Plus aucun renvoi possible</span>
        ) : (
          <button className={linkClass} disabled={busy !== null || resendSeconds > 0} onClick={() => void handleResend()} type="button">
            {resendSeconds > 0 ? `Renvoyer le code (${formatDuration(resendSeconds)})` : 'Renvoyer le code'}
          </button>
        )}
      </div>
    </>
  );
}
