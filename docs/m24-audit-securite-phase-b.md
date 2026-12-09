# Mission 24 — Phase B : validation dynamique de sécurité

**Verdict : les deux constats prioritaires sont CONFIRMÉS en conditions réelles.**

- **M24A-01** (limitation des tentatives partagée) et **M24A-03** (connexion impossible derrière
  un proxy HTTPS en production) sont confirmés.
- **Sur les 8 constats de la Phase A** : 7 sont confirmés (dont 1 par analyse statique) et 1 est
  non concluant (M24A-07, coût réel non mesurable sur un petit jeu de données).
- **Points à vérifier** : V-03 et V-04 sont confirmés ; V-01 et V-02 restent non concluants
  (non exécutables sans autorisation ou sans environnement de production).
- **Aucune faille n'a été reproduite** sur les rôles, l'accès direct aux identifiants, le CSRF,
  la révocation des sessions ni la validation des réponses du service ML.

Validation du 7 décembre 2026, sur HEAD `9fff731`. Aucun fichier du projet modifié, aucun
commit, aucune migration. Les tests ont visé l'application réelle (`createApp`), sur une base
MongoDB temporaire isolée, supprimée à la fin.

---

## 1. Préparation et isolation

### Points réservés à la Phase B (relus dans le rapport de Phase A)

| ID | Point | Traitement |
|---|---|---|
| V-01 | Audit des dépendances (`npm audit`, `pip-audit`) | Non exécuté : ces outils interrogent un service externe, et l'audit devait être fait « sur autorisation » |
| V-02 | En-têtes du frontend en production | Non exécutable : aucun serveur de production n'existe, et la compilation (`dist/`) n'est pas autorisée |
| V-03 | Limitation des tentatives et cookie `secure` derrière un proxy (**M24A-01**, **M24A-03**) | Testé (§2.A, §2.B) |
| V-04 | Lecture de toutes les ressources par tout compte authentifié | Testé (§2.C) |

Les constats M24A-02 et M24A-04 à M24A-08 ont aussi été vérifiés, à la demande.

### Banc de test

- Le script `m24b_harness.mts` est placé **dans le dossier temporaire de la session, hors du
  dépôt**. Il importe le code du projet sans le modifier.
- **Base de données** : elle est créée par le harnais audité du projet
  (`test/helpers/mongodb-test-database.ts`), sous le nom
  `ai_soc_m21b_m24b_t_ef5267495b5e4117a68ff123e0f7af05`. Le harnais garantit :
  - une URI locale, sans nom de base, refusée si elle cite `ai_soc_dev` ;
  - une base nouvelle et vide, marquée par un jeton de propriété ;
  - une suppression uniquement si ce marqueur est intact.
- **Garde supplémentaire** : avant chaque démarrage, le banc vérifie que la configuration de
  l'application (`mongoDb`, utilisée aussi par le magasin de sessions) désigne exactement cette
  base. Sinon, il s'arrête.
- **Preuve d'isolation** : toutes les écritures ont eu lieu dans la base temporaire (collections
  `users`, `sessions`, `imports`, `network_events`, `predictions`, `analysis_reservations`,
  `alerts`). L'empreinte des bases existantes est identique avant et après (§4).
- **Services lancés, tous sur 127.0.0.1** :
  - l'application Express réelle, en plusieurs instances sur des ports éphémères ;
  - un **proxy HTTPS simulé**, qui ajoute `X-Forwarded-Proto: https` et
    `X-Forwarded-For: <client simulé>` comme le ferait un proxy terminant TLS ;
  - deux faux services ML locaux ;
  - le vrai FastAPI sur le port 8000, libre avant le démarrage.
- **Comptes de test** : `admin`, `analyst1`, `analyst2` et `viewer`, avec des mots de passe
  aléatoires jamais affichés.
- **Contre-épreuves** : `app.set('trust proxy', 'loopback')` a été appliqué **à l'instance de
  test seulement**, pour vérifier la correction envisagée. Le code n'a pas été modifié.

Aucun accès externe, aucun scan, aucun test de charge. La réponse de 32 Mio du §2.D est un test
de taille unique et volontairement borné.

## 2. Résultats par domaine

### A. Limitation des tentatives — M24A-01, V-03

