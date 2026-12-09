# Mission 24 — Décisions et clôture sécurisée

**Verdict : COMPLETED_WITH_RESERVATIONS**

Les décisions 2 (M22) et 3 (`MONGODB_DB`) sont appliquées et testées. Les décisions 4 (V-02, V-04) et 5 (OpenTelemetry) ont été auditées, sans aucune modification : chaque correction attend une autorisation. La décision 1 (commits) est préparée : cinq commits distincts, contrôlés un par un. Aucun commit, aucun push : HEAD reste `9fff731` et l'index Git est vide.

Réserves :
- V-02, V-04 et la mise à jour d'OpenTelemetry restent ouvertes.
- La concurrence M22 n'a pas pu être reproduite à la demande (voir §2).
- Les en-têtes de sécurité du frontend ne peuvent être vérifiés que dans un navigateur réel.

---

## 1. Ordre de travail suivi

| Étape | Objet | Résultat |
|---|---|---|
| 1 | Audit de V-02 et V-04 | Risques et options présentés, aucune modification |
| 2 | Audit de M22 | Assertion corrigée (test uniquement), garanties conservées |
| 3 | `MONGODB_DB` | Obligatoire en production et en test, 7 tests ajoutés |
| 4 | Audit OpenTelemetry | Versions, compatibilité et risques présentés, aucune mise à jour |
| 5 | Préparation des commits | 5 arbres Git construits et vérifiés, aucun commit créé |

---

## 2. Audit du test M22 (scénario S3, retraits concurrents d'administrateurs)

### Constat

Dans une manche, deux administrateurs modifient simultanément le compte de l'autre (rétrogradation ou désactivation). L'ancien test n'acceptait que 200 ou 409. Un 403 est apparu une fois sur trois exécutions complètes.

### Analyse

`requireAuthentication` relit le compte à chaque requête, puis `requireRole('admin')` contrôle son rôle. Si la modification de A est enregistrée **avant** que la requête de B soit autorisée, B n'est plus administrateur (403) ou n'est plus actif (401). C'est le comportement de sécurité attendu : un compte qui vient d'être rétrogradé ou désactivé ne doit plus agir. L'erreur venait du test, pas de l'application.

### Correction (assertion seulement, aucun code applicatif modifié)

Un 401 ou un 403 n'est accepté que s'il s'explique exactement par l'autre requête :
- l'autre requête a réussi (200) ;
- son opération correspond : 401 si elle désactivait le compte, 403 si elle le rétrogradait.

Les contrôles existants sont conservés, voire renforcés :
- aucune erreur 5xx ;
- jamais zéro administrateur actif ;
- au plus un 200 par manche (nouveau).

Un 401 ou 403 inexpliqué, ou deux succès simultanés, font toujours échouer le test. Les erreurs intermittentes ne sont donc pas masquées.

### Sonde

Sonde temporaire, supprimée ensuite : 240 manches sous la charge de quatre processus.

| Statuts | Manches |
|---|---|
| `[409,409]` | 216 |
| `[200,409]` | 20 |
| `[409,200]` | 4 |
| 401 ou 403 | aucune |

La course qui produit 401 ou 403 est rare. Elle n'a été observée qu'une fois, en exécution complète. La nouvelle assertion a été lue et raisonnée, mais pas déclenchée sur ce cas précis (**réserve**).

---

## 3. `MONGODB_DB` obligatoire hors développement

### Modification (`backend/src/config/env.ts`)

- Le schéma n'a plus de valeur par défaut : `z.string().trim().min(1).max(63).optional()`.
- **Production** : `MONGODB_DB` est ajoutée à la liste des variables obligatoires, avant `AI_SOC_TRUST_PROXY=loopback` et `AI_SOC_ML_SHARED_SECRET`. Le démarrage est refusé sans elle.
- **Test** : aucun repli (`Configuration invalide. Obligatoire hors développement : MONGODB_DB`). Une suite ne peut jamais atteindre `ai_soc_dev` par défaut.
- **Développement uniquement** : repli sur `DEVELOPMENT_DEFAULT_DATABASE = 'ai_soc_dev'`.
- `backend/.env.example` reçoit un commentaire explicatif. La valeur d'exemple est inchangée.

