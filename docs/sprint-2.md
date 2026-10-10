# Sprint 2 — import contrôlé des événements réseau

## Objectif

Importer des fichiers CSV UTF-8 ou JSON Lines UTF-8, vérifier le contenu côté API, normaliser les enregistrements acceptés puis les stocker dans MongoDB. Le MVP refuse les ZIP et n’exécute pas le contenu importé.

L’import est réservé aux rôles `admin` et `analyst`. Tout utilisateur authentifié, y compris `viewer`, peut lire les profils et l’historique d’imports. Les routes mutatives gardent la protection d’origine et le marqueur CSRF du backend.

## Formats et profils

Les fichiers CSV utilisent la virgule, une ligne d’en-tête, des guillemets CSV et un encodage UTF-8, avec BOM facultatif. Les fichiers JSON Lines contiennent un objet JSON par ligne non vide. Les tableaux JSON, objets imbriqués, colonnes dupliquées et champs inconnus sont refusés.

L’extension et le type MIME sont des indications seulement : l’API applique le parseur du format déclaré puis valide les en-têtes et chaque valeur. Les champs CSV et les propriétés JSONL ont les mêmes noms.

### `network-flow-v1`

Champs obligatoires : `timestamp`, `source_ip`, `destination_ip`, `protocol`.

Champs facultatifs : `source_port`, `destination_port`, `bytes`, `packets`, `duration_ms`.

Exemple CSV :

```csv
timestamp,source_ip,destination_ip,protocol,source_port,destination_port,bytes,packets,duration_ms
2026-09-25T10:00:00Z,192.0.2.10,198.51.100.20,tcp,51514,443,1400,12,82.5
```

Exemple JSON Lines :

```jsonl
{"timestamp":"2026-09-25T10:00:00Z","source_ip":"192.0.2.10","destination_ip":"198.51.100.20","protocol":"tcp","source_port":51514,"destination_port":443,"bytes":1400,"packets":12,"duration_ms":82.5}
```

`protocol` accepte `tcp`, `udp`, `icmp`, `icmpv6` ou `other` (la casse est normalisée). Les ports sont des entiers de 0 à 65 535. Les compteurs sont des entiers non négatifs sûrs ; `duration_ms` est un nombre de 0 à 86 400 000.

### `security-event-v1`

Champs obligatoires : `timestamp`, `event_type`, `severity`.

Champs facultatifs : `source_ip`, `destination_ip`, `protocol`, `action`, `message`.

Exemple CSV :

```csv
timestamp,event_type,severity,source_ip,action,message
2026-09-25T10:00:00Z,authentication_failure,high,192.0.2.10,blocked,Échec de connexion
```

Exemple JSON Lines :

```jsonl
{"timestamp":"2026-09-25T10:00:00Z","event_type":"authentication_failure","severity":"high","source_ip":"192.0.2.10","action":"blocked","message":"Échec de connexion"}
```

`severity` accepte `info`, `low`, `medium`, `high` ou `critical`. Les dates doivent être ISO 8601 et inclure un fuseau horaire. Les adresses sont validées IPv4/IPv6.

## Limites d’import

- Taille maximale : 25 Mio par fichier.
- Maximum : 100 000 enregistrements de données ; l’en-tête CSV et les lignes JSONL vides ne sont pas comptés.
- Taille maximale d’une ligne JSONL : 64 Kio ; taille maximale d’un enregistrement CSV : 65 536 caractères.
- Maximum CSV : 20 colonnes.
- Au plus 100 erreurs détaillées sont gardées par import ; le compteur total reste disponible.
- Un seul fichier et aucune autre partie multipart sont acceptés.
- Un import simultané par utilisateur, avec une limite de cinq envois par adresse IP sur 15 minutes.

Ces limites sont centralisées dans `backend/src/modules/imports/import-limits.ts`.

## Modèle MongoDB

`imports` conserve le créateur (`createdBy`), le nom logique, le format, le profil, les dates, le statut, la taille, le nombre d’enregistrements lus, acceptés et rejetés, le compteur d’erreurs et un échantillon sans valeurs brutes. Les statuts sont `processing`, `completed`, `completed_with_errors` et `failed`.

`network_events` contient seulement le schéma normalisé : `importId`, `recordNumber`, `profile`, `kind`, `observedAt`, les objets `source`/`destination` et les sous-objets `flow` ou `event`, ainsi que `ingestedAt`. Chaque événement garde son identifiant d’import pour rendre le rollback ciblé.

