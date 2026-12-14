// Mission AUTH-03 — textes des e-mails liés au compte. Aucun code ni lien dans l'objet : il
// apparaîtrait dans les notifications d'un écran verrouillé.
export type MailContent = { subject: string; text: string };

export interface AccountMailer {
  sendMail(to: string, content: MailContent): Promise<void>;
}

const contactAdmin = 'Si vous n’êtes pas à l’origine de cette action, prévenez immédiatement votre administrateur.';

function mail(subject: string, lines: string[]): MailContent {
  return { subject, text: ['Bonjour,', '', ...lines].join('\n') };
}

export function emailChangeCodeMail(code: string, validityMinutes: number): MailContent {
  return mail('Confirmez votre nouvelle adresse AI-SOC', [
    `Votre code de confirmation AI-SOC : ${code}`,
    '',
    `Ce code est valable ${validityMinutes} minutes. Saisissez-le dans AI-SOC pour utiliser cette adresse.`,
    'Ne le communiquez à personne.',
    '',
    'Vous n’avez rien demandé ? Ignorez ce message : aucune adresse ne sera modifiée.',
  ]);
}

/** Envoyé à la place du code : seul le titulaire de la boîte apprend que l'adresse est utilisée. */
export function emailAlreadyUsedMail(): MailContent {
  return mail('Adresse déjà associée à un compte AI-SOC', [
    'Une personne connectée à AI-SOC a demandé à utiliser cette adresse, mais elle est déjà associée à un compte.',
    'Aucune modification n’a été faite.',
  ]);
}

export function emailChangedMail(maskedNewEmail: string): MailContent {
  return mail('Votre adresse AI-SOC a été modifiée', [
    `L’adresse e-mail de votre compte AI-SOC est maintenant : ${maskedNewEmail}`,
    'Cette ancienne adresse ne permet plus de se connecter.',
    '',
    contactAdmin,
  ]);
}

export function passwordResetMail(link: string, validityMinutes: number): MailContent {
  return mail('Réinitialisation de votre mot de passe AI-SOC', [
    'Pour choisir un nouveau mot de passe, ouvrez ce lien :',
    link,
    '',
    `Il est valable ${validityMinutes} minutes et ne peut être utilisé qu’une seule fois.`,
    '',
    'Vous n’avez rien demandé ? Ignorez ce message : votre mot de passe reste inchangé.',
  ]);
}

export function passwordResetDoneMail(): MailContent {
  return mail('Votre mot de passe AI-SOC a été réinitialisé', [
    'Le mot de passe de votre compte AI-SOC vient d’être remplacé et toutes ses sessions ont été fermées.',
    '',
    contactAdmin,
  ]);
}

/** Mission AUTH-02. */
export function googleLinkedMail(): MailContent {
  return mail('Un compte Google a été lié à votre compte AI-SOC', [
    'Un compte Google permet maintenant de se connecter à votre compte AI-SOC.',
    'Vous pouvez le retirer depuis la page « Compte Google ».',
    '',
    contactAdmin,
  ]);
}
