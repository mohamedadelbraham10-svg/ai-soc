// Formatage des nombres affichés (français). Usage réservé aux quantités : effectifs, volumes,
// tailles. Ne pas l'appliquer aux identifiants, ports, numéros de ligne, scores du modèle, seuils
// ou versions, qui doivent rester lisibles tels que le serveur ou le fichier source les donnent.
// Ces fonctions ne servent qu'à l'affichage : les valeurs transmises à l'API ne sont jamais formatées.

const integerFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const oneDecimalFormat = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Entier avec séparateur de milliers : 18452 → « 18 452 ». */
export function formatInteger(value: number): string {
  return integerFormat.format(value);
}

/** Taille de fichier en Kio (arrondie au supérieur) ou en Mio (une décimale) : « 512 Kio », « 1,5 Mio ». */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${formatInteger(Math.ceil(bytes / 1024))} Kio`;
  return `${oneDecimalFormat.format(bytes / (1024 * 1024))} Mio`;
}

const scoreFormat = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 });

/** Score ou seuil arrondi à 4 décimales, pour une jauge. La valeur exacte est affichée à côté. */
export function formatScore(value: number): string {
  return scoreFormat.format(value);
}

const durationFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

/** Durée en millisecondes : « 82,5 ms », « 12 s », « 1 min 26 s ». */
export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${durationFormat.format(milliseconds)} ms`;
  if (milliseconds < 60_000) return `${durationFormat.format(milliseconds / 1000)} s`;
  const seconds = Math.round(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 === 0 ? `${formatInteger(minutes)} min` : `${formatInteger(minutes)} min ${seconds % 60} s`;
}

const percentFormat = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });

/**
 * Part d'un total en pourcentage entier (« 4 % », espace fine insécable de la typographie française).
 * Une part non nulle qui s'arrondirait à 0 s'affiche « < 1 % » pour ne pas la faire disparaître ;
 * de même, une part incomplète ne s'affiche jamais « 100 % ». Total nul : null (rien à afficher).
 */
export function formatPercent(part: number, total: number): string | null {
  if (!(total > 0)) return null;
  const ratio = part / total;
  if (ratio > 0 && ratio < 0.005) return `< ${percentFormat.format(0.01)}`;
  if (ratio < 1 && ratio >= 0.995) return `> ${percentFormat.format(0.99)}`;
  return percentFormat.format(ratio);
}

// Dates : deux présentations seulement dans toute l'application.
const compactDateTime = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
const preciseDateTime = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'medium' });

/** Listes et tableaux : « 11/12/2026 16:12 ». */
export function formatDateTime(value: string | Date): string {
  return compactDateTime.format(new Date(value));
}

/** Fiches de détail (horodatage précis, secondes comprises) : « 11 déc. 2026, 16:12:05 ». */
export function formatDateTimePrecise(value: string | Date): string {
  return preciseDateTime.format(new Date(value));
}