Index créés au démarrage :

- `imports`: `{ createdBy: 1, createdAt: -1 }`
- `network_events`: `{ importId: 1, recordNumber: 1 }` unique et `{ observedAt: -1 }`

## Traitement et erreurs

Le fichier est lu comme flux multipart, puis parsé, validé et normalisé ligne par ligne. Les documents sont écrits en lots de 500, avec attente des écritures avant la poursuite du flux. Le serveur ne conserve ni fichier temporaire ni ligne brute.

Les erreurs de validation sur une ligne n’empêchent pas l’import des autres : les lignes conformes sont conservées et le statut devient `completed_with_errors`. Une erreur de syntaxe CSV, un mauvais encodage, un ZIP, une limite dépassée, un transfert interrompu ou une erreur technique est fatale : le statut devient `failed` et les événements écrits pour cet import sont supprimés. Si le nettoyage MongoDB échoue, `cleanupPending` reste privé dans le document et un démarrage ultérieur réessaie.

Au démarrage d’un processus API unique, les documents encore en état `processing` sont considérés comme interrompus, marqués `failed`, et leurs événements sont nettoyés. Le MVP suppose une seule instance backend ; il ne faut pas lancer plusieurs instances qui partagent la même base sans remplacer cette récupération par un mécanisme de bail distribué.

Les erreurs affichées au client ont un code stable (`INVALID_HEADER`, `INVALID_FIELD`, `INVALID_JSON_LINE`, `FILE_TOO_LARGE`, `TOO_MANY_ROWS`, `RECORD_TOO_LARGE`, `ZIP_NOT_SUPPORTED`, etc.) et n’incluent pas la ligne importée.

## API

- `GET /api/v1/imports/profiles` — profils et colonnes autorisées.
- `POST /api/v1/imports?logicalName=...&format=csv&profile=network-flow-v1` — upload multipart avec un unique champ fichier `file` ; rôle `admin` ou `analyst`, CSRF requis.
- `GET /api/v1/imports?limit=20&before=<ObjectId>` — historique paginé pour tout utilisateur connecté.
- `GET /api/v1/imports/:importId` — compteurs, statut et échantillon d’erreurs pour tout utilisateur connecté.

Un import traité, même partiel, renvoie `201` avec son statut et ses compteurs. Un échec fatal renvoie son statut HTTP d’erreur, le code/message et la métadonnée d’import si elle a pu être créée.

## Démarrage et tests

Installer les dépendances avec `npm install` dans `backend/` et `frontend/`, puis démarrer les deux commandes `npm run dev` comme décrit dans le README.

```powershell
cd backend
npm test
npm run build
npm run typecheck:test
```

```powershell
cd frontend
npm test
npm run build
```

Les tests backend couvrent les parseurs, profils, normalisation, erreurs partielles/fatales, permissions, CSRF, limites, index et récupération des imports interrompus. Les tests frontend couvrent les rôles, les erreurs affichées et l’envoi `FormData` sans `Content-Type` défini manuellement.

### Validation fonctionnelle et sécurité

Fixtures maintenues dans `backend/test/fixtures/imports/` :

- `network-flow-valid.csv` : deux flux valides IPv4/IPv6.
- `network-flow-row-errors.csv` : date invalide, IP invalide, protocole refusé et champ requis manquant, avec une ligne valide.
- `network-flow-unknown-column.csv` et `network-flow-duplicate-column.csv` : en-tête fatal inconnu et en-tête dupliqué.
- `security-event-valid.jsonl` : deux événements valides, sévérités différentes et dates avec fuseaux horaires.
- `security-event-row-errors.jsonl` : date et IP invalides, champ requis manquant, ligne JSON invalide et une ligne valide.
- `invalid-utf8.jsonl` : octet `0xFF` au milieu d’un objet JSON.
- Le test de taille écrit temporairement un fichier de 25 Mio + 1 octet sur disque puis le supprime. Le test de 100 001 lignes fournit les données au parseur en flux, sans construire un tableau de lignes.

Résultats fonctionnels : les imports tout valides renvoient `completed`; les fichiers avec certaines lignes invalides renvoient `completed_with_errors` avec compteurs et numéros/colonnes d’erreur; les en-têtes invalides, l’UTF-8 invalide, la limite de taille et la syntaxe CSV fatale renvoient `failed`. Le test CSV fatal écrit d’abord un lot de 500 documents dans MongoDB puis confirme que le rollback réel les supprime tous.

