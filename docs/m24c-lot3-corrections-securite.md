# Mission 24C — Lot 3 : liste des alertes et scripts de débogage

**Verdict : COMPLETED_WITH_RESERVATIONS**

Le Lot 3 corrige les deux derniers constats de l'audit de la Mission 24 :

| Constat | Sujet |
|---|---|
| **M24A-07** | Liste des alertes coûteuse |
| **M24A-02** | Scripts de débogage visant `ai_soc_dev` |

Avec les Lots 1 et 2, les **8 constats** de l'audit de la Mission 24 (M24A-01 à M24A-08) sont
corrigés.

Toutes les suites passent :

| Suite | Résultat |
|---|---|
| Backend complet (MongoDB, E2E, FastAPI réel) | 404/404, sur deux exécutions complètes consécutives |
| Interopérabilité HMAC avec secret | 3/3 |
| Frontend | 54/54 |
| Python | 52 réussis |

Une première exécution complète a connu un échec intermittent dans un test M22 que le Lot 3 ne
touche pas (§4.3).

Travail du 9 décembre 2026, sur HEAD `9fff731`. Aucun commit, aucune migration, aucune
modification de base existante, aucun index créé sur une base existante. Le modèle, le seuil, le
contrat `ai-soc-flow-v1`, les données CIC, la Phase 2 et les environnements Python ne sont pas
touchés.

---

## 1. Périmètre

Les consignes de la Mission 24C ne définissent pas le contenu du Lot 3. Je l'ai déduit par
élimination :

- le Lot 1 a traité M24A-01, M24A-03 et M24A-06 ;
- le Lot 2 a traité M24A-04, M24A-05 et M24A-08 ;
- restent **M24A-07** et **M24A-02**. Ce sont les deux derniers points des recommandations
  priorisées de la Phase A (§8, ordres 7 et 8) et de la Phase B (§6).

Restent **hors périmètre**, faute de décision ou d'autorisation de ta part :

- V-02 : en-têtes du frontend en production ;
- V-04 : lecture de toutes les ressources par tout compte authentifié ;
- la mise à jour d'`opentelemetry-api` dans le `.venv` d'expérimentation ;
- les commits.

Les contraintes du Lot 2 s'appliquent : aucune base existante modifiée, aucune migration, aucun
commit, tests pour chaque correction.

## 2. Audit préalable

### M24A-07 — Liste des alertes : **confirmé, impact réel faible**

**Code** (`alerts.schemas.ts`, `alerts.repository.ts`, `alerts.routes.ts`) :

- `page` jusqu'à 100 000 avec `limit` jusqu'à 100, donc un `skip` jusqu'à près de 10 millions ;
- la recherche est une expression régulière non ancrée, insensible à la casse, sur `title` et
  `description`. Elle est correctement échappée : pas de ReDoS (vérifié en 24B) ;
- un `countDocuments` est exécuté à chaque appel ;
- aucune durée maximale côté MongoDB, aucune limite de débit : tout compte authentifié, même en
  simple lecture, peut appeler la route en boucle.

**Mesure.** La Phase B était restée INCONCLUSIVE faute de volume. J'ai donc mesuré sur une base
temporaire isolée : harnais audité, nom `ai_soc_m21b_m24c3m_t_<uuid>`, 50 000 alertes
synthétiques, base supprimée à la fin. Script : le fichier `m24c3_measure.mts`, dans le dossier
temporaire de la session, hors dépôt.

| Requête (avant correction) | Durée | Remarque |
|---|---|---|
| Page 1 | 11 à 13 ms | |
| Page 2 500 (`skip` de 49 980) | 23 à 29 ms | |
| `page=100000&limit=100` | 30 à 35 ms | accepté |
| Recherche sans résultat | 119 à 122 ms | `docsExamined = 50 000`, `keysExamined = 50 000` |
| Recherche, page profonde | 77 à 84 ms | |

**Conclusion.** Chaque recherche **lit toute la collection** : son coût croît linéairement avec
le nombre d'alertes. Sur ce volume, il reste faible (environ 120 ms). Le risque est la
répétition illimitée par n'importe quel compte, à mesure que la collection grossit. L'impact réel
est faible pour un prototype, mais rien ne bornait cette charge.

