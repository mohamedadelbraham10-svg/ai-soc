/** Erreurs dont le message est rédigé par le projet. */
const projectErrorNames = new Set(['Error', 'MongoUriConfigurationError']);

/**
 * Message affiché quand le serveur ou une commande s'arrête sur une erreur (Mission MONGODB-05).
 *
 * Les erreurs de bibliothèques ne sont jamais recopiées : leur texte peut contenir l'URI MongoDB,
 * des identifiants ou une valeur de document (clé en double). Seuls les messages rédigés par le
 * projet (`new Error('…')`) sont affichés, après masquage de toute adresse ou identifiant.
 */
export function describeFatalError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const code = 'code' in error ? error.code : undefined;
  if (error.name.startsWith('Mongo') && !projectErrorNames.has(error.name)) return describeMongoError(error.name, code);
  if (typeof code === 'string') return `${fallback} (${/^[A-Z0-9_]{1,40}$/.test(code) ? code : 'erreur système'})`;
  if (!projectErrorNames.has(error.name)) return fallback;
  return maskSecrets(error.message) || fallback;
}

function describeMongoError(name: string, code: unknown): string {
  if (name === 'MongoServerSelectionError' || name.startsWith('MongoNetwork')) {
    return 'MongoDB est injoignable. Vérifie que le serveur local est démarré et que l’adresse est correcte.';
  }
  if (code === 18 || code === 13) return 'MongoDB a refusé l’accès. Vérifie l’identifiant, le mot de passe et les droits.';
  if (name === 'MongoParseError' || name === 'MongoInvalidArgumentError' || name === 'MongoMissingCredentialsError') {
    return 'Adresse ou options MongoDB invalides.';
  }
  return `Une opération MongoDB a échoué (${typeof code === 'number' ? `code ${code}` : name}).`;
}

/** Masque les adresses complètes et les couples identifiant:secret@hôte. */
export function maskSecrets(text: string): string {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[adresse masquée]')
    .replace(/[^\s:]+:\S+@\S+/g, '[identifiants masqués]');
}
