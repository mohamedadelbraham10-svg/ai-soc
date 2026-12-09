// Mission 24C — Lot 3 (M24A-02) : garde-fous statiques contre le retour de scripts de débogage
// visant la base de développement ou contournant l'authentification. Lecture de fichiers
// uniquement : aucune base de données, aucun script exécuté.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const backendRoot = fileURLToPath(new URL('..', import.meta.url));
// Dossiers exclus : dépendances, sorties de compilation, et tests (qui créent leurs propres
// sessions sur des applications de test, et citent ai_soc_dev pour vérifier qu'il est refusé).
const excludedDirectories = new Set(['node_modules', 'dist', 'coverage', 'test', '.git']);
const codeExtensions = /\.(?:[cm]?[jt]s)$/;

function codeFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      if (!excludedDirectories.has(entry)) files.push(...codeFiles(path));
    } else if (codeExtensions.test(entry)) {
      files.push(path);
    }
  }
  return files;
}

const files = codeFiles(backendRoot).map((path) => ({
  path: relative(backendRoot, path).split(sep).join('/'),
  content: readFileSync(path, 'utf8'),
}));

describe('M24A-02 — aucun script ne vise ai_soc_dev ni ne contourne l’authentification', () => {
  it('le parcours trouve bien le code applicatif (garde-fou du test lui-même)', () => {
    expect(files.some((file) => file.path === 'src/app.ts')).toBe(true);
    expect(files.some((file) => file.path === 'src/db/migrations/m21b-idempotency.ts')).toBe(true);
  });

  it('aucun fichier de code n’ouvre ai_soc_dev en dur (db("ai_soc_dev"))', () => {
    const offenders = files
      .filter((file) => /\.db\(\s*['"`]ai_soc_dev['"`]\s*\)/.test(file.content))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it('seule la route de connexion (et le changement de mot de passe) ouvre une session authentifiée', () => {
    const offenders = files
      .filter((file) => /req\.session\.userId\s*=(?!=)/.test(file.content))
      .map((file) => file.path);
    expect(offenders).toEqual(['src/modules/auth/auth.routes.ts']);
  });

  it('aucun script temporaire tmp-* à la racine du backend', () => {
    const temporary = readdirSync(backendRoot).filter((entry) => /^tmp[-_]/i.test(entry));
    expect(temporary).toEqual([]);
  });
});