**Corrections écartées :**

- **Index texte** : il aurait fallu créer un index sur la base existante (interdit), et la
  sémantique de la recherche (sous-chaîne) aurait changé.
- **Pagination par curseur** : elle aurait changé le contrat de l'API (`page`, `total`,
  `totalPages`) et l'interface. Ce serait une modification fonctionnelle sans nécessité.

### M24A-02 — Scripts de débogage : **confirmé**

`backend/tmp-http-events.mts` et `backend/tmp-inspect-events.mts`, suivis par Git depuis le
commit `1192c96` :

- ils ouvrent `client.db('ai_soc_dev')` en dur, contre la règle du projet de ne jamais avoir de
  commande prête à l'emploi sur `ai_soc_dev` ;
- `tmp-http-events.mts` installe une session qui **prend l'identité du premier utilisateur**
  de la base, sans mot de passe (`req.session.userId = user._id…`), et reproduit en dehors des
  tests un motif de contournement de l'authentification ;
- ils ne sont ni compilés, ni testés, ni référencés (`package.json`, code et documentation
  vérifiés), et sont identiques à HEAD.

**Recherche élargie** de `ai_soc_dev` dans le code suivi :

- la migration M21B : garde-fou `--allow-dev` avec confirmation exacte, sans risque ;
- les gardes des tests, qui refusent explicitement cette base ;
- la **valeur par défaut** `MONGODB_DB=ai_soc_dev` dans `src/config/env.ts`. C'est une
  observation hors périmètre : je ne l'ai pas modifiée (voir §7).

## 3. Corrections réalisées

### M24A-07 — Liste des alertes bornée, sans changer le contrat

| Mesure | Détail |
|---|---|
| **Profondeur de pagination** | `page × limit ≤ 10 000` (`ALERTS_MAX_PAGINATION_DEPTH`), soit 500 pages de 20 ou 100 pages de 100. Au-delà : `400 INVALID_QUERY`, **sans interroger MongoDB**. |
| **Durée maximale côté serveur** | `maxTimeMS(2 000)` sur la lecture et sur le comptage (`ALERTS_LIST_MAX_TIME_MS`, valeur injectable). Au-delà, MongoDB **abandonne** la requête (`MaxTimeMSExpired`, code 50). L'API répond alors `503 ALERTS_QUERY_TIMEOUT` (« affine les filtres ») et non 500. Toute autre erreur reste une erreur interne générique. |
| **Limite de débit par compte** | 120 consultations de la liste par minute et par compte (`ALERTS_LIST_REQUESTS_PER_MINUTE`), placée **après** l'authentification. Au-delà : `429 ALERTS_RATE_LIMITED` pour ce compte seulement, journalisé (`alerts.rate_limited`, journal du Lot 2). |
| **Interface** | Le bouton « Suivant » s'arrête à la page 500. Un message invite alors à affiner les filtres. La règle vit dans `alertsApi.ts` (`hasNextAlertsPage`). |

**Inchangés** : la forme des réponses (`items`, `page`, `limit`, `total`, `totalPages`), la
recherche par sous-chaîne, les filtres et les index.

### M24A-02 — Scripts retirés et garde-fou

- Les deux scripts sont **retirés de l'arbre de travail** (statut Git ` D`, index non touché).
  Ils étaient identiques à HEAD : leur contenu reste intégralement récupérable avec
  `git restore backend/tmp-http-events.mts backend/tmp-inspect-events.mts`, et la suppression ne
  prendra effet dans l'historique qu'avec un commit que tu autoriserais.
- **Garde-fou** : un nouveau test statique (`m24c.lot3-guards.test.ts`) lit le code du backend,
  hors tests et dépendances. Il échoue si :
  - un fichier ouvre `db('ai_soc_dev')` en dur ;
  - un fichier autre que `src/modules/auth/auth.routes.ts` écrit `req.session.userId =` ;
  - un fichier `tmp-*` réapparaît à la racine du backend.