Résultats d’accès : les tests couvrent l’import admin et analyst, la lecture de l’historique et du détail par les trois rôles, `401` pour les lectures et l’upload anonymes quand la requête présente une origine/CSRF valide, `403` pour viewer à l’upload et `403 CSRF_REJECTED` pour un marqueur absent ou une origine incorrecte.

Résultats MongoDB : le test d’intégration utilise `AI_SOC_MONGODB_TEST_URI`, crée une base jetable nommée `ai_soc_import_validation_*` et la supprime à la fin. Il vérifie les métadonnées, les index, les documents normalisés sans champs source bruts, la suppression des événements après une erreur fatale, le nettoyage `cleanupPending` au démarrage et la récupération d’un import resté `processing`. Un test repository simule aussi un premier échec de suppression puis confirme que la récupération réessaie et termine le nettoyage. Le test de logs simule une erreur de stockage contenant une valeur sensible et vérifie que ni la réponse ni les logs ne la révèlent.

Pour lancer le test MongoDB réel sur une instance locale de test :

```powershell
$env:AI_SOC_MONGODB_TEST_URI = 'mongodb://127.0.0.1:27017'
npm test -- imports.mongodb.integration.test.ts
```

Ne configure pas cette variable avec une base contenant des données à conserver : la suite détruit uniquement sa base jetable dédiée après le test.

Validation exécutée le 25 septembre 2026 : `backend/npm test` avec `AI_SOC_MONGODB_TEST_URI=mongodb://127.0.0.1:27017` — 41 tests réussis sur les 5 fichiers. Sans cette variable, la suite normale donne 39 tests réussis et saute explicitement les 2 tests MongoDB. `backend/npm run build`, `backend/npm run typecheck:test`, `frontend/npm test` — 8 tests réussis, et `frontend/npm run build` ont aussi réussi. Aucun échec ne reste dans la dernière exécution.

Pendant la validation réelle, une erreur de syntaxe CSV a révélé un rejet asynchrone du pipeline qui n’était pas observé immédiatement. Le parseur marque maintenant cette promesse comme observée dès sa création, tout en laissant l’itérateur remonter l’erreur métier; le test MongoDB fatal repasse sans rejet non géré. Deux assertions de test ont également été ajustées pour comparer le type `Date` interne et distinguer le refus CSRF de la réponse d’authentification anonyme.

### Compatibilité des datasets et suite

Les profils v1 restent inchangés. Le profil `network-flow-v1` exige `timestamp`, `source_ip`, `destination_ip` et `protocol` et autorise un ensemble court de mesures de flux. La description officielle d’UNSW-NB15 présente un catalogue distinct de 49 features, les CSV d’origine et des partitions train/test de 175 341 et 82 332 lignes ([UNSW Research — UNSW-NB15](https://research.unsw.edu.au/projects/unsw-nb15-dataset)). Par comparaison avec les colonnes obligatoires et strictes des profils, ce dataset n’est pas directement importable tel quel. La limite actuelle de 100 000 enregistrements exclut aussi la partition train publiée. Cette comparaison est structurelle : aucun fichier UNSW-NB15 réel n’est présent dans le dépôt pour un test colonne par colonne.

Pour un futur entraînement, ajouter un adaptateur distinct, par exemple `unsw-nb15-v1`, qui vérifie l’en-tête de la version source, garde les features/labels du dataset et documente leur typage. Ne pas faire passer ces colonnes dans `network-flow-v1` ni étendre silencieusement ce profil générique : cela entraînerait une perte de sens ou une incompatibilité des données existantes.

Éléments reportés au Sprint 3 : l’adaptateur dataset et les tests sur les fichiers réels UNSW-NB15; ingestion au-delà de 100 000 lignes / 25 Mio; bail de récupération pour plusieurs instances backend; exécution de FastAPI, entraînement ML et classification. Aucun modèle ni endpoint ML n’est ajouté dans Sprint 2.

## Hors périmètre

FastAPI, classification ML, PCAP, ZIP/compression, profils personnalisés, connecteurs temps réel, workers, prévisualisation intégrale, reprise ou déduplication d’imports et recherche générale d’événements sont reportés.
