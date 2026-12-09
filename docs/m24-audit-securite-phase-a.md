# Mission 24 — Phase A : audit de sécurité (lecture seule)

**Verdict global : aucune vulnérabilité critique (P0) ni élevée (P1).**

| Gravité | Constats confirmés |
|---|---:|
| P0 critique | 0 |
| P1 élevé | 0 |
| P2 moyen | 1 |
| P3 faible | 7 |

En plus, 4 points restent à vérifier en Phase B.

Le socle est solide : mots de passe, sessions, rôles, CSRF, validation des entrées et imports. Les
faiblesses relevées concernent surtout le déploiement derrière un proxy (limitation des
tentatives, cookies), la durée de vie des comptes et des sessions, et l'hygiène du dépôt.

Audit du 7 décembre 2026, sur HEAD `9fff731`. Le code a été réellement lu ; les conclusions des
audits précédents n'ont pas été reprises. Aucun service démarré, aucune base contactée, aucun
fichier de code modifié.

---

## 1. Résumé exécutif

- **Bien protégé** :
  - mots de passe argon2id, avec un message d'erreur et un temps de réponse identiques que le
    compte existe ou non ;
  - nouvelle session à chaque connexion ;
  - compte et rôle relus en base à chaque requête ;
  - contrôle CSRF strict (origine exacte et en-tête dédié) ;
  - validation `zod` stricte de toutes les entrées ;
  - aucune injection MongoDB possible dans le code examiné ;
  - aucun point d'injection HTML dans le frontend ;
  - imports très encadrés.
- **Constat principal (P2)** : la limitation des tentatives de connexion compte **par adresse
  IP**, sans configuration du proxy. Dès que l'API est derrière un proxy (le proxy Vite en
  développement, et forcément un proxy inverse en production puisque l'API n'écoute que sur
  127.0.0.1), **tous les utilisateurs partagent le même compteur**. Huit requêtes de connexion
  en 15 minutes, même réussies, bloquent alors la connexion pour tout le monde.
- **Constats P3** :
  - configuration de production incomplète (cookie `secure` sans `trust proxy`) ;
  - réponses authentifiées sans interdiction de mise en cache ;
  - pas de changement ni de réinitialisation de mot de passe, pas de durée maximale de session ;
  - service ML sans authentification et sans épinglage de l'empreinte ;
  - liste des alertes coûteuse ;
  - journalisation de sécurité absente ;
  - deux scripts de débogage suivis par Git qui visent `ai_soc_dev` en dur.

## 2. Périmètre examiné

| Zone | Fichiers lus intégralement ou pour les parties de sécurité |
|---|---|
| Démarrage et configuration | `backend/src/server.ts`, `app.ts`, `config/env.ts`, `config/ml-api-url.ts` |
| Middlewares | `middleware/auth.ts`, `session.ts`, `security.ts`, `shared/http.ts` |
| Authentification et comptes | `modules/auth/*`, `db/users.ts`, `modules/admin/admin.routes.ts`, `scripts/create-admin.ts` |
| Ressources | routes, schémas, services et dépôts de `events`, `predictions`, `alerts`, `dashboard`, `analysis`, `health` |
| Imports | `imports.routes.ts`, `imports.service.ts`, `strict-input.ts`, `parsers/csv.parser.ts`, `parsers/jsonl.parser.ts`, `normalize.ts`, `imports.schemas.ts`, `imports.repository.ts`, `import-limits.ts` |
| Service ML | `services/ml-api/src/ai_soc_ml/api.py` (application, schémas, `/health`, `/predict`), `predictor.py` (chargement) |
| Frontend | recherche des points d'injection HTML dans `frontend/src`, `src/lib/api.ts`, `vite.config.ts`, `index.html` |
| Secrets et dépôt | `.gitignore`, `backend/.env.example`, noms des clés de `backend/.env` (jamais leurs valeurs), fichiers suivis par Git |
| Tests | `backend/test/*` : recherche des tests d'authentification, de rôles, de CSRF, de sessions et de limitation des tentatives |

**Hors périmètre** :

- scripts de migration M21B (déjà audités en M21) ;
- données et expériences CIC-IDS2017 et Phase 2 ;
- modèle ML ;
- dépendances : pas de `npm audit` ni de `pip-audit`, qui interrogent un service externe ;
- essais dynamiques.

## 3. Méthodologie

1. Lecture du point d'entrée (`app.ts`) pour établir l'ordre des middlewares et la liste des
   routeurs.
