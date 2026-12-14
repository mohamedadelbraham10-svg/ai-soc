import 'express-session';
import type { GoogleFlow } from '../modules/auth/google.routes.js';

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    /** Mission 24C (M24A-05) : instant de l'authentification par mot de passe (ms depuis l'époque Unix). */
    authenticatedAt?: number;
    /** Mission 24C (M24A-05) : empreinte courte du hachage du mot de passe au moment de la connexion. */
    credentialTag?: string;
    /** Mission AUTH-01 : instant de la validation du code e-mail (ms depuis l'époque Unix). */
    secondFactorAt?: number;
    /** Mission AUTH-01 : connexion en attente du code. Cette session n'est PAS authentifiée. */
    pendingChallengeId?: string;
    /** Mission AUTH-02 : départ vers Google en attente de retour. N'authentifie pas. */
    googleFlow?: GoogleFlow;
  }
}
