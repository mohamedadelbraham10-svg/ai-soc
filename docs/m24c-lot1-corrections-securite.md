# Mission 24C — Lot 1 : corrections prioritaires de sécurité

**Verdict : COMPLETED_WITH_RESERVATIONS**

Les trois problèmes confirmés en Mission 24B sont corrigés :

| Constat | Sujet |
|---|---|
| **M24A-01** | Limitation des tentatives |
| **M24A-03** | Proxy HTTPS et cookies |
| **M24A-06** | Échanges Express ↔ FastAPI |

Chaque scénario vulnérable de la 24B est rejoué par un test versionné et désormais refusé. Les
fonctionnalités existantes passent toutes :

- 366 tests backend (MongoDB et E2E compris) ;
- 52 tests Python hors CIC.

Les réserves (§8) portent sur des limites assumées pour un prototype, pas sur des défauts
connus.

Travail du 7 au 8 décembre 2026, sur HEAD `9fff731`. Aucun commit, aucune migration, aucune
modification du modèle, du seuil, du contrat `ai-soc-flow-v1`, des données CIC ni de la
Phase 2. Les Lots 2 et 3 ne sont pas commencés.

---

## 1. Problèmes traités

| ID | Problème confirmé en 24B | Correction |
|---|---|---|
| M24A-01 | Limiteurs par IP, succès comptés : 8 connexions bloquaient tout le monde ; 5 imports bloquaient tous les comptes ; aucune protection par compte | Seuls les **échecs** comptent ; limiteur **par IP** (20 échecs / 15 min) **et par compte** (5 échecs / 15 min) ; imports limités **par compte** |
| M24A-03 | En production derrière un proxy TLS : connexion à 200 sans cookie, `/auth/me` à 401, sessions orphelines | `trust proxy` **explicite** (`false` ou `loopback`) ; démarrage en production refusé sans `loopback` ; connexion hors HTTPS refusée **avant** de créer une session |
| M24A-06 | Express acceptait un service usurpé, suivait les redirections et lisait 32 Mio sans limite ; `/docs` exposé | Signature HMAC mutuelle (secret partagé) ; redirections refusées ; 16 Kio maximum ; valeurs vérifiées ; empreinte du modèle attendue (facultative) ; documentation désactivée par défaut |

## 2. Fichiers modifiés

### Fichiers existants modifiés