- Le test vérifie aussi qu'il parcourt bien le code applicatif, pour ne pas réussir à vide.
  Avant le retrait des scripts, ses 3 contrôles échouaient sur exactement ces 2 fichiers.

### Correction annexe du journal du Lot 2, déclarée

Le champ `path` du journal de sécurité était calculé par `req.baseUrl + req.path`. Pour une
route montée sur `/`, il donnait `/api/v1/alerts/` alors que le client avait demandé
`/api/v1/alerts`. Il vient désormais de `req.originalUrl`, **sans la chaîne de requête**, ce
qui est le chemin réellement demandé.

Un test vérifie aussi que le terme recherché (`?search=…`) n'est jamais journalisé. Les tests du
Lot 2 restent valides sans changement.

## 4. Tests

### 4.1 Nouveaux tests

| Fichier | Tests | Contenu |
|---|---|---|
| `backend/test/m24c.lot3-alerts.test.ts` | 7 | Profondeur (limites acceptées et refusées, dépôt non appelé au-delà) ; pagination par défaut et filtres inchangés ; code 50 donnant 503 sans détail interne ; autre erreur donnant 500 générique ; `maxTimeMS` transmis à la lecture et au comptage ; 120 appels puis 429 pour ce compte seulement, un autre compte non bloqué, blocage journalisé sans le terme recherché ; 401 avant le limiteur |
| `backend/test/m24c.lot3-alerts.mongodb.integration.test.ts` | 3 | Sur 30 000 alertes synthétiques en base isolée : recherche complète réussie avec la durée par défaut ; **MongoDB abandonne réellement** la requête avec une durée de 1 ms (code 50) ; par l'API : 503 `ALERTS_QUERY_TIMEOUT` et pagination trop profonde refusée (400). Trois exécutions, 3/3 à chaque fois. |
| `backend/test/m24c.lot3-guards.test.ts` | 4 | Garde-fous M24A-02 ci-dessus |
| `frontend/src/features/alerts/m24c-lot3.test.ts` | 2 | Taille de page et limite cohérentes avec l'API ; « Suivant » désactivé à la page 500 |

### 4.2 Exécutions

