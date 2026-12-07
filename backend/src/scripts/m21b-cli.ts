/**
 * Utilitaires partagés par les scripts explicites M21B (migration et retour arrière).
 * Aucun accès MongoDB ici : seulement la lecture des arguments et la journalisation.
 */

export type M21bCliArguments = {
  uri: string;
  db: string;
  execute: boolean;
  backupFile?: string;
  allowDev: boolean;
  confirmDatabase?: string;
};

const valueOptions = new Set(['--uri', '--db', '--backup-file', '--confirm-db']);
const flagOptions = new Set(['--execute', '--allow-dev']);

/** Analyse stricte : option inconnue, valeur manquante ou option répétée => refus. */
export function parseM21bArguments(argv: string[], options: { backupFileAlwaysRequired: boolean }): M21bCliArguments {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (flagOptions.has(argument)) {
      if (flags.has(argument)) throw new Error(`Option répétée : ${argument}`);
      flags.add(argument);
      continue;
    }
    if (valueOptions.has(argument)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`Valeur manquante pour ${argument}.`);
      if (values.has(argument)) throw new Error(`Option répétée : ${argument}`);
      values.set(argument, value);
      index += 1;
      continue;
    }
    throw new Error(`Argument inconnu : ${argument}`);
  }
  const uri = values.get('--uri');
  const db = values.get('--db');
  if (!uri || !db) throw new Error('Les arguments --uri et --db sont obligatoires.');
  const execute = flags.has('--execute');
  const backupFile = values.get('--backup-file');
  if (options.backupFileAlwaysRequired && !backupFile) throw new Error('--backup-file est obligatoire.');
  if (execute && !backupFile) throw new Error('--execute exige --backup-file (sauvegarde préalable obligatoire).');
  const confirmDatabase = values.get('--confirm-db');
  return {
    uri,
    db,
    execute,
    allowDev: flags.has('--allow-dev'),
    ...(backupFile ? { backupFile } : {}),
    ...(confirmDatabase ? { confirmDatabase } : {}),
  };
}

/** Journal horodaté sur la sortie standard (comptages uniquement, jamais d'identifiant). */
export function logLine(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`);
}