2. Pour chaque routeur, vérification **route par route** :
   - authentification et rôle exigé ;
   - validation des paramètres, de la requête et du corps ;
   - construction des filtres MongoDB ;
   - format de la réponse et des erreurs.
3. Suivi des flux de données de bout en bout :
   - requête HTTP → `zod` → service → filtre MongoDB → DTO ;
   - fichier importé → contrôles du flux → analyseur → normalisation → insertion ;
   - événement → client ML → validation de la réponse → persistance.
4. Comportement des bibliothèques (`express-session`, `express-rate-limit`, `helmet`, `busboy`,
   `fetch`) établi d'après leur configuration **réelle** dans le code, pas d'après le nom des
   fonctions.
5. Recherche ciblée : points d'injection HTML, opérateurs MongoDB dangereux (`$where`, `$expr`,
   `$function`), `new RegExp`, CORS, `trust proxy`, secrets dans les fichiers suivis.
6. Examen des tests existants pour chaque protection.

**Statut des constats.**

- **Confirmé** : établi par la lecture du code et le comportement par défaut des bibliothèques
  utilisées.
- **À vérifier** : dépend du déploiement ou demande un essai dynamique (Phase B).

Aucun constat n'a été reproduit dynamiquement.

## 4. Résultats par domaine

### 4.1 Authentification et mots de passe

- **Hachage** : argon2id, m = 19 456 Kio, t = 2, p = 1 (`modules/auth/passwords.ts:3-8`). C'est
  le minimum recommandé par l'OWASP.
- **Connexion** (`modules/auth/auth.routes.ts:61-92`) :
  - corps strict (`auth.schemas.ts:3-8`), mot de passe limité à 128 caractères ;
  - pour un compte absent ou désactivé, un hachage factice est vérifié (`:66-67`), ce qui égalise
    le temps de réponse ; le message est identique dans tous les cas (`:68-70`, `:76-78`) ;
  - la session est régénérée avant d'y écrire l'utilisateur (`:82-84`), ce qui empêche la
    fixation de session ;
  - `Cache-Control: no-store` est posé (`:87`).
- **Création de comptes** : mot de passe de 12 à 128 caractères, côté API
  (`admin.routes.ts:12`) comme dans le script d'amorçage (`create-admin.ts:87`). Le script
  refuse de s'exécuter si un administrateur actif existe déjà (`:73-75`).
- **Faiblesses** :
  - limitation des tentatives par IP seulement (M24A-01) ;
  - aucune fonction de changement ou de réinitialisation de mot de passe (M24A-05).

### 4.2 Sessions, cookies et sécurité HTTP

- **Cookie** `ai-soc.sid` (`middleware/session.ts:20-34`) :
  - `httpOnly`, `sameSite: 'lax'`, `path: '/'` ;
  - `secure` en production seulement ;
  - `saveUninitialized: false` ;
  - durée de 30 minutes, prolongée à chaque requête (`rolling: true`).
- **Magasin de sessions** : MongoDB, avec un identifiant dérivé par HMAC-SHA256
  (`session.ts:44-49`). Une fuite de la collection `sessions` ne donne donc pas de cookie
  utilisable.
- **En-têtes HTTP** : `helmet()` est appliqué à toutes les réponses et `x-powered-by` est
  désactivé (`app.ts:68-69`). Le corps JSON est limité à 16 Kio (`app.ts:70`).
- **Faiblesses** :
  - aucune durée maximale absolue de session (M24A-05) ;
  - `trust proxy` absent alors que le cookie est `secure` en production (M24A-03) ;
  - en-tête `no-store` absent des autres réponses authentifiées (M24A-04).

### 4.3 Autorisations et séparation des rôles

- `requireAuthentication` (`middleware/auth.ts:14-40`) relit le compte **en base à chaque
  requête**. Un compte désactivé perd immédiatement l'accès et sa session est détruite
  (`:26-31`). Un changement de rôle s'applique dès la requête suivante.
- Matrice vérifiée route par route :

| Routes | Exigence |
|---|---|
| `GET /health` | publique (n'indique que l'état de la base) |
| `POST /auth/login` | publique, limitée en débit, contrôle CSRF |
| `GET /auth/me`, `POST /auth/logout` | session |
| `/admin/*` (`admin.routes.ts:23`) | session + `admin` |
| `GET` imports, events, predictions, alerts, dashboard | session (tous rôles) |
| `POST /imports` (`imports.routes.ts:73-77`) | `admin` ou `analyst` |
| `POST /analysis` (`analysis.routes.ts:32-35`) | `admin` ou `analyst` |
| `DELETE /predictions/:id` (`predictions.routes.ts:52-55`) | `admin` |
| `PATCH` et `POST` sur `/alerts/:id/*` (`alerts.routes.ts:89-192`) | `admin` ou `analyst` |
| `GET /test/protected` (`app.ts:99-103`) | désactivée en production |