| Exécution | Résultat |
|---|---|
| `tsc --noEmit` backend (sources, tests) ; `npm run lint` backend | 0 erreur |
| Backend, exécution par défaut (sans base) | 23 fichiers réussis, 16 ignorés ; **306 réussis**, 101 ignorés |
| Backend complet : MongoDB, E2E, FastAPI réel sans secret | 1ʳᵉ exécution : 403/404 (voir §4.3) ; **2ᵉ et 3ᵉ exécutions : 404/404** (38 fichiers ; 1 ignoré, l'interopérabilité, qui demande un secret) |
| Interopérabilité Lot 1, avec secret aléatoire temporaire | **3/3** |
| Frontend `vitest` | **54/54** (52 et 2 nouveaux) ; `tsc --noEmit` et `oxlint` : 0 erreur ; aucune compilation (`dist/` non écrit) |
| Python : `test_api`, `test_api_security`, `test_baseline`, `test_preprocessing` | **52 réussis** |
| Mesure après correction (§2, même base isolée temporaire) | durées identiques pour les requêtes autorisées (10 à 123 ms) ; les pages trop profondes sont désormais refusées par l'API avant toute requête |

Les tests des Lots 1 et 2 sont tous inclus et réussis.

### 4.3 Points déclarés

1. **Échec intermittent préexistant (M22, scénario S3).** Lors de la première exécution
   complète, le test « rétrogradations croisées concurrentes » a reçu un **403** au lieu de 200
   ou 409.
   - **Cause** : l'un des deux administrateurs a été rétrogradé avant que sa propre requête
     concurrente soit autorisée. Le compte étant relu à chaque requête, le 403 est le **bon
     comportement de sécurité**. L'invariant testé (jamais zéro administrateur actif) a tenu.
   - **Lien avec le Lot 3** : aucun ; le Lot 3 ne touche ni l'administration ni
     l'authentification.
   - **Fréquence** : 8 réussites sur 8 en exécution isolée et 2 réussites sur 2 en exécution
     complète ; l'échec n'est apparu qu'une fois, sous la charge parallèle de la suite complète.
   - Je n'ai **pas** modifié ce test. Élargir son attente à `[200, 403, 409]` corrigerait la
     fragilité, mais c'est un test existant : la décision te revient.
2. **Tests M24A-07 écrits après la correction.** Contrairement au Lot 2, ces tests ont été
   écrits après la correction. La preuve « avant » repose sur la mesure du §2 et sur les
   résultats de la Phase B (`page=100000` accepté). Pour M24A-02, le garde-fou a bien été
   exécuté avant le retrait et échouait.
3. **Faux curseur d'un test existant.** Dans `backend/test/alerts.repository.test.ts`, une ligne
   ajoute une méthode `maxTimeMS` au faux curseur MongoDB, car le dépôt l'appelle désormais.
   Aucune assertion n'a été modifiée. J'ai préféré cette adaptation à l'option `timeoutMS` au
   niveau de la collection, encore **expérimentale** dans le pilote 6.21, qui aurait évité de
   toucher ce test.
4. **Taille du nom de base temporaire.** Le harnais a refusé un premier nom de base
   (`m24c_lot3_measure`, plus de 63 caractères). C'est son garde-fou normal ; j'ai utilisé
   `m24c3m`.

### 4.4 Non exécutés

- `test_cic_ids2017.py` et `test_phase2_candidates.py` (Phase 2 et données CIC) ;
- un essai dans un vrai navigateur et la compilation de production du frontend ;
- un test de charge : la mesure s'est limitée à une série de requêtes successives sur
  50 000 alertes en base isolée.

## 5. Avant / après

| Scénario | Avant | Après |
|---|---|---|
| `GET /alerts?page=100000&limit=100` (24B E2) | `200` | `400 INVALID_QUERY`, aucune requête MongoDB |
| Recherche plus longue que 2 s (grosse collection) | poursuivie sans limite, puis 200 | abandonnée par MongoDB, `503 ALERTS_QUERY_TIMEOUT` |
| 121ᵉ consultation de la liste en une minute par un compte | `200` | `429 ALERTS_RATE_LIMITED` pour ce compte seulement, journalisé |
| `tmp-http-events.mts`, `tmp-inspect-events.mts` | présents, visant `ai_soc_dev`, avec contournement de l'authentification | retirés de l'arbre de travail (récupérables) ; leur retour est détecté par un test |

## 6. Fichiers

| Fichier | Changement |
|---|---|
| `backend/src/modules/alerts/alerts.schemas.ts` | `ALERTS_MAX_PAGINATION_DEPTH` et contrôle `page × limit` |
| `backend/src/modules/alerts/alerts.repository.ts` | `ALERTS_LIST_MAX_TIME_MS` ; `maxTimeMS` sur la lecture et le comptage ; durée injectable (2ᵉ paramètre du constructeur, facultatif) |
| `backend/src/modules/alerts/alerts.routes.ts` | Limiteur par compte et son journal ; correspondance du code 50 vers 503 |
| `backend/src/shared/security-log.ts` (Lot 2) | Événement `alerts.rate_limited` ; chemin demandé sans la chaîne de requête |
| `backend/tmp-http-events.mts`, `backend/tmp-inspect-events.mts` | **Retirés** de l'arbre de travail (` D`) |
| `backend/test/alerts.repository.test.ts` (existant) | +2 lignes : méthode `maxTimeMS` du faux curseur |
| `frontend/src/features/alerts/alertsApi.ts`, `AlertsPage.tsx` | `ALERTS_PAGE_SIZE`, `ALERTS_MAX_PAGE`, `hasNextAlertsPage`, message de limite |
| Nouveaux tests | 3 fichiers backend, 1 fichier frontend (§4.1) |

Aucune dépendance ajoutée ; `package.json` et les fichiers de verrouillage sont intacts. Aucun
fichier Python n'est modifié.

## 7. Réserves

1. **Recherche toujours linéaire.** Chaque recherche lit encore toute la collection. Elle est
   désormais **bornée** (2 s, 120 appels par minute et par compte, profondeur limitée), mais pas
   accélérée. Une recherche indexée (index texte, ou index sur un préfixe) demanderait un index
   sur la base existante, donc une autorisation dédiée, et changerait la sémantique de la
   recherche.
2. **Alertes au-delà de 10 000 de profondeur.** Elles ne sont plus accessibles par simple
   pagination : il faut filtrer (dates, statut, priorité). C'est sans effet sur les données
   actuelles (4 alertes dans `ai_soc_dev`). Une pagination par curseur serait la solution
   complète, mais elle change le contrat.
3. **Le comptage reste fait à chaque appel**, sous la même durée maximale.
4. **Limiteur en mémoire**, comme aux Lots 1 et 2.
5. **Seuils de 2 s et 120 par minute choisis sans mesure d'usage réel.** Ils sont larges pour
   l'interface (un appel par changement de page ou de filtre) et sont des constantes faciles à
   ajuster.
6. **Les scripts restent dans l'historique Git** (commit `1192c96`) : leur retrait ne sera
   effectif qu'au prochain commit autorisé.
7. **Observation hors périmètre.** `src/config/env.ts` prend `MONGODB_DB=ai_soc_dev` par défaut
   si la variable est absente. Pour le serveur de développement, c'est un repli implicite vers
   la base de développement. Le rendre obligatoire est simple, mais modifierait le démarrage
   local : je ne l'ai pas fait sans ton accord.
8. **Test M22 S3 fragile** (§4.3) : il n'a pas été modifié et attend ta décision.

## 8. Éléments protégés : preuve d'intégrité

| Vérification | Avant le Lot 3 | Après le Lot 3 |
|---|---|---|
| HEAD | `9fff731` | `9fff731` ; **aucun commit** |
| Index Git | vide | vide |
| `git status` | état de fin du Lot 2 | uniquement les ajouts du §6 (3 fichiers source, 1 test existant, 2 retraits, 2 fichiers frontend, 4 nouveaux tests) et ce rapport ; toutes les lignes d'avant sont présentes |
| Modèle `.joblib` | `ab92edd7…7a80` | `ab92edd7…7a80` |
| Diff des fichiers CIC (md5) | `6ae4db76…` | `6ae4db76…` |
| Datasets et expériences Phase 2 (8 888 fichiers) | `e5d6d5cb…` | `e5d6d5cb…` |
| `.venv` racine ; `.venv` du service ML | `cb0c1552aa66` ; `5b8e4a3d8c95` | identiques |
| Bases MongoDB, instantané en lecture seule | `37ffbd225df72ffdd1bb8371adab761f96772fde06c82bfc527c5f22286074b7` | identique ; 0 base temporaire restante (mesure et tests nettoyés par le harnais) |
| Index des bases existantes | — | aucun créé ni modifié |
| Services | — | FastAPI lancé deux fois (sans secret, puis avec), arrêté à chaque fois ; ports 3000 et 8000 libres ; aucun `uvicorn` restant |
| Secret de test | — | aléatoire, jamais affiché, **supprimé** après usage |

## 9. Bilan de la Mission 24C et arrêt

| Lot | Constats | Verdict |
|---|---|---|
| 1 | M24A-01, M24A-03, M24A-06 | COMPLETED_WITH_RESERVATIONS |
| 2 | M24A-04, M24A-05, M24A-08 | COMPLETED_WITH_RESERVATIONS |
| 3 | M24A-07, M24A-02 | COMPLETED_WITH_RESERVATIONS |

Les 8 constats de l'audit de la Mission 24 sont corrigés. Aucune modification n'est commitée.

**Décisions en attente :**

- commit des rapports M24 et des corrections M24C : à préparer comme en 25D, avec vérification
  de l'index avant chaque commit ;
- test M22 S3 (§4.3) ;
- valeur par défaut `MONGODB_DB` (§7, point 7) ;
- V-02 et V-04 ;
- `opentelemetry-api` dans le `.venv` d'expérimentation.

Le travail s'arrête ici, en attente de ta prochaine autorisation.
