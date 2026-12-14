/**
 * Adresse du serveur MongoDB (Mission MONGODB-05), lue dans la variable MONGODB_URI.
 *
 * Politique du projet : MongoDB local uniquement. Un seul hôte de bouclage (127.0.0.1, localhost
 * ou [::1]), sans nom de base (MONGODB_DB le fournit) ni résolution SRV. Seules quelques options
 * sans effet sur la destination sont admises : proxyHost, par exemple, ferait sortir la connexion
 * du poste malgré un hôte local. Les messages ne recopient jamais la valeur reçue.
 */
export const DEFAULT_MONGODB_URI = 'mongodb://127.0.0.1:27017';

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const allowedOptions = new Set(['authsource', 'directconnection', 'serverselectiontimeoutms']);

export class MongoUriConfigurationError extends Error {
  constructor(reason: string) {
    super(`MONGODB_URI invalide : ${reason}`);
    this.name = 'MongoUriConfigurationError';
  }
}

/** Valide la valeur et la renvoie sans la modifier (espaces extérieurs retirés). */
export function parseMongoUri(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_MONGODB_URI;
  const value = raw.trim();
  if (value === '') throw new MongoUriConfigurationError('valeur vide.');
  if (value.length > 500) throw new MongoUriConfigurationError('valeur trop longue.');
  // new URL() retire en silence les tabulations et retours à la ligne : on les refuse avant.
  if (/[\s\p{Cc}]/u.test(value)) throw new MongoUriConfigurationError('espaces et caractères de contrôle interdits.');
  if (!value.startsWith('mongodb://')) {
    throw new MongoUriConfigurationError('seul le schéma mongodb:// local est accepté (pas de mongodb+srv).');
  }
  const authority = value.slice('mongodb://'.length).split(/[/?#]/, 1)[0]!;
  if (authority.slice(authority.lastIndexOf('@') + 1).includes(',')) {
    throw new MongoUriConfigurationError('un seul hôte est accepté.');
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MongoUriConfigurationError('adresse illisible.');
  }
  if (!loopbackHosts.has(url.hostname.toLowerCase())) {
    throw new MongoUriConfigurationError('MongoDB doit rester sur l’interface locale (127.0.0.1, localhost ou [::1]).');
  }
  if ((url.pathname !== '' && url.pathname !== '/') || value.includes('#')) {
    throw new MongoUriConfigurationError('ne pas indiquer de nom de base dans l’adresse : utiliser MONGODB_DB.');
  }
  for (const option of url.searchParams.keys()) {
    if (!allowedOptions.has(option.toLowerCase())) {
      throw new MongoUriConfigurationError('option non autorisée (admises : authSource, directConnection, serverSelectionTimeoutMS).');
    }
  }
  return value;
}