| Test | Observé |
|---|---|
| A1 : 8 connexions **réussies** de `admin`, puis `analyst1` avec un mot de passe **correct** | `200 ×8`, puis **`429 LOGIN_RATE_LIMITED`** pour l'autre compte. En-tête `RateLimit: "8-in-15min"; r=0; t=900` |
| A2 : via le proxy, 8 échecs venant de **8 clients différents** (198.51.100.1 à .8), puis `viewer` depuis un 9ᵉ client | `401 ×8`, puis **`429`** pour le 9ᵉ client |
| A4 : 5 imports (`analyst1`, `analyst2`, `admin`, puis 2 de `analyst1`), puis 6ᵉ import par `admin` | `201 ×5`, puis **`429 IMPORT_RATE_LIMITED`** pour un autre compte |
| A3 (contre-épreuve `trust proxy`) : 8 échecs depuis le client 1, puis connexion depuis le client 2 | client 2 : **`200`** ; client 1 : `429` |
| A3 : 8 mauvais mots de passe **sur le même compte**, depuis 8 IP différentes, puis le bon mot de passe | `401 ×8`, puis **`200`** : aucune protection par compte |

- **Journalisation** : à la première requête portant `X-Forwarded-For`, `express-rate-limit`
  écrit lui-même :
  `ValidationError: The 'X-Forwarded-For' header is set but the Express 'trust proxy' setting is false (default)…`.
  La bibliothèque détecte donc la mauvaise configuration.
- **Durée du blocage** : 900 secondes (`w=900`, `t=900`), lue dans les en-têtes standard. Je
  n'ai pas attendu 15 minutes.

**Verdict : CONFIRMED.**

- **Hypothèse vérifiée** : les succès sont comptés, et tous les clients vus derrière un même
  proxy partagent un seul compteur, pour la connexion comme pour les imports.
- **Impact réel** :
  - **Développement** : le frontend passe par le proxy Vite, donc toutes les requêtes viennent
    de 127.0.0.1. Huit connexions en 15 minutes, même réussies, bloquent la connexion pour tous
    les utilisateurs. Cela suffit à interrompre une démonstration.
  - **Production derrière un proxy** : n'importe qui peut bloquer la connexion de tous avec
    8 requêtes.
  - **Si l'on configure seulement `trust proxy`** : le blocage collectif disparaît, mais il ne
    reste **aucune protection par compte** (A3). Une attaque par force brute répartie sur
    plusieurs IP n'est pas freinée.
- **Recommandation** (inchangée et précisée) :
  1. `skipSuccessfulRequests: true`.
  2. `trust proxy` explicite (`'loopback'`), dont la contre-épreuve A3 a validé l'effet.
  3. Un second limiteur sur les échecs, avec une clé par email normalisé.
  4. Tests automatisés du 429.

### B. Proxy et cookies — M24A-03, V-03

