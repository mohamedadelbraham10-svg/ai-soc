# Migration M21B — idempotence atomique des alertes et des prédictions

## Pourquoi

| Garantie | Avant M21B | Après M21B (code + migration) |
|---|---|---|
| Une seule alerte par événement | Vérification applicative (lecture puis upsert par `predictionId`) : deux alertes possibles en concurrence | Upsert par `eventId` + index unique partiel `alerts_eventId_unique` : garanti par MongoDB |
| Pas de recréation d’une prédiction supprimée | `softDelete` retirait `idempotencyEventId` ; seul un contrôle applicatif non atomique protégeait l’événement | `softDelete` conserve `idempotencyEventId` ; l’index unique partiel existant `predictions.idempotencyEventId` bloque toute insertion |

`createIdempotently` renvoie `created`, `existing` ou `deleted`. Le résultat `deleted` produit HTTP 409 `PREDICTION_DELETED`, sans nouvel appel ML ni alerte, et libère la réservation avec `fail()`.

## Dépendance de déploiement (important)

L’index `alerts_eventId_unique` n’est **jamais** créé au démarrage du backend (`ensureIndexes` est inchangé). Il est créé uniquement par le script explicite de migration.

Tant que la migration n’a pas été appliquée sur une base :

- le code fonctionne, mais **deux créations d’alerte strictement simultanées pour un même événement peuvent encore produire deux alertes** ;
- les prédictions supprimées **avant** la Mission 21B (sans `idempotencyEventId`) ne sont protégées que par le contrôle applicatif `hasDeletedForEvent`, non atomique ;
- les prédictions supprimées **après** le déploiement du code sont protégées atomiquement, même sans migration.

## Script

Fichier : `backend/src/scripts/migrate-m21b-idempotency.ts` (logique : `backend/src/db/migrations/m21b-idempotency.ts`).

```text
cd backend
npx tsx src/scripts/migrate-m21b-idempotency.ts --uri mongodb://127.0.0.1:27017 --db <BASE_CIBLE>
```

- **Simulation par défaut** : lecture seule, aucune écriture.
- **Exécution** : ajouter `--execute --backup-file <NOUVEAU_FICHIER.json>`.

Protections intégrées :

- URI `mongodb://` locale, mono-hôte, **sans** nom de base (la base est fournie séparément par `--db`) ;
- refus de toute base dont le nom contient `ai_soc_dev`, sauf avec l’option `--allow-dev` (voir plus bas) ;
- `--confirm-db <nom>` : si elle est fournie, doit être strictement identique à `--db` ;
- refus d’une base inexistante (la migration ne crée jamais de base) ;
- en exécution : fichier de sauvegarde obligatoire, jamais écrasé, écrit **avant** toute écriture ;
- aucune écriture si un bloqueur est détecté ;
- journal sans identifiants (comptages uniquement).

Codes de sortie : `0` succès, `1` erreur ou refus, `2` bloqueur, `3` vérification post-migration en échec.

### Analyse effectuée (lecture seule)

Alertes : total, `eventId` manquant ou non ObjectId, groupes `eventId` en doublon, groupes `predictionId` en doublon.
Prédictions : total, actives, supprimées, supprimées sans `idempotencyEventId`, `idempotencyEventId` ≠ `eventId`, événements avec plusieurs prédictions actives, candidates à la migration.
Index : état de `alerts_eventId_unique` et de `predictions.idempotencyEventId` (`present`, `absent`, `conflicting`).

Bloqueurs : doublon `eventId` dans `alerts` ; index existant non conforme sur `alerts.eventId` ; index `predictions.idempotencyEventId` absent ou non conforme ; `idempotencyEventId` incohérent.

### Opérations en mode exécution

1. Sauvegarde (format `ai-soc-m21b-backup-v1`, EJSON) : identifiants des prédictions à modifier et nom de l’index à créer. Ce fichier sert au retour arrière ; ce n’est **pas** une sauvegarde des données (voir `mongodump` ci-dessous).
2. `idempotencyEventId = eventId` sur chaque prédiction supprimée qui en est dépourvue et dont `eventId` est un ObjectId valide (au plus une par événement, uniquement si l’événement n’est pas déjà réservé).
3. Création de `alerts_eventId_unique` : `{ eventId: 1 }`, `unique: true`, `partialFilterExpression: { eventId: { $type: "objectId" } }`.
4. Vérification : index présent, plus aucune candidate, aucun doublon, nombre de documents inchangé.

La migration est idempotente : une seconde exécution ne modifie rien.

## Option `--allow-dev` (Mission 21C — préparée, non utilisée)

La base de développement est refusée par défaut par les deux scripts. Elle n’est acceptée que si **toutes** les conditions suivantes sont réunies :

- `--allow-dev` est présent ;
- `--db` vaut exactement le nom de la base de développement (aucune variante de casse, aucun préfixe ou suffixe) ;
- `--confirm-db` répète exactement ce même nom ;
- l’URI reste locale, mono-hôte et sans nom de base.

`--allow-dev` avec toute autre base est refusé. Cette option ne doit être utilisée qu’après autorisation écrite de la Mission 21D et après une répétition réussie sur une copie restaurée. Les tests ne l’exercent que sur la fonction de validation pure, sans aucune connexion.

## Retour arrière

Fichier : `backend/src/scripts/rollback-m21b-idempotency.ts` (logique : `backend/src/db/migrations/m21b-rollback.ts`).

```text
cd backend
npx tsx src/scripts/rollback-m21b-idempotency.ts --uri mongodb://127.0.0.1:27017 --db <BASE_CIBLE> --backup-file <SAUVEGARDE_M21B.json>
```

