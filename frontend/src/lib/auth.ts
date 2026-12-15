import { createContext, useContext } from 'react';

// Contexte de session partagé par les pages. Il vit hors de App.tsx pour que ce fichier
// n'exporte que des composants (rechargement à chaud de Vite fiable).

export type SessionUser = {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'analyst' | 'viewer';
  /** Mission AUTH-06 : compte créé avec Google, sans mot de passe connu. */
  passwordless?: true;
};

/** Mission AUTH-01 : réponse du serveur quand un code envoyé par e-mail est attendu. */
export type OtpChallenge = {
  otpRequired: true;
  maskedEmail: string;
  codeExpiresInSeconds: number;
  /** null : plus aucun renvoi possible pour cette connexion. */
  resendInSeconds: number | null;
  /** Absent lors d'une reprise après rechargement de la page. */
  delivery?: 'sent' | 'failed';
};

/** Défi en cours ; les durées du serveur sont comptées à partir de `receivedAt` (horloge locale). */
export type PendingOtp = OtpChallenge & { receivedAt: number };

export type AuthContextValue = {
  user: SessionUser | null;
  loading: boolean;
  /** Renvoie « otp » si un code est attendu : la session n'est pas encore ouverte. */
  login: (email: string, password: string) => Promise<'authenticated' | 'otp'>;
  pendingOtp: PendingOtp | null;
  verifyOtp: (code: string) => Promise<void>;
  resendOtp: () => Promise<void>;
  /** Abandonne la vérification en cours et revient au formulaire de connexion. */
  cancelOtp: () => Promise<void>;
  /** La vérification a été interrompue par le serveur : il faut se reconnecter. */
  otpInterrupted: string;
  logout: () => Promise<void>;
  /** La session ouverte a expiré (401 UNAUTHENTICATED sur une requête authentifiée). */
  sessionExpired: boolean;
  /** La vérification initiale de session n'a pas pu joindre le serveur. */
  serverUnreachable: boolean;
  /** Relance la vérification de session (après le retour du serveur). */
  refreshSession: () => Promise<void>;
};

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth doit être utilisé dans AuthProvider.');
  return context;
}
