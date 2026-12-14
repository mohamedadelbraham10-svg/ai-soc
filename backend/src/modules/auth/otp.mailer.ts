// Mission AUTH-01 — envoi du code par e-mail (SMTP). En développement : Mailpit, sur ce poste.
import nodemailer from 'nodemailer';
import type { SmtpConfig } from '../../config/auth-otp.js';
import type { AccountMailer, MailContent } from './account.mail.js';

export type OtpMessage = { to: string; code: string; validityMinutes: number };

export interface OtpMailer {
  sendCode(message: OtpMessage): Promise<void>;
}

export function buildOtpMail({ code, validityMinutes }: Pick<OtpMessage, 'code' | 'validityMinutes'>) {
  return {
    // Le code n'est pas dans l'objet : il apparaîtrait dans les notifications d'un écran verrouillé.
    subject: 'Votre code de connexion AI-SOC',
    text: [
      'Bonjour,',
      '',
      `Votre code de connexion AI-SOC : ${code}`,
      '',
      `Ce code est valable ${validityMinutes} minutes et ne peut être utilisé qu’une seule fois.`,
      'Ne le communiquez à personne : l’équipe AI-SOC ne vous le demandera jamais.',
      '',
      'Vous n’êtes pas à l’origine de cette connexion ? Votre mot de passe est connu d’un tiers :',
      'changez-le dès que possible et prévenez votre administrateur.',
    ].join('\n'),
  };
}

export class SmtpOtpMailer implements OtpMailer, AccountMailer {
  private readonly transport;

  constructor(private readonly config: SmtpConfig) {
    this.transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.security === 'tls',
      requireTLS: config.security === 'starttls',
      ignoreTLS: config.security === 'none',
      ...(config.user && config.password ? { auth: { user: config.user, pass: config.password } } : {}),
      tls: { minVersion: 'TLSv1.2' },
      connectionTimeout: 5_000,
      greetingTimeout: 5_000,
      socketTimeout: 10_000,
      // Le message contient le code : aucune trace du dialogue SMTP.
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async sendCode(message: OtpMessage): Promise<void> {
    await this.sendMail(message.to, buildOtpMail(message));
  }

  async sendMail(to: string, { subject, text }: MailContent): Promise<void> {
    await this.transport.sendMail({ from: this.config.from, to: { name: '', address: to }, subject, text });
  }
}