- **Dernier administrateur** : il ne peut être ni rétrogradé ni désactivé. Un recomptage après
  écriture, avec compensation, couvre les demandes simultanées (`db/users.ts:143-189`).
- **Affectation d'une alerte** : seul un analyste actif peut être affecté
  (`isAssignableAnalyst`). La liste des analystes renvoie seulement l'identifiant, le nom et le
  rôle (`alerts.repository.ts:318-329`).
- **Tests existants** : refus pour un visiteur anonyme, un `viewer` ou un `analyst` sur les
  routes d'administration, d'import, d'analyse et d'alertes ; invariant du dernier
  administrateur.

Aucune faille de contrôle d'accès n'a été trouvée.

### 4.4 IDOR et accès direct aux ressources

- Tous les identifiants sont validés (24 caractères hexadécimaux) avant la conversion en
  `ObjectId`. Une valeur invalide renvoie 400, une ressource inconnue 404.
- **Modèle d'accès** : il n'existe **pas de propriété par utilisateur**. Tout compte
  authentifié, `viewer` compris, lit tous les imports, événements, prédictions et alertes. C'est
  cohérent avec un SOC partagé ; aucune ressource n'est censée être privée à un utilisateur. Il
  n'y a donc pas d'IDOR au sens strict. Ce choix doit toutefois être confirmé comme exigence
  (V-04).
- **Prédictions supprimées** : elles sont exclues de toutes les lectures
  (`predictions.repository.ts:40`, `:94`, `:122`). La suppression est réservée à `admin` et
  conserve l'auteur et la date (`:128-139`).

### 4.5 Protection CSRF et validation des origines

- `requireSameOrigin` (`middleware/security.ts:5-25`) s'applique à **toutes** les méthodes autres
  que `GET`, `HEAD` et `OPTIONS`. Il exige à la fois :
  - un en-tête `Origin` **strictement égal** à `FRONTEND_ORIGIN` ;
  - l'en-tête `X-CSRF-Guard: 1`.

  Une requête sans `Origin` est refusée.
- Il est monté avant tous les routeurs sauf `/health` (`app.ts:80-81`). Il protège donc aussi la
  connexion, ce qui empêche un site tiers de connecter la victime à un compte de l'attaquant.
- Aucune route `GET` ne modifie de données.
- Le frontend envoie l'en-tête de garde et `credentials: 'same-origin'` (`frontend/src/lib/api.ts:26`,
  `:33`). Combinée au cookie `SameSite=Lax`, la protection est robuste.
