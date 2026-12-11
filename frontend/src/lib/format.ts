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