- **Simulation par défaut** (le fichier de sauvegarde est obligatoire même en simulation) ; écritures uniquement avec `--execute`.
- Mêmes protections de cible que la migration (URI locale, base existante, `--allow-dev` + `--confirm-db` pour la base de développement).
- Le fichier est lu et validé **avant toute connexion** : fichier ordinaire, 5 Mio au plus, EJSON valide, champs exacts (`format`, `databaseName`, `createdAt`, `predictionIdsToBackfill`, `alertsIndexToCreate`), format `ai-soc-m21b-backup-v1`, nom de base identique à `--db`, date ISO, identifiants ObjectId uniques, nom d’index attendu ou `null`.
- Opérations :
  1. `$unset idempotencyEventId` sur les prédictions listées, **uniquement** si elles sont toujours supprimées et que la clé vaut encore `eventId` ;
  2. suppression de `alerts_eventId_unique` **uniquement** si la migration l’a créé (`alertsIndexToCreate` renseigné) et s’il est toujours exactement conforme (revérifié juste avant la suppression).
- Bloqueurs (aucune écriture) : index inattendu sur `alerts.eventId`, prédiction listée qui n’est plus supprimée, clé différente de `eventId`.
- Un index qui existait avant la migration (`alertsIndexToCreate = null`) n’est jamais supprimé.
- Idempotent : une seconde exécution ne modifie rien.
- Journal horodaté, comptages uniquement. Codes de sortie identiques à la migration (`0`, `1`, `2`, `3`).

Limites : le retour arrière ne restaure pas l’ancien code (les nouvelles suppressions conservent leur clé) ; sans l’index, l’unicité des alertes redevient seulement applicative ; les alertes créées entre-temps sont conservées. Pour revenir à l’état exact des données, seule la restauration `mongodump`/`mongorestore` fait foi.

## Outils de sauvegarde (MongoDB Database Tools)

État vérifié le 2026-12-07 : `mongodump` et `mongorestore` ne sont **pas** installés (seuls `mongod.exe` et `mongos.exe` sont présents dans `C:\Program Files\MongoDB\Server\8.3\bin`). Depuis MongoDB 4.4, ces outils sont distribués séparément du serveur.

Installation sous Windows (au choix, à faire par l’utilisateur) :

1. Télécharger « MongoDB Database Tools » (MSI ou ZIP, Windows x86_64) sur https://www.mongodb.com/try/download/database-tools, puis installer ; ou utiliser `winget` après avoir vérifié l’identifiant du paquet avec `winget search "MongoDB Database Tools"`.
2. Ajouter le dossier `bin` des outils (par défaut `C:\Program Files\MongoDB\Tools\100\bin`) au `PATH`.
3. Ouvrir un nouveau terminal et vérifier : `mongodump --version` et `mongorestore --version`.

Aucune sauvegarde ne doit être lancée sans autorisation explicite.

## Procédure de répétition sur une copie restaurée (Mission 21D, à autoriser)

Objectif : rejouer migration et retour arrière sur une copie fidèle, sans jamais écrire sur la base source. `<BASE_SOURCE>` est la base à migrer ; `<COPIE>` est un nom **nouveau**, qui ne contient pas le nom de la base de développement (sinon les scripts la refusent, ce qui est voulu), par exemple `ai_soc_rehearsal_m21d`.

1. Arrêter le backend.
2. Sauvegarde (lecture seule sur la source) :
   `mongodump --uri mongodb://127.0.0.1:27017 --db <BASE_SOURCE> --out <DOSSIER_SAUVEGARDE>`
3. Restauration dans la copie (la copie ne doit pas exister ; ne jamais utiliser `--drop`) :
   `mongorestore --uri mongodb://127.0.0.1:27017 --nsInclude "<BASE_SOURCE>.*" --nsFrom "<BASE_SOURCE>.*" --nsTo "<COPIE>.*" <DOSSIER_SAUVEGARDE>`
4. Vérifier que la copie est fidèle : mêmes collections, mêmes nombres de documents, mêmes index que la source (lecture seule).
5. Migration en simulation sur `<COPIE>` : 0 bloqueur, nombre de prédictions à migrer conforme à l’audit, index `alerts_eventId_unique` absent, code de sortie 0.
6. Migration en exécution sur `<COPIE>` avec `--execute --backup-file <NOUVEAU_FICHIER.json>` : « Vérification : OK », code 0.
7. Migration répétée : 0 modification.
8. Retour arrière en simulation, puis en exécution avec le fichier de l’étape 6 : « Vérification : OK », code 0 ; contrôler que la copie est revenue à l’état de l’étape 4.
9. Retour arrière répété : 0 modification.
10. Rejouer les étapes 6 à 7 si l’on souhaite valider la migration finale sur la copie.
11. Conserver `<DOSSIER_SAUVEGARDE>` ; la suppression de `<COPIE>` exige une autorisation séparée.

Seulement ensuite, et avec une autorisation écrite distincte, la migration réelle peut être lancée sur la base source avec `--allow-dev --confirm-db <NOM_EXACT_DE_LA_BASE>`.

## Sémantique de concurrence

- Une matérialisation qui gagne **avant** la suppression crée la prédiction ; celle-ci peut ensuite être supprimée.
- Une matérialisation exécutée **après** la suppression ne recrée jamais de document : l’upsert sur `idempotencyEventId` trouve le document supprimé et `createIdempotently` renvoie `deleted`.
- Le point de linéarisation est l’écriture MongoDB de `softDelete` ; une matérialisation concurrente peut renvoyer `existing` juste avant cette écriture.
- La création d’alerte a lieu après `complete()`, hors bail : une alerte peut encore être créée pour une prédiction supprimée entre sa matérialisation et la création d’alerte. Les alertes sont volontairement conservées après la suppression d’une prédiction.