### Tests

Nouveau fichier `backend/test/m24-mongodb-db-config.test.ts`, 7 tests.

Configuration :
- repli en développement, valeur explicite respectée ;
- refus en production, sans recopier aucun secret dans le message ;
- message listant toutes les variables manquantes ;
- refus en test ;
- valeur vide, blanche ou de plus de 63 caractères refusée.

Démarrage réel de `src/server.ts` en production et en test sans `MONGODB_DB` :
- sortie avec le code 1 et `MONGODB_DB` dans le message ;
- ni « API démarrée » ni secret dans la sortie.

Le démarrage est protégé : `.env` vide (`DOTENV_CONFIG_PATH`), `MONGODB_URI` sur le port local fermé `127.0.0.1:9`, aucun serveur laissé actif. Mesure manuelle : arrêt en 1 457 ms.

Un test du Lot 1 a dû être adapté : `m24c.auth-proxy.test.ts`, cas « configuration de production valide ». Il fournit désormais `MONGODB_DB: 'ai_soc_prod'`. Ses autres assertions sont inchangées.

---

## 4. Audit V-02 — En-têtes de sécurité du frontend en production

### Constat

- Le dépôt ne contient aucune configuration de serveur de production pour le frontend : Vite sert le développement, `dist/` est ignoré par Git.
- En production, la page n'aurait donc ni `Content-Security-Policy`, ni `frame-ancestors`/`X-Frame-Options`, ni HSTS, ni `X-Content-Type-Options`, ni `Referrer-Policy`.
- L'API Express a déjà ces en-têtes (helmet), mais elle ne sert pas les pages.
- Lecture seule du build existant `dist/` (5 décembre) :
  - aucun script en ligne, aucune origine externe ;
  - aucun `eval`, `new Function` ni style injecté ;
  - React applique ses styles par le CSSOM.

  Une CSP stricte (`default-src 'self'`, sans `unsafe-inline`) est donc réaliste.

### Risques et scénarios

