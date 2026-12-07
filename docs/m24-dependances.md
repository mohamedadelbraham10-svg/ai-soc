# Mission 24 — Vulnérabilités des dépendances npm

## Méthode

- `npm audit fix` dans `backend/` et `frontend/`, **sans `--force`**. Seules des mises à jour
  compatibles semver ont été appliquées : aucun changement de version majeure.
- Les fichiers `package.json` sont inchangés ; seuls les `package-lock.json` ont été modifiés.
- Après correction, `npm audit` indique 0 vulnérabilité dans les deux projets.

## Backend : 9 vulnérabilités corrigées (1 critique, 4 élevées, 4 modérées)

| Paquet | Avant → après | Gravité | Utilisé à l'exécution ? |
|---|---|---|---|
| `body-parser` (via Express) | 2.3.0 → 2.4.0 | élevée | **oui** : déni de service sur corps compressé |
| `zod` | 4.6.5 → 4.6.7 | élevée | **oui** : validation des entrées |
| `qs` (via Express) | 6.16.0 → 6.17.1 | modérée | **oui** |
| `ip-address` | 10.7.2 → 10.7.7 | modérée | oui (dépendance transitive) |
| `cross-spawn` | 7.0.6 → 7.1.2 | critique | non, outillage |
| `vite`, `source-map-js` | 8.3.1 → 8.4.1, 1.2.1 → 1.3.0 | élevée | non, outillage de test |
| `vitest`, `@vitest/mocker` | 4.1.11 → 4.1.12 | modérée | non, tests |

## Frontend : 7 vulnérabilités corrigées (5 élevées, 2 modérées)

| Paquet | Avant → après | Gravité | Embarqué dans l'application ? |
|---|---|---|---|
| `react-router`, `react-router-dom` | 7.18.4 → 7.18.7 | élevée | **oui** |
| `vite`, `source-map-js` | 8.3.1 → 8.4.1, 1.2.1 → 1.3.0 | élevée | non, outillage |
| `undici` (via jsdom) | 8.11.2 → 8.14.1 | élevée | non, tests |
| `vitest`, `@vitest/mocker` | 5.0.1 → 5.1.2 | modérée | non, tests |

## Nouveau paquet transitif

`napi-windows-process-start-time@0.1.0`, ajouté par `vite@8.4.1`. Points vérifiés :

- il est publié par un mainteneur de Vite ;
- il n'a aucun script d'installation ;
- il est récent (créé le 13 novembre 2026).

## Remarque

npm signale que le script `postinstall` d'`esbuild` n'est pas approuvé. `esbuild` n'a pas
changé de version (0.28.2) et fonctionne, ainsi que `tsx`. Aucune action n'est nécessaire.
