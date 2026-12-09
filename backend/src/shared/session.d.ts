import 'express-session';

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    /** Mission 24C (M24A-05) : instant de l'authentification par mot de passe (ms depuis l'époque Unix). */
    authenticatedAt?: number;
    /** Mission 24C (M24A-05) : empreinte courte du hachage du mot de passe au moment de la connexion. */
    credentialTag?: string;
  }
}