| Test | Connexion | `Set-Cookie` | `/auth/me` | Documents ajoutés dans `sessions` |
|---|---|---|---|---|
| B1 : développement, HTTP direct | 200 | `ai-soc.sid=…; Path=/; Expires=…; HttpOnly; SameSite=Lax` | **200** | 1 (identifiant HMAC de 64 caractères hex ; l'identifiant brut n'est **pas** stocké) |
| B2 : production, HTTP direct | 200 | **absent** | **401** | 1 (session orpheline) |
| B3 : production, **derrière le proxy HTTPS simulé**, sans `trust proxy` | 200 (le corps contient l'utilisateur) | **absent** | **401** | 1 (session orpheline) |
| B4 (contre-épreuve) : production, proxy HTTPS, `trust proxy = 'loopback'` | 200 | `…; HttpOnly; **Secure**; SameSite=Lax` | **200** | — |
| B4 : même instance, en HTTP direct sans proxy | — | absent (correct) | — | — |

**Verdict : CONFIRMED.**

- **Hypothèse vérifiée** : en production derrière un proxy TLS, la connexion **répond 200 avec
  l'utilisateur, mais aucun cookie n'est envoyé**. L'utilisateur n'est donc jamais connecté.
- **Effet secondaire** : chaque tentative laisse une session orpheline dans le magasin.
- **Cause** : `express-session` 1.19.0, `index.js:241-243`, refuse de poser un cookie `secure`
  quand `req.secure` est faux. Or `req.secure` ne tient compte de `X-Forwarded-Proto` qu'avec
  `trust proxy`.
- **Impact réel** : un déploiement en production est impossible sans correction. Le risque est
  qu'on « répare » en désactivant `secure`. Il n'y a pas d'exposition de données.
- **Recommandation** : configurer `trust proxy` en production. La contre-épreuve B4 montre que
  cela suffit : cookie `Secure; HttpOnly; SameSite=Lax` posé, session conservée, et toujours
  refusé en HTTP direct. Ajouter un test de l'attribut `Secure`.
- **Également vérifié** : la route `/api/v1/test/protected` répond **404** en production (B2).

### C. Autorisations, accès direct et CSRF

#### C1 — Matrice des rôles (statuts HTTP observés)

| Requête | anonyme | viewer | analyst | admin |
|---|---|---|---|---|
| `GET /admin/users` | 401 | 403 | 403 | 200 |
| `POST /admin/users` | 401 | 403 | 403 | 201 |
| `PATCH /admin/users/:id` (élévation vers `admin`) | 401 | 403 | 403 | 200 |
| `GET /imports/:id`, `/events/:id`, `/predictions/:id`, `/alerts/:id` | 401 | 200 | 200 | 200 |
| `POST /alerts/:id/comments` | 401 | 403 | 201 | 201 |
| `POST /analysis` | 401 | 403 | 201 | 200 (prédiction déjà créée : idempotence) |
| `POST /imports` | 401 | 403 | 201 | 201 |
| `DELETE /predictions/:id` | 401 | 403 | 403 | 200 |

#### C2 — Accès direct et élévation de privilèges

- un analyste qui se promeut `admin` : **403** ;
- affectation d'une alerte à un `viewer` : **400 `INVALID_ASSIGNEE`** ;
- identifiant valide mais inconnu : **404** ; identifiant invalide : **400** ;
- opérateur MongoDB dans la query string (`importId[$ne]=x`) : **400** ;
- lecture d'une prédiction supprimée : **404**.

#### C3 — Révocation des sessions

- l'analyste rétrogradé en `viewer` reçoit **403 dès la requête suivante**, avec la même
  session ;
- le compte désactivé reçoit **401** immédiatement ;
- après déconnexion, l'ancien cookie donne **401**.

#### C4 — CSRF (`POST /alerts/:id/comments` avec une session valide)

Ces cas sont tous refusés en **403** :

- aucun en-tête ;
- `Origin` seul ;
- en-tête de garde seul ;
- origine étrangère ;
- origine sosie `http://localhost:5173.evil.example` ;
- `Origin: null` ;
- en-tête de garde à `0` ;
- `X-HTTP-Method-Override: GET` ;
- requête « simple » `text/plain` venant d'une origine étrangère ;
- connexion sans `Origin`.

Seule la combinaison correcte est acceptée (**201**).

**Verdicts :**

- **Hypothèses de vulnérabilité** (contournement de rôle, IDOR, CSRF, session non révoquée) :
  **NOT_REPRODUCED**. Les contrôles se comportent exactement comme l'analyse statique de la
  Phase A le prévoyait.
- **V-04 : CONFIRMED** en tant que comportement. Un `viewer` lit les imports, événements,
  prédictions et alertes créés par d'autres. Ce n'est pas une vulnérabilité si c'est
  l'exigence du SOC partagé : **décision à prendre par toi**.

### D. Service ML — M24A-06

#### Côté Express (vrai `MlApiClient`, faux services ML locaux)

| Cas | Statut renvoyé | Prédiction enregistrée | Observation |
|---|---|---|---|
| D1 : faux service, format valide, valeurs arbitraires (empreinte `ffff…`, score 0,99) | **201** | **oui**, empreinte `ffff…` | Seul le **format** est validé ; un service usurpé sur le port est accepté |
| D2 : réponse **307** vers une **autre origine** (autre port local) | **201** | **oui**, empreinte `aaaa…` et score 0,42 de la cible | **La redirection est suivie** ; la cible a été appelée une fois, hors de l'adresse validée par `parseMlApiBaseUrl` |
| D3 : réponse JSON valide suivie de **32 Mio** d'espaces | **201** | oui | **32 Mio lus en entier**, mémoire (RSS) du processus **+97 Mio**, aucune limite de taille |
| D4 : réponse après 6,5 s | 503 en **5,02 s** | non | Délai maximal effectif |
| D5 : corps envoyé octet par octet (*trickle*) | 503 en **5,02 s** | non | Le délai couvre aussi la lecture du corps |
| D6 : score sous forme de chaîne | 503 | non | Validation stricte effective |
| D7 : HTTP 500 | 503 | non | — |

#### Côté FastAPI (service réel sur 127.0.0.1:8000)

- `/docs`, `/openapi.json` et `/redoc` répondent **200**.
- `GET /health` avec `Host: attacker.example` répond **200** et donne l'empreinte du modèle
  (`ab92edd7…7a80`, identique au fichier).
- `POST /predict` avec `Host` et `Origin` étrangers et **sans aucune authentification** répond
  **200** avec une prédiction.
- Aucun en-tête `Access-Control-*` n'est renvoyé ; la requête de pré-vérification CORS répond
  **405** ; une requête `text/plain` répond **422**.

**Verdict : CONFIRMED.**

- **Tous les points de l'hypothèse sont observés** : pas d'authentification, aucun contrôle de
  `Host`, documentation exposée, redirection suivie, taille non limitée, valeurs d'un service
  usurpé acceptées.
- **Ce qui protège** : le délai de 5 s (y compris pendant la lecture du corps), la validation
  stricte du format, l'absence de CORS.
- **Impact réel** : un site tiers ne peut pas appeler `/predict` directement : pas de CORS, et
  `text/plain` est refusé. L'exploitation suppose soit un processus local malveillant sur le
  port 8000 (D1 à D3), soit un rebinding DNS, rendu possible par l'absence de contrôle `Host`
  mais **non testé**, car il demande un DNS externe. La redirection (D2) permet aussi de
  **sortir de la restriction « bouclage local »**. Par déduction, `fetch` suivrait aussi une
  redirection vers un hôte non local ; ce n'est pas testé, faute d'accès externe autorisé.
- **Non vérifié dynamiquement** : l'épinglage de l'empreinte de l'artefact, car remplacer le
  modèle était interdit. Ce point reste établi par lecture du code (Phase A).
- **Recommandation** :
  - `redirect: 'error'` ;
  - plafonner la taille lue (par exemple 64 Kio) ;
  - empreinte attendue en configuration, refus en cas de différence ;
  - `docs_url=None` hors développement ;
  - `TrustedHostMiddleware` (127.0.0.1, localhost) ;
  - à terme, un jeton partagé.

### E. Autres constats

#### M24A-04 — Cache (E1) : **CONFIRMED**

- `GET /auth/me` : `Cache-Control: no-store`.
- `GET` sur `/admin/users`, `/events`, `/alerts`, `/alerts/:id`, `/predictions`, `/imports` et
  `/dashboard/summary` : **aucun** en-tête `Cache-Control`, `Pragma` ni `Expires`.
- **Impact réel** : faible. Une liste des comptes, des alertes ou des événements peut rester
  dans le cache d'un navigateur partagé.
- **Recommandation** : `no-store` sur tout `/api/v1`.

#### M24A-05 — Durée de vie (E4, E5) : **CONFIRMED**

- **Session** : avec une durée d'inactivité réglée à 3 s, une session sollicitée chaque seconde
  reste valide **9 s** (`200 ×9`, **trois fois** cette durée), puis expire après 4 s
  d'inactivité (`401`). Il n'existe donc pas de durée maximale absolue ; l'expiration par
  inactivité fonctionne.
- **Mots de passe** : `POST /auth/password` répond **404** (route inexistante). Une tentative de
  réinitialisation par l'administrateur (`PATCH /admin/users/:id {password}`) est refusée
  (**400 `INVALID_USER_UPDATE`**).
- **Impact réel** : une session volée reste utilisable tant qu'elle est sollicitée. Un mot de
  passe compromis ne peut pas être changé ; il faut désactiver le compte.
- **Recommandation** : inchangée (Phase A).

#### M24A-07 — Pagination et recherche des alertes (E2, E3) : **INCONCLUSIVE**

- **Limites** : `page=100000&limit=100` est accepté (**200**) ; `page=100001`, `limit=101` et une
  recherche de 101 caractères sont refusés (**400**). Une recherche `(a+)+$` répond en 5 ms :
  l'échappement empêche le ReDoS.
- **Plan d'exécution** (avec `explain`, sur la base temporaire) :
  `SUBPLAN → LIMIT → SKIP → FETCH → IXSCAN`. L'index de tri est utilisé, mais l'expression
  régulière est évaluée **sur chaque document lu** (`totalDocsExamined` = toutes les alertes).
- **Correction de la Phase A** : la Phase A parlait d'un « parcours complet de la collection ».
  Le plan montre en fait un parcours d'index suivi de la lecture de chaque document ; le coût
  est du même ordre.
- **Pourquoi non concluant** : les limites permissives sont confirmées, mais le coût réel n'est
  pas mesurable avec 2 alertes. Une mesure représentative demanderait un volume important,
  donc un test de charge, exclu de cette phase.

#### M24A-08 — Journal de sécurité (E6) : **CONFIRMED**

- Pendant toute la série de tests, l'application **n'a rien journalisé**, alors qu'elle a
  traité :
  - 24 échecs de connexion ;
  - plusieurs blocages 429 ;
  - 10 rejets CSRF ;
  - une rétrogradation ;
  - une désactivation de compte ;
  - une suppression de prédiction.
- Les deux seuls messages observés viennent de `express-rate-limit` (avertissement
  `X-Forwarded-For`, voir A).
- **Impact réel** : ni la force brute ni un abus de droits d'administration ne laissent de
  trace.
- **Recommandation** : inchangée (Phase A).

#### M24A-02 — Scripts de débogage : **CONFIRMED** (analyse statique, non exécutés par principe)

- `tmp-http-events.mts:16` et `tmp-inspect-events.mts:8` visent `client.db('ai_soc_dev')`.
- `tmp-http-events.mts:21-31` installe une session qui prend l'identité du premier utilisateur.
- Ils ne sont **ni compilés** (`tsconfig.json` inclut seulement `src/**/*.ts`), **ni testés**
  (`vitest` inclut seulement `test/**/*.test.ts`), ni référencés dans `package.json`.
- Ils n'ont **pas** été exécutés : ils visent une base réelle.
- **Impact réel** : faible, limité à l'hygiène du dépôt.
- **Recommandation** : inchangée (Phase A).

#### V-01 et V-02 : **INCONCLUSIVE**

- **V-01** : non exécuté. `npm audit` et `pip-audit` envoient la liste des dépendances à un
  service externe ; il faut ton autorisation explicite.
- **V-02** : aucun serveur de production du frontend n'existe, et le serveur de développement
  Vite n'est pas représentatif. Sans compilation autorisée, rien à mesurer.

## 3. Synthèse des verdicts

| ID | Hypothèse (Phase A) | Verdict | Impact réel |
|---|---|---|---|
| **M24A-01** (P2) | Limiteurs par IP partagés derrière un proxy, succès comptés | **CONFIRMED** | Connexion de tous bloquée après 8 requêtes (développement et production derrière un proxy) ; aucune protection par compte |
| M24A-02 (P3) | Scripts de débogage visant `ai_soc_dev` | **CONFIRMED** (statique) | Hygiène ; non exécutés, non compilés |
| **M24A-03** (P3) | Cookie `secure` sans `trust proxy` | **CONFIRMED** | Connexion impossible en production derrière un proxy TLS, sessions orphelines |
| M24A-04 (P3) | Pas de `no-store` | **CONFIRMED** | Données authentifiées dans le cache du navigateur |
| M24A-05 (P3) | Pas de durée maximale ; pas de gestion des mots de passe | **CONFIRMED** | Session active illimitée ; mot de passe non modifiable |
| M24A-06 (P3) | Service ML non authentifié et permissif | **CONFIRMED** | Service usurpé accepté, redirection suivie, 32 Mio lus ; documentation et `Host` non protégés |
| M24A-07 (P3) | Liste d'alertes coûteuse | **INCONCLUSIVE** | Limites permissives confirmées ; coût non mesuré |
| M24A-08 (P3) | Aucun journal de sécurité | **CONFIRMED** | Aucune trace des attaques ni des actions d'administration |
| V-01 | Dépendances | **INCONCLUSIVE** | Autorisation nécessaire (accès externe) |
| V-02 | En-têtes du frontend en production | **INCONCLUSIVE** | Aucun environnement de production |
| V-03 | Limiteurs et cookie derrière un proxy | **CONFIRMED** | Voir M24A-01 et M24A-03 |
| V-04 | Lecture de toutes les ressources par tout compte | **CONFIRMED** (comportement) | Conforme ou non selon l'exigence fonctionnelle : à décider |
| Rôles, IDOR, CSRF, révocation des sessions | Pas de faille attendue | **NOT_REPRODUCED** | Contrôles effectifs |

**Distinction entre faits et hypothèses.**

- **Prouvé par l'observation** : tous les verdicts CONFIRMED, sauf M24A-02, qui l'est par
  analyse statique.
- **Restent des hypothèses** :
  - le rebinding DNS contre FastAPI ;
  - la redirection vers un hôte non local ;
  - le coût des recherches d'alertes à grande échelle ;
  - l'exécution de code par un artefact `joblib` remplacé.

**Pas de changement de gravité.** M24A-03 reste P3, puisqu'aucune production n'existe, mais il
est **bloquant** pour tout déploiement. M24A-01 reste P2, avec un impact concret dès
maintenant en démonstration.

## 4. Vérifications finales

| Vérification | Résultat |
|---|---|
| Services arrêtés | Les instances Express et les faux services ML (internes au banc) se sont fermées avec lui. Seul le FastAPI démarré pour cette mission (PID 14452) a été arrêté. Plus rien n'écoute sur 3000 ni 8000 ; aucun `uvicorn` ne reste |
| Base temporaire | `ai_soc_m21b_m24b_t_ef52…` supprimée après vérification de son marqueur de propriété. 0 base `*_t_<hex>` restante |
| Bases existantes | Empreinte de l'instantané (lecture seule) **avant = après** = `37ffbd225df72ffdd1bb8371adab761f96772fde06c82bfc527c5f22286074b7`, identique aux références 25B et 25C. `ai_soc_dev`, `ai_soc_rehearsal_m21d` et `ai_soc_test_mission18` sont inchangées |
| Git | HEAD `9fff731` inchangé, index vide, `git status` identique avant et après (en dehors de ce rapport), empreinte de `git diff HEAD` inchangée (`6ae4db76…`) |
| Modèle ML | `.joblib` inchangé (`ab92edd7…7a80`) ; l'empreinte servie par `/health` est identique |
| CIC et Phase 2 | Empreinte des 8 888 fichiers de `datasets/` et `services/ml-api/experiments/` inchangée (`e5d6d5cb…`) |
| Secrets | Aucun mot de passe, cookie ni secret dans ce rapport. Les valeurs de cookie sont masquées (`<valeur>`) ; les mots de passe de test sont aléatoires et n'ont jamais été affichés |

**Accès à `ai_soc_dev`.** Le seul accès est l'instantané d'intégrité **en lecture seule**
(empreinte du contenu), le même qu'en 25B et 25C, demandé à l'étape 5. Aucun test n'a visé
cette base.

## 5. Limites

- **Proxy simulé** : un serveur HTTP local ajoute les en-têtes `X-Forwarded-*`. Aucun vrai TLS,
  ni Nginx, ni Caddy. C'est la manière standard de reproduire une terminaison TLS ; la
  conclusion ne dépend pas du proxy choisi.
- **Durée de blocage** : lue dans les en-têtes standard (`w=900`), sans attendre 15 minutes.
- **Petit jeu de données** : aucun test de charge ni de performance (M24A-07).
- **Non testés** : rebinding DNS et redirection vers un hôte externe (aucun accès externe) ;
  remplacement du modèle (interdit).
- **Dépendances et frontend de production** : V-01 et V-02 non traités.

## 6. Prochaine étape proposée (aucune correction faite)

Les corrections, sur autorisation explicite, suivraient l'ordre de la Phase A :

1. M24A-01 et M24A-03 : `trust proxy`, limiteurs, tests du 429 et du cookie `Secure`.
2. M24A-04 : `no-store`.
3. M24A-06 côté Express : `redirect: 'error'` et taille plafonnée.
4. M24A-08 : journal de sécurité.
5. M24A-05 et M24A-07.
6. M24A-02 : retrait des scripts.

En parallèle :

- autorisation à donner, ou non, pour V-01 (`npm audit` et `pip-audit`) ;
- décision à prendre sur V-04.
