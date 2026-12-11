import { createContext, useContext } from 'react';

// Contexte de session partagé par les pages. Il vit hors de App.tsx pour que ce fichier
// n'exporte que des composants (rechargement à chaud de Vite fiable).

export type SessionUser = {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'analyst' | 'viewer';
};

export type AuthContextValue = {
  user: SessionUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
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
