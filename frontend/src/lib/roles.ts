import type { SessionUser } from './auth';

/** Libellés des rôles affichés dans l'interface. */
export const roleLabels: Record<SessionUser['role'], string> = {
  admin: 'Administrateur',
  analyst: 'Analyste',
  viewer: 'Consultation',
};

/** Initiales d'un nom affiché, pour l'avatar (au plus deux lettres). */
export function initialsOf(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0][0], parts[parts.length - 1][0]] : [parts[0]?.[0] ?? '?'];
  return letters.join('').toUpperCase();
}