| Fichier | Changement |
|---|---|
| `backend/src/modules/auth/auth.routes.ts` | Deux limiteurs ne comptant que les échecs (IP et compte) ; refus `HTTPS_REQUIRED` en production hors HTTPS ; constantes exportées |
| `backend/src/modules/imports/imports.routes.ts` | Clé du limiteur : identifiant du compte |
| `backend/src/config/env.ts` | Variables `AI_SOC_TRUST_PROXY`, `AI_SOC_ML_SHARED_SECRET`, `AI_SOC_ML_MODEL_SHA256` ; contrôles de production |
| `backend/src/app.ts` | `trust proxy` toujours réglé explicitement ; options transmises au client ML ; paramètre `accountLoginLimit` |
| `backend/src/modules/analysis/ml-api.client.ts` | Signature HMAC, `redirect: 'error'`, lecture plafonnée, empreinte attendue, délai de 5 s conservé |
| `backend/src/modules/analysis/analysis.schemas.ts` | Valeurs vérifiées : score dans [0, 1], seuil dans ]0, 1[, `anomaly` égal à `score > seuil` |
| `backend/.env.example` | Variables documentées (aucune valeur secrète) |
| `services/ml-api/src/ai_soc_ml/api.py` | Vérification HMAC des appels (sauf `GET /health`), signature des réponses, documentation désactivée par défaut |

### Fichiers ajoutés (tests)

- `backend/test/m24c.auth-proxy.test.ts` (19 tests) ;
- `backend/test/m24c.ml-client.test.ts` (25 tests) ;
- `backend/test/m24c.ml-security.mongodb.integration.test.ts` (6 tests) ;
- `backend/test/m24c.ml-auth.e2e.integration.test.ts` (3 tests) ;
- `services/ml-api/tests/test_api_security.py` (18 tests).

**Aucun test existant n'a été modifié.** Le contrat d'entrée `ai-soc-flow-v1` et le corps des
réponses FastAPI sont inchangés : l'authentification passe uniquement par des en-têtes.

## 3. Corrections réalisées

### Lot A — Limitation des tentatives (M24A-01)

**Connexion.** Chaîne de traitement :
`requireSecureLogin` → limiteur IP → validation → limiteur compte → contrôle du mot de passe.

- `skipSuccessfulRequests: true` sur les deux limiteurs : une connexion réussie est décomptée et
  ne pénalise personne.
- **Limiteur par IP** : sa clé est `req.ip`, qui ne suit `X-Forwarded-For` que si
  `AI_SOC_TRUST_PROXY=loopback`. Un client ne peut pas choisir son adresse.
- **Limiteur par compte** : sa clé est le SHA-256 de l'email normalisé ; l'adresse n'est pas
  gardée en mémoire. Il ne dépend pas de l'existence du compte : un compte inexistant obtient
  exactement les mêmes réponses et les mêmes blocages, sans révéler s'il existe.
- Pendant le blocage d'un compte, **même le bon mot de passe est refusé**. Sinon, l'attaque par
  force brute continuerait.
- Les deux limiteurs renvoient la même réponse : `429 LOGIN_RATE_LIMITED`.

**Imports** : 5 imports par 15 minutes **par compte**. La règle d'un seul import simultané par
compte est conservée. Un analyste ne peut plus bloquer les autres.

### Lot B — Proxy HTTPS et sessions (M24A-03)

- `app.set('trust proxy', 'loopback' | false)` est **toujours** réglé. Seules deux valeurs sont
  acceptées. Comme l'API n'écoute que sur 127.0.0.1, un proxy de confiance est forcément
  local ; `true`, un nombre, une liste ou `uniquelocal` sont refusés au démarrage.
- **Production** : le démarrage échoue sans `AI_SOC_TRUST_PROXY=loopback` et sans
  `AI_SOC_ML_SHARED_SECRET`. Le message cite les noms des variables, jamais leurs valeurs.
- **Connexion en production** : si `req.secure` est faux (pas de HTTPS, ou proxy non déclaré de
  confiance), la réponse est `403 HTTPS_REQUIRED`, **avant** toute régénération de session. Il
  n'y a plus de session orpheline ni de « 200 sans cookie ».
- **Cookie** inchangé : `HttpOnly`, `SameSite=Lax`, `Secure` en production.

### Lot C — Communication Express / FastAPI (M24A-06)

**Authentification interne par HMAC-SHA256.** Facultative en développement, obligatoire en
production.

- **Requête** : en-têtes `X-AI-SOC-Timestamp`, `X-AI-SOC-Nonce` (128 bits aléatoires) et
  `X-AI-SOC-Signature`. La signature est
  `HMAC(secret, "ai-soc-ml-request\n" + horodatage + "\n" + nonce + "\n" + corps)`.
  FastAPI la vérifie en temps constant, avec un écart d'horloge de ±60 s au plus.
- **Réponse** : FastAPI la signe avec
  `HMAC(secret, "ai-soc-ml-response\n" + nonce + "\n" + statut + "\n" + corps)`. Express la
  vérifie sur les octets reçus, avant l'analyse JSON.
- **Pourquoi ce choix** : le secret **ne circule jamais**. Un simple jeton porteur aurait été
  envoyé au service usurpé, qui aurait pu répondre à sa guise. Ici, un faux service ne peut ni
  signer une réponse, ni rejouer une réponse authentique, puisque le nonce change à chaque
  appel.
- **Coût** : environ 40 lignes de chaque côté, aucune dépendance ajoutée, aucun stockage d'état.
- **Interopérabilité** : des vecteurs de référence identiques sont vérifiés dans les tests
  TypeScript et Python.
- **Configuration incohérente** : si un seul des deux côtés a le secret, l'analyse échoue en
  `503` et rien n'est enregistré.

**Autres protections côté Express :**

- `redirect: 'error'` : aucune redirection n'est suivie ;
- lecture plafonnée à **16 Kio**, que la taille soit annoncée par `Content-Length` ou non (lecture
  interrompue en cours de flux) ;
- délai global de **5 s** conservé, couvrant aussi la lecture du corps ;
- validation des valeurs, fondée sur `predictor.py` :
  - score dans [0, 1] (le score Isolation Forest est dans ]0, 1]) ;
  - seuil dans ]0, 1[ ;
  - `anomaly` égal à `score > seuil` ;
- empreinte attendue `AI_SOC_ML_MODEL_SHA256` : si elle est définie, toute autre empreinte est
  refusée. Le mécanisme de traçabilité de la 25B est inchangé.

**FastAPI** : `/docs`, `/redoc` et `/openapi.json` sont **désactivés par défaut**, et ne sont
réactivés qu'avec `AI_SOC_ML_ENABLE_DOCS=1`. Avec un secret, tout appel autre que
`GET /health` exige une signature.

## 4. Tests exécutés et résultats

### Synthèse

| Exécution | Résultat |
|---|---|
| `npx tsc --noEmit` (sources, puis tests) | 0 erreur |
| `npm run lint` | 0 erreur |
| Backend, exécution par défaut (sans base) | 20 fichiers réussis, 14 ignorés ; **276 réussis**, 93 ignorés |
| Backend complet, MongoDB + E2E, FastAPI réel **sans secret** | **33 fichiers, 366 tests réussis** ; 1 fichier ignoré, l'interopérabilité, qui demande un secret |
| `m24c.ml-security.mongodb.integration` (base isolée `ai_soc_m21b_m24c_ml_t_…`) | 6/6 |
| `m24c.ml-auth.e2e`, FastAPI réel **avec secret** | 3/3, sur deux passes |
| Python : `test_api`, `test_api_security`, `test_baseline`, `test_preprocessing` | **52 réussis** (11 sous-tests) |

Les 316 tests existants sont tous inclus dans les 366. Les tests Python `test_cic_ids2017` et
`test_phase2_candidates` n'ont **pas** été lancés, pour ne pas exécuter la Phase 2.

### Correspondance avec les tests obligatoires

| Exigence | Test | Résultat |
|---|---|---|
| 1. Huit connexions réussies ne bloquent pas les suivantes | 12 connexions réussies d'`admin`, puis `analyst` | 200 partout |
| 2. Les échecs d'une IP ne bloquent pas les autres | 20 échecs depuis 198.51.100.1, puis la même IP et une autre IP | même IP : 429 ; autre IP : 200 |
| 3. Un compte ciblé est protégé | 5 mauvais mots de passe depuis 5 IP, puis le bon mot de passe depuis une 6ᵉ IP | 429 ; les autres comptes depuis la même IP : 200 |
| 4. Connexion derrière un proxy HTTPS fonctionnelle | Production, `loopback`, `X-Forwarded-Proto: https` | 200, cookie `HttpOnly; Secure; SameSite=Lax`, `/auth/me` : 200 |
| 5. Redirection ML refusée | 301, 302, 307 et 308 vers une autre origine | refusées, cible jamais appelée |
| 6. Réponse ML trop volumineuse refusée | taille annoncée > 16 Kio ; flux de 32 Mio sans taille annoncée | refusées ; lecture arrêtée avant 8 Mio |
| 7. Délai global de 5 s | constante à 5 000 ms ; service muet ; corps au compte-gouttes | rejet entre 4,9 et 6,5 s ; le délai couvre la lecture |
| 8. Réponse ML invalide : ni prédiction ni alerte | base isolée, 5 scénarios (usurpation, autre secret, redirection, taille, décision incohérente) | 503, 0 prédiction, 0 alerte, réservation `failed` sans résultat publié |

### Autres vérifications couvertes

- **Compte inexistant** : statuts et corps de réponse **identiques** à ceux d'un compte réel
  (`[401 ×5, 429]`).
- **`X-Forwarded-For` falsifié** sans proxy de confiance : il ne contourne pas le limiteur.
- **Production sans HTTPS**, ou avec un `X-Forwarded-Proto` non fiable : `403`, aucun cookie,
  **0 session** en magasin.
- **Développement** : cookie sans `Secure`, session fonctionnelle.
- **Configuration** : valeurs refusées pour `AI_SOC_TRUST_PROXY` ; secret trop court refusé sans
  que sa valeur soit recopiée ; empreinte attendue validée.
- **HMAC** :
  - le secret n'apparaît ni dans les en-têtes ni dans le corps envoyés ;
  - le rejeu d'une réponse authentique est refusé ;
  - un corps modifié est refusé (côté Python) ;
  - une réponse 422 reste conforme et signée.
- **Valeurs** : 7 incohérences refusées (score hors bornes, seuil égal à 0 ou à 1, décision
  contraire au seuil, égalité) ; un score égal à 1 est accepté.

### Incident de test, déclaré

À la première exécution avec secret, le test « la documentation n'est pas exposée » attendait
**404**, mais FastAPI répondait **401** : avec un secret, l'authentification passe avant le
routage.

Le comportement est correct : la documentation est inaccessible dans les deux cas. **Seule
l'attente de ce nouveau test** a été corrigée : 401 ou 404, et jamais de contenu OpenAPI. Le
code n'a pas été modifié pour faire passer ce test. Les deux autres tests de la suite étaient
déjà réussis.

## 5. Reproductions avant / après (scénarios de la Mission 24B)

| Scénario 24B | Avant (24B) | Après (24C) |
|---|---|---|
| A1 : 8 connexions réussies, puis un autre compte | `429` | `200` |
| A2 : 8 échecs depuis 8 clients derrière le proxy, puis un 9ᵉ client | `429` | 9ᵉ client : `200` (l'IP fautive est seule bloquée, après 20 échecs) |
| A3 : force brute répartie sur 8 IP contre un compte | aucun blocage, bon mot de passe accepté | blocage du **compte** après 5 échecs, toutes IP confondues |
| A4 : 5 imports, puis un autre compte | `429` | autre compte non bloqué |
| B2/B3 : production derrière un proxy TLS, ou en HTTP direct | `200` sans cookie, session orpheline | proxy déclaré : `200` avec cookie `Secure` et session valide ; sinon `403 HTTPS_REQUIRED`, aucune session |
| D1 : faux service au format valide | `201`, empreinte `ffff…` enregistrée | `503`, rien d'enregistré |
| D2 : redirection 307 vers une autre origine | suivie, `201` | refusée, cible jamais appelée |
| D3 : réponse de 32 Mio | lue en entier (+97 Mio de mémoire), `201` | refusée, lecture interrompue tôt |
| FastAPI : `/docs`, `/openapi.json` | `200` | `404` sans secret, `401` avec secret |
| FastAPI : `/predict` sans authentification, `Host` étranger | `200` | avec secret : `401` (cela neutralise aussi l'appel par rebinding DNS) |

## 6. Variables d'environnement

| Variable | Où | Développement | Production |
|---|---|---|---|
| `AI_SOC_TRUST_PROXY` | Express | `false` (par défaut) : `X-Forwarded-*` ignorés | **`loopback` obligatoire** : le proxy HTTPS local doit transmettre `X-Forwarded-Proto: https` et **réécrire** `X-Forwarded-For` |
| `AI_SOC_ML_SHARED_SECRET` | Express **et** FastAPI, même valeur | facultatif : sans lui, `/predict` reste ouvert en local, comme avant | **obligatoire** côté Express (sinon démarrage refusé), à définir aussi côté FastAPI ; au moins 32 caractères, aléatoire |
| `AI_SOC_ML_MODEL_SHA256` | Express | facultatif | recommandé : empreinte du `.joblib` déployé |
| `AI_SOC_ML_ENABLE_DOCS` | FastAPI | `1` pour consulter `/docs` en local | ne pas définir |

**Notes d'exploitation :**

- Le fichier `backend/.env` local n'a **pas** été modifié. Sans ces variables, le
  fonctionnement de développement est **identique** à avant (vérifié : 366/366 avec FastAPI sans
  secret).
- Un secret se génère par exemple avec `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
  Il ne doit jamais être versionné.
- En développement, le frontend passe par le proxy Vite : toutes les requêtes viennent de
  127.0.0.1. Le limiteur par IP est alors commun à la machine locale, mais seuls les **échecs**
  comptent (20 par 15 minutes), et le limiteur par compte reste individuel.

## 7. Vérifications Git et éléments préservés

| Vérification | Résultat |
|---|---|
| HEAD | `9fff731`, inchangé ; **aucun commit** |
| Index | vide |
| `git status` | seuls changements : les 8 fichiers modifiés et les 5 fichiers de test ajoutés (§2), plus ce rapport |
| Modifications CIC préexistantes | empreinte du diff des 5 fichiers CIC inchangée (`6ae4db76…`) |
| Fichiers non suivis préexistants | tous présents (comparaison ligne à ligne du `git status`) |
| Modèle `.joblib` | inchangé (`ab92edd7…7a80`) |
| Données CIC et Phase 2 | empreinte des 8 888 fichiers inchangée (`e5d6d5cb…`) |
| `.venv` d'expérimentation à la racine, `.venv` du service ML | listes de paquets identiques ; rien d'installé |
| Bases MongoDB | instantané (lecture seule) avant = après = `37ffbd225df72ffdd1bb8371adab761f96772fde06c82bfc527c5f22286074b7` ; 0 base temporaire restante |
| Services | FastAPI lancé deux fois pour les tests (sans secret, puis avec), arrêté à chaque fois ; ports 3000 et 8000 libres ; aucun `uvicorn` restant |
| Secret de test | aléatoire, stocké dans le dossier temporaire de la session, jamais affiché, **supprimé** après usage |

## 8. Réserves

1. **Limiteurs en mémoire.** Les compteurs vivent dans le processus Express. C'est suffisant pour
   l'unique instance du prototype, mais il faudrait un magasin partagé (Redis, MongoDB) si
   plusieurs instances étaient déployées. Un redémarrage remet aussi les compteurs à zéro.
2. **Blocage volontaire d'un compte.** Le limiteur par compte permet à un tiers de bloquer un
   compte pendant 15 minutes, avec 5 échecs. C'est le compromis classique contre la force
   brute répartie ; il est borné dans le temps et n'empêche pas les autres comptes de se
   connecter. Une alternative (délai progressif, CAPTCHA) dépasse le Lot 1.
3. **Développement sans secret.** Sans `AI_SOC_ML_SHARED_SECRET`, le comportement local est
   celui d'avant : un service usurpé sur le port 8000 serait accepté. La production impose le
   secret ; le développement le laisse facultatif pour ne pas casser l'usage local (exigence du
   lot).
4. **`/health` reste public et sans contrôle de `Host`.** Il n'expose que l'état du service et
   l'empreinte du modèle, déjà publique dans la documentation. Un contrôle `Host`
   (`TrustedHostMiddleware`) aurait imposé de réécrire tous les tests existants, qui utilisent
   l'hôte `testserver`. Il n'est pas nécessaire tant que `/predict` est signé.
5. **Pas de proxy réel testé.** Le proxy HTTPS est simulé par des en-têtes `X-Forwarded-*` sur
   une connexion de bouclage, comme en 24B. Le réglage du proxy réel (Nginx ou Caddy :
   réécriture de `X-Forwarded-For`) relève du déploiement et devra être vérifié à ce moment-là.
6. **Rejeu côté FastAPI.** Une requête signée peut être rejouée vers FastAPI pendant 60 s, car il
   n'y a pas de cache de nonces. C'est sans conséquence : `/predict` n'a aucun effet de bord. En
   revanche, le rejeu d'une **réponse** est bien refusé par Express.

## 9. Arrêt

Le Lot 1 est terminé. Les Lots 2 et 3 ne sont pas commencés, et aucun commit n'a été créé.
J'attends une nouvelle autorisation.
