// Mission AUTH-01 — envoi SMTP. La partie Mailpit n'est exécutée qu'avec AI_SOC_MAILPIT_TEST=1
// (SMTP 127.0.0.1:1025, API 127.0.0.1:8025, sur ce poste). Aucun e-mail ne sort du poste.
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { SmtpOtpMailer } from '../src/modules/auth/otp.mailer.js';

const mailpit = process.env.AI_SOC_MAILPIT_TEST === '1' ? describe : describe.skip;
const local = { host: '127.0.0.1', port: 1025, security: 'none' as const, from: 'noreply@ai-soc.test' };
const mailpitApi = 'http://127.0.0.1:8025/api/v1';

async function messagesTo(address: string) {
  const response = await fetch(`${mailpitApi}/search?query=${encodeURIComponent(`to:${address}`)}`);
  return ((await response.json()) as { messages: { ID: string; Subject: string }[] }).messages;
}

mailpit('AUTH-01 — envoi vers Mailpit', () => {
  it('remet un message français lisible, avec le code dans le texte et pas dans l’objet', async () => {
    const to = `test-${Date.now()}@example.test`;
    await new SmtpOtpMailer(local).sendCode({ to, code: '048213', validityMinutes: 5 });
    const messages = await messagesTo(to);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.Subject).toBe('Votre code de connexion AI-SOC');
    const message = await (await fetch(`${mailpitApi}/message/${messages[0]!.ID}`)).json() as { Text: string; HTML: string; From: { Address: string } };
    expect(message.From.Address).toBe('noreply@ai-soc.test');
    expect(message.Text).toContain('Votre code de connexion AI-SOC : 048213');
    expect(message.Text).toContain('n’êtes pas à l’origine');
    expect(message.HTML).toBe('');
  });

  it('starttls exigé : refuse d’envoyer si le serveur ne chiffre pas', async () => {
    const to = `clair-${Date.now()}@example.test`;
    await expect(new SmtpOtpMailer({ ...local, security: 'starttls' }).sendCode({ to, code: '111111', validityMinutes: 5 })).rejects.toThrow();
    expect(await messagesTo(to)).toHaveLength(0);
  });
});

describe('AUTH-01 — pannes SMTP', () => {
  it('serveur absent : erreur', async () => {
    const mailer = new SmtpOtpMailer({ ...local, port: 9 });
    await expect(mailer.sendCode({ to: 'a@example.test', code: '111111', validityMinutes: 5 })).rejects.toMatchObject({ code: expect.any(String) });
  });

  it('serveur muet : abandon après le délai prévu', async () => {
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address() as { port: number };
    const startedAt = Date.now();
    await expect(new SmtpOtpMailer({ ...local, port }).sendCode({ to: 'a@example.test', code: '111111', validityMinutes: 5 })).rejects.toThrow();
    expect(Date.now() - startedAt).toBeLessThan(9_000);
    server.close();
  }, 15_000);
});