| Risque | Scénario | Gravité actuelle |
|---|---|---|
| XSS sans CSP | Une injection future (dépendance compromise, rendu HTML ajouté plus tard) s'exécuterait sans aucune barrière, avec la session de l'analyste | Moyenne : React échappe le texte, aucun `dangerouslySetInnerHTML` |
| Clickjacking | Un site piège affiche AI-SOC dans une iframe invisible et fait cliquer « Résoudre » sur une alerte | Faible : le cookie `SameSite=Lax` n'est pas envoyé dans une iframe d'un autre site. Ne couvre pas un attaquant du même site |
| Absence de HSTS | Un premier accès en HTTP sur un réseau hostile peut être intercepté avant la redirection HTTPS | Dépend du proxy |
| Absence de `nosniff`/`Referrer-Policy` | Interprétation d'un fichier dans un autre type ; fuite de l'URL (identifiant d'alerte) vers un site externe | Faible |

### Corrections proposées (à choisir)

- **A (recommandée)** : configuration de référence du proxy HTTPS (Caddy ou Nginx) dans `docs/` ou `deploy/`, avec :
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'` ;
  - HSTS, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`.

  Cohérent avec `AI_SOC_TRUST_PROXY=loopback`. Aucun code applicatif modifié.
- **B** : Express sert aussi le build statique, avec helmet et une CSP dédiée. Une seule origine, mais cela change l'architecture.
- **C** : CSP en `<meta>` injectée au build. Ne couvre ni `frame-ancestors` ni HSTS ; complément seulement.

Limite : la vérification finale (console CSP, iframe bloquée) exige un navigateur réel. Les tests unitaires ne la remplacent pas.

---

## 5. Audit V-04 — Autorisations sur les alertes, événements et prédictions

### Constat

| Opération | Rôles autorisés |
|---|---|
| Lecture : alertes, événements, prédictions, imports, tableau de bord, liste des assignables | tous les rôles connectés (`viewer`, `analyst`, `admin`) |
| Statut, assignation, commentaire, réouverture d'une alerte | `admin`, `analyst` |
| Import et analyse | `admin`, `analyst` |
| Suppression d'une prédiction | `admin` |
| `/admin/*` | `admin` |

- Toutes les écritures sont protégées par rôle. Aucune réponse n'expose de hachage de mot de passe ; les messages d'erreur d'import sont des textes fixes.
- **Il n'y a pas de contrôle de propriété** : un analyste peut résoudre, réassigner ou rouvrir une alerte assignée à un autre analyste.
- L'historique de l'alerte enregistre l'auteur de chaque changement, mais le journal de sécurité (Lot 2) ne couvre pas le cycle de vie des alertes.

### Scénarios

1. Un compte analyste compromis passe en « faux positif » les alertes qui révèlent l'attaque en cours. L'historique garde la trace, mais aucun signal n'apparaît dans le journal de sécurité.
2. Un analyste réassigne massivement les alertes d'un collègue. C'est une perturbation, pas une fuite.
3. Un `viewer` lit toutes les données du SOC. C'est conforme au rôle « consultation », mais à confirmer s'il existe des données à restreindre.

### Corrections proposées (à choisir)

- **A** : accepter le modèle collaboratif d'un SOC, sans changement de droits. À documenter comme décision.
- **B** : seul l'assigné ou un administrateur change le statut d'une alerte assignée ; une alerte non assignée reste modifiable par tout analyste. Cela change le comportement : tests et interface à adapter.
- **C (recommandée, compatible avec A ou B)** : journaliser `alerts.status_changed`, `alerts.reassigned` et `alerts.reopened` dans le journal de sécurité. Aucun changement de droits.

---

## 6. Audit OpenTelemetry (`opentelemetry-api`)

| Environnement | Python | `opentelemetry-api` | FastAPI | SDK OTel | Exposition |
|---|---|---|---|---|---|
| `.venv` racine (expérimental) | 3.14.7 | **1.45.1** (vulnérable : GHSA-mf5v-w3w3-f6cg, corrigé en 1.45.2) | 0.143.0 (exige `>=1.44.0`) | absent | Non atteignable par défaut |
| `services/ml-api/.venv` (service) | — | 1.45.3 (corrigée) | 0.165.0 | absent | Corrigé |
| `services/ml-api/.venv-wsl` (**découvert**, ignoré par Git, daté du 4 octobre, Python 3.12) | 3.12 | **1.45.0** | 0.142.2 | absent | Probablement concerné ; plage affectée non confirmée |

Points d'analyse :
- La télémétrie native de FastAPI 0.143 n'appelle `propagate.extract` (`_asgi.py:299`) que si `NativeTelemetry.enabled()` est vrai, ce qui exige un fournisseur configuré.
- Aucun SDK ni aucun autre paquet `opentelemetry-*` n'est installé : le code vulnérable n'est pas atteint par défaut.
- `opentelemetry-api` ne dépend que de `typing-extensions>=4.5.0` (4.16.0 installée).

**Recommandation :**
- **`.venv` racine** : passer à `opentelemetry-api==1.45.3`. C'est un correctif de même mineure, compatible avec `fastapi>=1.44.0`, et la seule dépendance est déjà satisfaite.
  - Risque de compatibilité très faible.
  - L'opération exige un accès à PyPI et change l'empreinte de cet environnement (`cb0c1552aa66`).
  - Le paquet `ai-soc-ml` y est installé en mode éditable avec `uvicorn` 0.54.0, sans incidence.
- **`.venv-wsl`** : soit la même mise à jour, soit la suppression de cet environnement s'il n'est plus utilisé.

Les deux opérations attendent votre décision. Aucun environnement Python n'a été modifié.

---

## 7. Préparation des commits (aucun commit créé)

Méthode :
- les arbres ont été construits dans un index Git **temporaire** (`GIT_INDEX_FILE`), sans référence ni commit ;
- les fichiers communs à plusieurs lots ont été reconstitués à l'état exact de chaque lot, en inversant les remplacements des lots suivants ;
- chaque arbre intermédiaire a été extrait puis testé isolément.

| Commit | Contenu | Fichiers |
|---|---|---|
| C0 | Audits M24 (`docs/m24-audit-dependances.md`, `m24-audit-securite-phase-a.md`, `m24-audit-securite-phase-b.md`) | 3 |
| C1 | Lot 1 : M24A-01, 03, 06 (proxy et force brute, HTTPS, authentification Express ↔ FastAPI) | 14 |
| C2 | Lot 2 : M24A-04, 05, 08 (no-store, sessions et mots de passe, journal de sécurité) | 21 |
| C3 | Lot 3 : M24A-07, 02 (limites des alertes, suppression des scripts `tmp-*.mts`) | 14 (2 suppressions) |
| C4 | Clôture : `MONGODB_DB`, test M22, ce rapport | 6 |

Messages proposés (chacun se termine par `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`) :
- C0 `docs: audits de sécurité et des dépendances (Mission 24)`
- C1 `fix(security): proxy de confiance, force brute, HTTPS et authentification ML (Mission 24C, lot 1)`
- C2 `fix(security): cache, sessions, mots de passe et journal de sécurité (Mission 24C, lot 2)`
- C3 `fix(security): limites de la liste des alertes et suppression des scripts temporaires (Mission 24C, lot 3)`
- C4 `fix(config): MONGODB_DB obligatoire hors développement et assertion M22 (Mission 24, clôture)`

Restent **hors commits** :
- les modifications CIC préexistantes : 4 fichiers `experiments/cic_ids2017/*.py` et `test_cic_ids2017.py` ;
- `test_phase2_candidates.py`, `phase2_candidates`, `services/ml-api/docs` et `services/ml-api/experiments` ;
- `MISSION10..14*.md`.

Procédure prévue, après autorisation, pour chaque `Ck` dans l'ordre :
1. Vérifier que HEAD et l'index sont dans l'état attendu.
2. `git apply --cached --check Ck.patch`, puis `git apply --cached Ck.patch`.
3. `git diff --cached --stat`.
4. `git commit`.

Jamais `git add -A` ni `git add .`.

### Revue des différences

Les 58 fichiers des 5 commits ont été relus intégralement :
- aucun secret, clé, jeton, URI avec identifiants, adresse personnelle ou chemin temporaire ;
- aucun `debugger`, `.only` ni journal de débogage (le seul `console.log` est la commande documentée de génération de secret) ;
- aucune commande prête à l'emploi visant `ai_soc_dev` ;
- aucune modification du modèle, de son seuil, de son contrat, de CIC ou de Phase 2.

---

## 8. Vérifications

| Contrôle | Résultat |
|---|---|
| Backend `tsc` et lint | OK |
| Backend, suite par défaut | 313 réussis, 101 ignorés (sans MongoDB/E2E) |
| Backend complet (MongoDB isolé, E2E, FastAPI sans secret) | 411/411, deux exécutions |
| Frontend | 54/54 |
| Arbres intermédiaires | C1 : 276 (352 avec MongoDB), frontend 47, Python 52 ; C2 : 295 (376), frontend 52 ; C3 : 306 (390), frontend 54 ; `tsc` et lint OK pour chacun |
| Bases de test | Toutes isolées (`ai_soc_m21b_*`) et supprimées ; aucune base existante modifiée |

Intégrité (relevée en fin de mission, voir le message de clôture) : HEAD `9fff731`, empreinte du modèle `ab92edd7…7a80`, différences CIC inchangées, `datasets/` et `experiments` inchangés, empreintes des deux environnements Python inchangées, instantané MongoDB identique.

---

## 9. Décisions attendues

1. **Commits C0 à C4** : autorisation de les créer (sans push), messages à valider.
2. **V-02** : option A, B ou C.
3. **V-04** : option A ou B, avec ou sans C.
4. **OpenTelemetry** : mise à jour du `.venv` racine vers 1.45.3 ; mise à jour ou suppression de `.venv-wsl`.
