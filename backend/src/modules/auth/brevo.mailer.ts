// Mission DEPLOY-01 — envoi des e-mails par l'API HTTPS de Brevo (port 443). L'offre gratuite de
// Render bloque les ports SMTP sortants (465 et 587) : SmtpOtpMailer n'y fonctionne pas.
import type { BrevoConfig } from '../../config/auth-otp.js';
import type { AccountMailer, MailContent } from './account.mail.js';
import { buildOtpMail, type OtpMailer, type OtpMessage } from './otp.mailer.js';

export const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

type Fetch = typeof fetch;

export class BrevoMailer implements OtpMailer, AccountMailer {
  constructor(
    private readonly config: BrevoConfig,
    private readonly fetchImpl: Fetch = fetch,
    private readonly timeoutMs = 10_000,
  ) {}

  async sendCode(message: OtpMessage): Promise<void> {
    await this.sendMail(message.to, buildOtpMail(message));
  }

  async sendMail(to: string, { subject, text }: MailContent): Promise<void> {
    const response = await this.fetchImpl(BREVO_SEND_URL, {
      method: 'POST',
      headers: { 'api-key': this.config.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { email: this.config.from }, to: [{ email: to }], subject, textContent: text }),
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    // Le corps de la réponse n'est jamais recopié : il peut citer le destinataire.
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Envoi Brevo refusé (HTTP ${response.status}).`);
  }
}