- **Tests** : origine différente refusée même avec l'en-tête de garde ; requête sans protection
  refusée (`auth.test.ts`, `imports.routes.test.ts`, et d'autres).

### 4.6 Imports de fichiers et validation des données

Les contrôles sont empilés. Tous ont été vérifiés dans le code :

| Contrôle | Emplacement |
|---|---|
| Rôle `admin`/`analyst`, 5 imports par 15 minutes, 1 import simultané par compte | `imports.routes.ts:28-34`, `:84-91` |
| `multipart/form-data` obligatoire, refus anticipé selon `Content-Length` | `imports.routes.ts:100-108` |
| 1 fichier, aucun champ, 2 parties, en-têtes limités, champ nommé `file` | `imports.routes.ts:184-196`, `:220-246` |
| 25 Mio vérifiés trois fois (`Content-Length`, `busboy`, flux) | `imports.routes.ts:105`, `:188`, `strict-input.ts:15-19` |
| ZIP refusé par extension et par signature | `imports.routes.ts:224`, `strict-input.ts:22-28`, `:56-63` |
| UTF-8 strict, caractères de contrôle refusés | `strict-input.ts:7`, `:11`, `:30-38` |
| 100 000 enregistrements, 64 Kio par ligne, 20 colonnes, en-têtes autorisés et obligatoires | `csv.parser.ts:26-45`, `:55`, `jsonl.parser.ts:35`, `:45-51` |
| Schéma strict par profil (IP, ports, dates, énumérations, longueurs) | `imports.schemas.ts:40-69` |
| Nom logique sans `/`, `\` ni caractère de contrôle | `imports.schemas.ts:72-79` |
| Nettoyage en cas d'échec et reprise au démarrage | `imports.repository.ts:94-127`, `:143-177` |

Aucune faiblesse trouvée.

### 4.7 Injection MongoDB et XSS

- **Injection MongoDB** :
  - aucune utilisation de `$where`, `$expr` ni `$function` ;
  - les filtres sont **construits côté serveur** à partir de valeurs déjà typées par `zod`
    (`events.repository.ts:58-76`, `alerts.repository.ts:354-380`). Express 5 analyse la query
    string sans objets imbriqués, et tous les schémas de requête sont `.strict()` ;
  - les enregistrements importés doivent être des objets simples ; ils sont recopiés dans un
    objet sans prototype puis validés par un schéma strict qui n'accepte que des valeurs simples
    (`normalize.ts:105-118`). Une clé `$...` ou `__proto__` est rejetée ;
  - la recherche d'alertes échappe les métacaractères avant `new RegExp`, avec 100 caractères au
    maximum (`alerts.repository.ts:366-368`) : il n'y a pas de risque de ReDoS (expression
    régulière à temps d'exécution explosif).
- **XSS** :
  - aucun `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `document.write`, `window.open` ni
    `href` dynamique dans `frontend/src` ;
  - les données importées (`message`, `event_type`, nom logique) et les commentaires ne sont
    affichés que par l'échappement automatique de React ;
  - aucun jeton n'est stocké dans `localStorage` ou `sessionStorage` : la session est uniquement
    portée par le cookie `httpOnly`.

### 4.8 Gestion des erreurs et exposition d'informations

- **Gestionnaire d'erreurs** (`shared/http.ts:46-84`) :
  - les erreurs de lecture du corps donnent des réponses 4xx ;
  - toute autre erreur donne un 500 générique avec un `requestId`, sans pile d'appels ni
    message interne ;
  - le journal ne contient que `error.name` (`:79`).
- Les erreurs de validation renvoient le chemin et le message `zod` des champs (`:13-16`). C'est
  acceptable : ces informations ne portent que sur le contrat public.
- `/health` ne renvoie que `ok` ou `unavailable`.
- **Faiblesse** : aucun journal de sécurité (M24A-08).

### 4.9 Secrets et variables d'environnement

- `backend/.env` est ignoré par Git (`**/.env`). `.env.example` est suivi, avec des valeurs
  **vides** pour `SESSION_SECRET` et `SESSION_STORE_HMAC_KEY`. Le démarrage échoue tant qu'elles
  ne sont pas renseignées (au moins 32 caractères, `config/env.ts:10-11`).
- En cas de configuration invalide, le message ne cite que les **noms** des clés
  (`env.ts:31-37`).
- Aucun secret réel trouvé dans les fichiers suivis :
  - `tmp-http-events.mts` contient un secret de session littéral ;
  - sa comparaison avec les secrets de `.env`, faite sans les afficher, montre qu'il est
    **différent** : c'est une valeur factice de débogage (voir M24A-02).
- Les sauvegardes M21 sont hors du dépôt (`C:\Users\…\ai-soc-backups\`).

### 4.10 CORS et configuration de production

- **CORS** : aucun middleware ni en-tête CORS dans Express ni dans FastAPI ; aucune occurrence
  de `cors` dans `backend/src`. En développement, le frontend passe par le proxy Vite, sur la
  même origine (`frontend/vite.config.ts:7-14`).
- **Production** :
  - l'API n'écoute que sur 127.0.0.1 (`server.ts:38`) ;
  - la route de test est désactivée (`app.ts:99`) ;
  - le cookie est `secure` (`session.ts:29`).
- **Manques** :
  - `trust proxy` n'est pas configuré (M24A-01, M24A-03) ;
  - la politique de sécurité du contenu (CSP) du frontend dépendra du serveur de fichiers
    statiques : `helmet` ne protège que les réponses de l'API (V-02).

### 4.11 Communication avec le service ML

- **Adresse** : seulement `http://` sur 127.0.0.1, `localhost` ou `[::1]`, sans identifiants,
  chemin, paramètre ni fragment. Elle est validée au démarrage et revalidée dans le client
  (`config/ml-api-url.ts:85-107`, `ml-api.client.ts:31`).
- **Appel** : délai maximal de 5 secondes (`ml-api.client.ts:41`).
- **Réponse** : validée strictement (nom, version et empreinte du modèle, score fini ;
  `analysis.schemas.ts:22-34`). Une réponse invalide donne 503 et rien n'est enregistré.
- **FastAPI** : entrée Pydantic stricte (`extra="forbid"`, `strict=True`, bornes ;
  `api.py:29-39`) et messages d'erreur génériques (`api.py:107-119`, `:140-149`).
- **Faiblesses** (M24A-06) :
  - aucune authentification et aucun contrôle de l'en-tête `Host` ;
  - `/docs` et `/openapi.json` actifs ;
  - artefact `joblib` (format pickle) chargé sans comparaison à une empreinte attendue
    (`predictor.py:44-46`) ;
  - `fetch` suit les redirections et lit la réponse sans limite de taille.

### 4.12 Sécurité générale du backend

- **Ordre des middlewares** (`app.ts:68-107`) : `helmet` → JSON 16 Kio → session → `/health` →
  CSRF → routeurs → 404 → gestionnaire d'erreurs.
- **Concurrence** :
  - mise à jour des alertes protégée par verrou optimiste (`alerts.repository.ts:331-351`) ;
  - création d'utilisateur protégée par l'index unique (`admin.routes.ts:66-72`).
- **Faiblesse** : la liste des alertes peut coûter cher (M24A-07).

## 5. Tableau des constats

| ID | Gravité | Statut | Fichier:ligne | Titre |
|---|---|---|---|---|
| M24A-01 | **P2** | Confirmé (code et comportement par défaut de la bibliothèque) | `backend/src/modules/auth/auth.routes.ts:51-59` ; `imports.routes.ts:28-34` ; `app.ts:66-71` | Limitation des tentatives par IP sans `trust proxy` : un seul compteur pour tous derrière un proxy |
| M24A-02 | P3 | Confirmé | `backend/tmp-http-events.mts:13-31` ; `backend/tmp-inspect-events.mts:6-8` | Scripts de débogage suivis par Git, visant `ai_soc_dev` en dur |
| M24A-03 | P3 | À confirmer en Phase B | `backend/src/middleware/session.ts:29` ; `app.ts:66-71` ; `server.ts:38` | Cookie `secure` en production sans `trust proxy` : connexion impossible derrière un proxy TLS |
| M24A-04 | P3 | Confirmé | `backend/src/modules/auth/auth.routes.ts:87`, `:95` (seules occurrences) | Réponses authentifiées sans `Cache-Control: no-store` |
| M24A-05 | P3 | Confirmé | `backend/src/middleware/session.ts:26`, `:32` ; `admin.routes.ts:16-19` | Aucune durée maximale de session ; pas de changement ni de réinitialisation de mot de passe |
| M24A-06 | P3 | Confirmé | `services/ml-api/src/ai_soc_ml/api.py:101-105` ; `predictor.py:44-46` ; `backend/src/modules/analysis/ml-api.client.ts:37-42`, `:53` | Service ML sans authentification ni contrôle `Host`, docs actives, empreinte non épinglée, redirections suivies |
| M24A-07 | P3 | Confirmé | `backend/src/modules/alerts/alerts.schemas.ts:13-15` ; `alerts.repository.ts:112-121`, `:366-377` | Liste d'alertes coûteuse (`skip` jusqu'à 10 millions, expression régulière non ancrée, comptage à chaque appel) |
| M24A-08 | P3 | Confirmé | `backend/src/shared/http.ts:79` ; `auth.routes.ts:61-92` ; `admin.routes.ts:82-117` | Pas de journal de sécurité (échecs de connexion, changements de rôle et d'état des comptes) |

### Fiches détaillées

#### M24A-01 — P2 — Limitation des tentatives partagée derrière un proxy

- **Problème** : `express-rate-limit` est utilisé avec sa clé par défaut, `req.ip`. Les succès
  sont aussi comptés, car `skipSuccessfulRequests` n'est pas activé. `trust proxy` n'étant pas
  configuré, `req.ip` est l'adresse du proxy. Or :
  - en développement, le frontend passe par le proxy Vite (`frontend/vite.config.ts:8-11`) ;
  - en production, l'API n'écoute que sur 127.0.0.1 (`server.ts:38`), ce qui impose un proxy
    inverse.

  Toutes les connexions partagent donc **un seul compteur** : 8 requêtes par 15 minutes. Les
  imports partagent de même un compteur de 5 par 15 minutes.
- **Scénarios de risque** :
  - un attaquant non authentifié envoie 8 requêtes `/auth/login` avec des identifiants faux :
    plus personne ne peut se connecter pendant 15 minutes ;
  - sans aucun attaquant, 8 connexions légitimes, par exemple pendant une démonstration avec
    plusieurs comptes, produisent le même blocage.
- **Impact** : déni de service de l'authentification. À l'inverse, si l'API est un jour exposée
  directement, la protection contre la force brute ne porte que sur l'IP : rien par compte.
- **Preuve technique** :
  - `auth.routes.ts:51-59` : `rateLimit({ windowMs: 15 min, limit: loginLimit })`, sans
    `keyGenerator` ni `skipSuccessfulRequests` ;
  - aucune occurrence de `trust proxy` dans `backend/src` ;
  - aucun test ne vérifie le 429 de connexion.
- **Recommandation** :
  1. Ne compter que les échecs (`skipSuccessfulRequests: true`).
  2. Utiliser une clé composée de l'IP et de l'email normalisé pour les échecs, avec une limite
     globale plus haute par IP.
  3. Configurer explicitement `trust proxy` (par exemple `'loopback'`) quand l'API est derrière
     un proxy de confiance.
  4. Ajouter des tests du 429 et de l'indépendance des comptes.

#### M24A-02 — P3 — Scripts de débogage suivis par Git

- **Problème** : `backend/tmp-http-events.mts` et `backend/tmp-inspect-events.mts`, présents
  depuis le premier commit, se connectent directement à `mongodb://127.0.0.1:27017`, base
  `ai_soc_dev` (`tmp-http-events.mts:14-16`, `tmp-inspect-events.mts:6-8`). Le premier crée
  aussi une session qui **prend l'identité du premier utilisateur** de la base, sans mot de
  passe (`:17-31`). Son secret de session littéral est factice : il diffère du secret réel.
- **Scénario de risque** : quelqu'un lance un de ces scripts en croyant qu'il est sans danger.
  Les opérations sont des lectures, mais elles visent la base de développement, contrairement à
  la règle du projet (jamais de commande prête à l'emploi sur `ai_soc_dev`). Le motif de
  contournement de l'authentification pourrait aussi être recopié.
- **Impact** : faible. Les scripts ne sont pas compilés (hors de `src/`) ni exposés par l'API.
- **Preuve** : `git log` montre le commit `1192c96` du 10/10/2026.
- **Recommandation** : sur autorisation, les retirer du dépôt ou les déplacer dans un dossier
  d'outils, avec la base passée en argument obligatoire.

#### M24A-03 — P3 (à confirmer) — Production derrière un proxy TLS

- **Problème** : en production, `cookie.secure = true` (`session.ts:29`). `express-session` ne
  pose un cookie `secure` que si `req.secure` est vrai. Derrière un proxy TLS, sans
  `trust proxy`, la connexion vue par Express est en HTTP : `req.secure` est faux et le cookie
  n'est pas envoyé.
- **Scénario** : au déploiement, la connexion « réussit » (réponse 200), mais aucune session
  n'est créée. Le risque est qu'on « corrige » en désactivant `secure`.
- **Impact** : disponibilité, et risque de mauvaise correction. Aucune exposition directe.
- **Recommandation** :
  - `app.set('trust proxy', 'loopback')` en production, avec un proxy qui transmet
    `X-Forwarded-Proto` ;
  - un test vérifiant l'attribut `Secure` ;
  - une procédure de déploiement documentée.

#### M24A-04 — P3 — Mise en cache des réponses authentifiées

- **Problème** : `no-store` n'est posé que sur `/auth/login` et `/auth/me`. Les listes
  d'utilisateurs, d'événements, d'alertes et de prédictions n'ont pas d'en-tête
  `Cache-Control` ; `helmet` n'en ajoute pas.
- **Scénario** : sur un poste partagé, des réponses restent dans le cache du navigateur après la
  déconnexion.
- **Recommandation** : un middleware `Cache-Control: no-store` sur tout `/api/v1`.

#### M24A-05 — P3 — Durée de vie des sessions et des mots de passe

- **Problème** :
  - la session expire après 30 minutes d'**inactivité** (`rolling: true`), mais n'a **aucune
    durée maximale** : une session active peut durer indéfiniment ;
  - il n'existe aucune route de changement de mot de passe ni de réinitialisation par un
    administrateur (`updateUserSchema` n'accepte que `role` et `active`).
- **Scénario** : un mot de passe est compromis. Il ne peut pas être changé ; il faut désactiver
  le compte, puis en créer un autre avec un nouvel email.
- **Recommandation** :
  - une durée absolue de session (par exemple 8 heures) ;
  - un changement de mot de passe par l'utilisateur, en redemandant l'ancien ;
  - une réinitialisation par un administrateur ;
  - l'invalidation des sessions existantes dans ces deux cas.

#### M24A-06 — P3 — Service ML local non authentifié

- **Problème** :
  - FastAPI n'a ni authentification ni contrôle de l'en-tête `Host` ;
  - `/docs` et `/openapi.json` sont actifs (`api.py:101-105`) ;
  - l'artefact `joblib`, au format pickle, est chargé sans comparaison à une empreinte attendue :
    l'empreinte est calculée et affichée, pas épinglée ;
  - côté Express, `fetch` suit les redirections par défaut et `response.json()` lit la réponse
    sans limite de taille (`ml-api.client.ts:37-42`, `:53`).
- **Scénarios** :
  - un autre processus local occupe le port 8000 avant FastAPI et renvoie des scores
    arbitraires : le schéma strict impose le format, pas la validité des valeurs ;
  - une page web malveillante, par rebinding DNS, interroge `/health` et `/predict`. C'est sans
    effet de bord, car aucune donnée n'est écrite.
  - un artefact remplacé sur le disque exécuterait du code au chargement.
- **Impact** : faible tant que la machine est de confiance. L'empreinte enregistrée avec chaque
  prédiction permet de **détecter** un changement d'artefact a posteriori.
- **Recommandation** :
  - comparer l'empreinte calculée à une valeur attendue fournie par la configuration ;
  - désactiver `/docs` hors développement ;
  - ajouter un contrôle de l'hôte (`TrustedHostMiddleware`) ;
  - passer `redirect: 'error'` au `fetch` et plafonner la taille lue ;
  - à terme, un jeton partagé entre Express et FastAPI.

#### M24A-07 — P3 — Liste d'alertes coûteuse

- **Problème** :
  - `page` peut aller jusqu'à 100 000 avec `limit` à 100, soit un `skip` jusqu'à 10 millions ;
  - la recherche utilise une expression régulière non ancrée et insensible à la casse sur
    `title` et `description`, ce qui force un parcours complet de la collection ;
  - un `countDocuments` est exécuté à chaque appel ;
  - tout compte authentifié peut appeler la route, sans limitation de débit.
- **Impact** : charge MongoDB évitable. Le risque est faible pour un prototype.
- **Recommandation** : pagination par curseur (comme pour les événements et les prédictions),
  borne de `page` plus basse, et index texte ou recherche préfixée.

#### M24A-08 — P3 — Absence de journal de sécurité

- **Problème** : ne sont journalisés ni les échecs de connexion, ni les blocages par limitation,
  ni les changements de rôle ou d'état d'un compte. Le gestionnaire d'erreurs ne journalise que
  `error.name`. Les alertes ont un historique, mais pas les comptes.
- **Impact** : une attaque par force brute ou un abus de droits d'administration est difficile
  à détecter et à reconstituer. C'est paradoxal pour un SOC.
- **Recommandation** : un journal d'audit structuré, sans mot de passe, cookie ni corps de
  requête : connexions réussies et échouées (email normalisé, IP), 429, actions
  d'administration avec auteur et cible.

### Points à vérifier (non classés comme vulnérabilités)

| ID | Point | Comment le vérifier |
|---|---|---|
| V-01 | Dépendances npm et Python : 0 vulnérabilité npm en Mission 24 initiale, `pip-audit` jamais exécuté | `npm audit` et `pip-audit`, sur autorisation (ils interrogent un service externe) |
| V-02 | CSP et en-têtes du frontend en production : `helmet` ne couvre que l'API | Définir le serveur de fichiers statiques, puis contrôler les en-têtes |
| V-03 | Comportement réel des limiteurs et du cookie `secure` derrière un proxy (M24A-01, M24A-03) | Essais dynamiques sur base isolée (Phase B) |
| V-04 | Lecture de toutes les ressources par tout compte authentifié | Confirmer que c'est l'exigence fonctionnelle du SOC |

## 6. Éléments correctement sécurisés

- **Mots de passe** : argon2id aux paramètres OWASP ; temps de réponse égalisé par un hachage
  factice ; message d'échec unique ; longueur minimale de 12 caractères pour les comptes créés.
- **Sessions** :
  - régénération à la connexion ;
  - cookie `httpOnly`, `SameSite=Lax`, `Secure` en production ;
  - identifiant stocké sous forme HMAC ;
  - destruction à la déconnexion ;
  - compte relu à chaque requête : désactivation immédiate, rôle toujours à jour.
- **Contrôle d'accès** : chaque route vérifiée ; écritures limitées aux bons rôles ; invariant
  du dernier administrateur, robuste aux demandes simultanées.
- **CSRF** : origine exacte et en-tête dédié sur toutes les méthodes qui modifient des données,
  connexion comprise.
- **Validation des entrées** : schémas `zod` stricts partout ; `ObjectId` validés ; corps JSON
  de 16 Kio au plus.
- **Injection MongoDB** : filtres construits côté serveur, valeurs typées, aucun opérateur
  dangereux, recherche échappée.
- **XSS** : aucun point d'injection HTML ; échappement React ; aucun jeton accessible au
  JavaScript.
- **Imports** : contrôles de taille, format, encodage, structure, débit et concurrence
  empilés ; nettoyage en cas d'échec.
- **Erreurs** : réponses génériques, sans pile d'appels, avec `requestId`.
- **Secrets** : `.env` ignoré, exemple sans valeur, longueur minimale imposée, aucun secret réel
  dans le dépôt.
- **CORS** : aucune ouverture.
- **Exposition réseau** : API et service ML sur le bouclage local ; route de test désactivée en
  production.
- **Service ML** : adresse limitée au bouclage local et revalidée ; délai maximal ; réponse
  validée strictement avec traçabilité de l'empreinte ; entrée Pydantic stricte.

## 7. Limites de l'audit

- **Lecture seule** : aucun constat n'a été reproduit dynamiquement. Les comportements de
  `express-session` et `express-rate-limit` sont déduits de leur configuration et de leur
  comportement par défaut documenté.
- **Dépendances** : non auditées dans cette phase (V-01).
- **Frontend** : seulement les risques XSS, le stockage et le client HTTP. L'audit complet du
  frontend relève de la Mission 23.
- **Infrastructure** : configuration MongoDB, système et déploiement hors périmètre ; aucun
  déploiement de production n'existe encore.
- **Hors périmètre** : scripts de migration M21B, expériences CIC et Phase 2.
- **Méthode** : pas d'outil d'analyse automatique ni de test d'intrusion.

## 8. Recommandations priorisées

| Ordre | Action | Constat | Effort |
|---|---|---|---|
| 1 | Limitation des tentatives : ne compter que les échecs, clé IP + compte, `trust proxy` explicite, tests 429 | M24A-01 | faible |
| 2 | `trust proxy` et test de l'attribut `Secure` pour la production | M24A-03 | faible |
| 3 | `Cache-Control: no-store` sur toute l'API | M24A-04 | très faible |
| 4 | Journal d'audit de sécurité | M24A-08 | moyen |
| 5 | Durée maximale de session, changement et réinitialisation de mot de passe | M24A-05 | moyen |
| 6 | Service ML : empreinte attendue, `/docs` désactivé, `TrustedHost`, `redirect: 'error'`, taille plafonnée | M24A-06 | faible à moyen |
| 7 | Pagination des alertes par curseur et recherche indexée | M24A-07 | moyen |
| 8 | Retirer ou paramétrer les scripts `tmp-*.mts` | M24A-02 | très faible |
| 9 | `npm audit` et `pip-audit` (sur autorisation) | V-01 | très faible |

Chaque correction doit être autorisée et accompagnée d'un test de non-régression (Phase B).

## 9. Verdict global

**Phase A : TERMINÉE.**

| Gravité | Nombre |
|---|---:|
| P0 | 0 |
| P1 | 0 |
| P2 | 1 (M24A-01) |
| P3 | 7 |

En plus, 4 points restent à vérifier.

Pour un prototype académique exécuté en local, le niveau de sécurité de l'application est
**satisfaisant** : les protections essentielles sont en place, effectives et pour la plupart
testées. L'application n'est **pas prête à être exposée en production** tant que M24A-01 et
M24A-03 ne sont pas corrigés, et que les en-têtes du frontend (V-02) ne sont pas définis.

## Vérifications de fin de phase

- **Code et Git** : aucun fichier de code ni de configuration modifié. Le seul fichier créé est
  ce rapport.
- **Bases et services** : aucune connexion MongoDB, aucun service démarré, aucun test exécuté.
- **Secrets** : aucun secret, mot de passe ni jeton recopié ici. Les secrets de `.env` ont
  seulement été comparés au littéral du script de débogage, sans être affichés.
- **ML et données** : modèle ML, données CIC et Phase 2 non touchés.
