# Mission 24 — Exécution des décisions de clôture

**Verdict : COMPLETED_WITH_RESERVATIONS**

Les quatre opérations autorisées (A à D) sont faites et vérifiées. Aucun push.

Les modifications V-02 et V-04 ne sont **pas commitées** : aucun commit supplémentaire n'était autorisé. Les réserves sont listées au §7.

---

## 1. A — Commits créés (branche `main`, non poussée)

Pour chaque commit :
1. index vide vérifié ;
2. `git apply --cached --check`, puis `git apply --cached` du correctif préparé ;
3. arbre de l'index (`git write-tree`) comparé à l'arbre préparé : **identique pour les cinq** ;
4. `git commit`.

Aucun autre fichier n'a été ajouté.

| Commit | Identifiant | Arbre | Fichiers |
|---|---|---|---|
| C0 `docs: audits de sécurité et des dépendances (Mission 24)` | `308fd84908b947b1e437c4b5deb30a84f95a0523` | `060f40bf` | 3 |
| C1 `fix(security): … (Mission 24C, lot 1)` | `e11f62c58849ec5b3edc61c8be8fbca3c27f5e74` | `108a2552` | 14 |
| C2 `fix(security): … (Mission 24C, lot 2)` | `8a209fa10836a13f6054a997d2e6afd8801098c1` | `894546dd` | 21 |
| C3 `fix(security): … (Mission 24C, lot 3)` | `8e5aa28dddb4f5af45430abbfeffe3631a5388a4` | `76f47e88` | 14 |
| C4 `fix(config): … (Mission 24, clôture)` | `0609d5e985d7e15e4f611fc244c022454ff4bcca` | `368bb3fd` | 6 |

`main` a 12 commits d'avance sur `origin/main` (7 antérieurs, 5 nouveaux) ; aucun push. Restent hors commits, comme prévu :
- les modifications CIC préexistantes ;
- Phase 2 ;
- `services/ml-api/docs` et `services/ml-api/experiments` ;
- `MISSION10..14*.md` ;
- les travaux V-02 et V-04 ci-dessous.

---

## 2. B — V-02 : configuration de référence du proxy HTTPS

### Fichiers créés

| Fichier | Contenu |
|---|---|
| `deploy/nginx/ai-soc.conf` | Redirection HTTP → HTTPS ; TLS 1.2/1.3 ; frontend (cache long pour `/assets/`, `no-cache` pour la page) ; `/api/` vers `127.0.0.1:3000` |
| `deploy/nginx/security-headers.conf` | Source unique des en-têtes, incluse dans chaque `location` du frontend |
| `deploy/validation/browser-check.mjs` | Validation dans un vrai navigateur, par le protocole DevTools, sans dépendance |
| `deploy/README.md` | Procédure : validation automatique, puis contrôle manuel sur le déploiement HTTPS réel |

Détails de `ai-soc.conf` :
- `X-Forwarded-For` est **remplacé** par l'adresse vue par nginx, `X-Forwarded-Proto` est transmis ;
- taille des requêtes limitée à 1 Mio, 26 Mio pour les imports.

### En-têtes

| En-tête | Valeur |
|---|---|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` (aucune exception `unsafe-*`) |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` (sans `preload`) |
| Clickjacking | `frame-ancestors 'none'` et `X-Frame-Options: DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `same-origin` |
| Compléments | `Permissions-Policy`, `Cross-Origin-Opener-Policy` et `Cross-Origin-Resource-Policy` en `same-origin` |

### Validation avec un vrai navigateur (Microsoft Edge 158, sans interface)

Conditions :
- build du frontend produit dans le dossier temporaire de session (`dist/` du projet non modifié) ;
- application servie avec exactement les en-têtes du fichier nginx ;
- API simulée (401 fixes) : aucune base, aucun compte, aucun secret.

**Résultat : 15/15 vérifications réussies.**
- Les 8 en-têtes sont reçus par le navigateur ; le fichier JavaScript porte CSP et `nosniff`.
- L'application est affichée, feuille de style appliquée, **aucune violation CSP**.
- Vrai formulaire de connexion : `POST` avec `Origin` égal à l'origine de l'application et `X-CSRF-Guard: 1`. La protection CSRF de l'API reste compatible.
- Clickjacking : une page d'une autre origine qui charge l'application dans un cadre est bloquée. Message d'Edge : « Framing … violates … `frame-ancestors 'none'`. The request has been blocked. »

Contrôles négatifs, avec des fichiers d'en-têtes volontairement affaiblis :

| Contrôle | Résultat |
|---|---|
| Sans `frame-ancestors` ni `X-Frame-Options` | Le cadre affiche l'application : le script détecte l'échec |
| `style-src 'none'` | Violation détectée (`style-src-elem`) : le script détecte l'échec |
| `Referrer-Policy: no-referrer` | Edge envoie quand même la vraie origine |

**Correction de mon analyse précédente.** J'avais écrit que `no-referrer` casserait le contrôle `Origin`. Le contrôle et la norme Fetch montrent que c'est faux pour les appels `fetch()` de l'application (mode `cors`). `Origin: null` ne concerne qu'un `POST` hors mode `cors`, par exemple un formulaire HTML classique. `same-origin` est conservé pour cette raison, et le commentaire du fichier a été corrigé.

Aucun processus du navigateur ni profil temporaire ne reste après les exécutions.

---

## 3. C — V-04 : modifications d'alertes restreintes et journalisées

### Règle (options B + C)

| Acteur | Droits sur une alerte |
|---|---|
| Administrateur | Toutes les modifications, y compris réaffecter à n'importe quel analyste |
| Analyste | Modifie une alerte **non affectée** ou **affectée à lui-même** : statut, commentaire, affectation, réouverture |
| Analyste, cas particulier | N'affecte une alerte qu'**à lui-même**, ou la libère |
| Viewer | Inchangé : lecture seule (403 `FORBIDDEN`) |

Refus :
- 403 `ALERT_ASSIGNED_TO_OTHER` : alerte d'un collègue ;
- 403 `ASSIGNMENT_FORBIDDEN` : affectation à un autre analyste.

**Choix à confirmer :** les commentaires suivent la même règle que les autres modifications. On peut les rouvrir à tous les analystes si vous préférez un SOC plus collaboratif.

**Atomicité.** Le contrôle est fait dans le dépôt, à l'intérieur de la mise à jour conditionnelle existante (`updatedAt` + historique). Si l'alerte change entre la lecture et l'écriture, MongoDB refuse l'écriture : le dépôt relit et refait le contrôle. Une prise en charge concurrente ne peut donc pas être contournée.

**Journalisation.**
- Événements réussis, niveau `info` : `alerts.status_changed`, `alerts.assignment_changed`, `alerts.commented`, `alerts.reopened`. Chacun contient l'auteur, son rôle, l'alerte, le statut avant et après, et l'analyste affecté avant et après.
- Refus, niveau `warn` : `alerts.modification_refused`, avec l'opération et le motif.
- Le texte des commentaires et des justifications n'est jamais recopié dans le journal.

**Interface.**
- Un analyste qui ouvre l'alerte d'un collègue voit un message et aucune action.
- La liste d'affectation d'un analyste ne propose que lui-même.
- L'API reste seule juge.

### Fichiers modifiés

| Partie | Fichiers |
|---|---|
| Backend | `backend/src/modules/alerts/alerts.types.ts` (rôle de l'auteur obligatoire, résultat `{ alert, previousStatus, previousAssigneeId }`, deux codes) ; `alerts.repository.ts` ; `alerts.routes.ts` ; `backend/src/shared/security-log.ts` |
| Frontend | `frontend/src/features/alerts/alertsApi.ts` (`canModifyAlert`, `assignmentChoices`) ; `AlertsPage.tsx` |
| Nouveaux tests | `backend/test/m24-v04-alerts-ownership.test.ts` (9) ; `backend/test/m24-v04-alerts.mongodb.integration.test.ts` (4) ; `frontend/src/features/alerts/m24-v04.test.ts` (2) ; 2 tests ajoutés à `AlertsPage.test.tsx` |

### Tests existants adaptés (changement de contrat volontaire, déclaré)

- **Rôle de l'auteur.** Les appels au dépôt fournissent désormais le rôle. `alerts.repository.test.ts` utilise `actorRole: 'admin'`, ce qui conserve exactement ses scénarios de workflow. Les attentes `toHaveBeenCalledWith` de `alerts.routes.test.ts` incluent le rôle, et ses simulations renvoient le nouveau résultat. Une ligne a été ajoutée à `m21b.idempotency…` (alerte non affectée).
- **`alerts.mongodb.integration.test.ts`.** Les vrais rôles sont utilisés. L'étape « `firstAnalyst` réaffecte à `secondAnalyst` » doit maintenant échouer (`ASSIGNMENT_FORBIDDEN`). La réaffectation est faite par l'administrateur, et `assignedBy` attendu devient l'administrateur.
- **`AlertsPage.test.tsx`.** Le scénario « commenter et affecter un analyste » est joué par un administrateur. Le paramètre facultatif `initialAssignee` est ajouté.

Aucune autre assertion n'a été affaiblie.

### Tests de sécurité et de concurrence

- **Sans MongoDB** : vrai dépôt et vraie application Express sur une base simulée qui applique l'écriture conditionnelle. Couvert :
  - matrice des refus, rien n'est écrit ;
  - modifications permises ;
  - journal complet avec états avant et après ;
  - prise en charge intercalée entre la lecture et l'écriture, refusée ;
  - 20 manches de prise en charge simultanée : un seul gagnant.
- **Sur MongoDB réel** (base isolée `ai_soc_m21b_m24v04_t_*`, supprimée) : refus réels, base intacte, puis trois courses de 25 manches. Chaque lecture d'alerte est retardée de 10 ms et l'ordre d'envoi alterne : les deux requêtes lisent avant d'écrire.
  - **Prise en charge simultanée** : un seul gagnant, une seule entrée dans l'historique et dans le journal.
  - **Statut par l'affecté pendant une réaffectation par l'administrateur** : accepté seulement s'il est appliqué avant la réaffectation, sinon refusé sans trace.
  - **Commentaire concurrent d'une prise en charge** : même règle.
  - Les deux issues apparaissent dans chaque course, et des écritures sur état périmé ont réellement été refusées par MongoDB.
  - Stable sur trois exécutions.
- **Preuve que les tests détectent la faille** : avec le contrôle de propriété désactivé temporairement, 4 tests unitaires et les 4 tests MongoDB échouent. Le fichier a été restauré à l'identique, empreinte vérifiée.

Une première sonde sans retard forcé montrait que la requête envoyée en premier gagnait toujours (60/60). C'est pourquoi l'ordonnancement est forcé.

---

## 4. D — OpenTelemetry

| Environnement | Avant | Après | Autres paquets | `pip check` | Compatibilité |
|---|---|---|---|---|---|
| `.venv` racine (Python 3.14.7, FastAPI 0.143.0) | 1.45.1 | **1.45.3** | aucun changement (une seule ligne de `pip freeze`) | aucune dépendance cassée | imports FastAPI/OpenTelemetry/`ai_soc_ml` OK ; 52 tests du service réussis avec cet environnement |
| `services/ml-api/.venv-wsl` (WSL Ubuntu 24.04, Python 3.12.3, FastAPI 0.142.2) | 1.45.0 | **1.45.3** | aucun changement | aucune dépendance cassée | imports OK ; 52 tests réussis |
| `services/ml-api/.venv` (service) | 1.45.3 | 1.45.3 | **non modifié** (empreinte `5b8e4a3d8c95` inchangée) | — | 52 tests réussis |

Une simulation (`--dry-run`) a précédé chaque installation. Nouvelles empreintes : `.venv` racine `91323812d5eb` (était `cb0c1552aa66`), `.venv-wsl` `42c64ceaf481` (était `a436369730e5`). WSL a été arrêté après usage, comme avant.

---

## 5. Résultats des tests (état final de l'arbre de travail)

| Suite | Résultat |
|---|---|
| Backend `tsc` (source et tests) et ESLint | OK |
| Backend, suite par défaut | 322 réussis, 105 ignorés (MongoDB/E2E absents) |
| Backend complet (MongoDB isolé, E2E, FastAPI sans secret) | **424 réussis**, 3 ignorés (secret ML partagé), deux exécutions identiques |
| Frontend (`tsc`, oxlint, Vitest) | OK, **58/58** |
| Service ML (`.venv` du service) | 52 réussis (CIC et Phase 2 non exécutés) |
| Validation navigateur V-02 | 15/15 (Edge 158) |

FastAPI a été démarré pour les tests E2E puis arrêté : ports 3000 et 8000 libres, aucun `uvicorn`.

---

## 6. Intégrité

| Contrôle | Résultat |
|---|---|
| Modèle IA (SHA-256) | `ab92edd72a520a76fbb0e5845417c0ee472d475b3cb22ff1f7b1b915c7347a80`, inchangé, aussi annoncé par `/health` |
| Seuil et contrat ML | Aucun fichier du service ML modifié (hors commits C1 déjà validés) |
| Modifications CIC (empreinte du diff) | `6ae4db764fb121f2ac7128f5c8e95fbe`, inchangée |
| `datasets/` et `services/ml-api/experiments` | `e5d6d5cb47495cf23045b1151235240d`, inchangée |
| Phase 2 | Non lancée, fichiers non modifiés |
| `dist/` du frontend | Non modifié (5 décembre) |
| Bases de test temporaires | Aucune restante |
| Bases MongoDB existantes | Aucune écriture de ma part, aucune migration (voir réserve 1) |

---

## 7. Réserves

1. **Instantané MongoDB.** Il diffère de la référence `37ffbd22…` sur **un seul point** : le document de `ai_soc_dev.users`, dont seuls `updatedAt` et `lastLoginAt` valent `2026-12-09T17:50:48Z`. C'est une connexion par mot de passe à l'application de développement, à 18:50:48 heure locale. Aucune de mes opérations n'a accédé à `ai_soc_dev` :
   - aucun serveur de développement lancé ;
   - tests sur bases isolées ;
   - test de démarrage sur le port fermé 9 ;
   - API simulée pour la validation navigateur.

   Toutes les autres collections et bases sont identiques. À confirmer de votre côté : avez-vous utilisé l'application de développement vers 18 h 50 ? Nouvelle référence : `b7a5345d932b…`.
2. **V-02.** La validation a été faite en HTTP local. HSTS est vérifié comme en-tête reçu, mais il n'est appliqué qu'en HTTPS. La syntaxe nginx n'a pas pu être testée (nginx absent du poste). Le contrôle manuel sur le déploiement réel est décrit dans `deploy/README.md`. Seul Edge a été testé.
3. **V-04.** Les commentaires sont restreints comme les autres modifications (choix à confirmer). Les modifications V-02 et V-04 ne sont pas commitées.
4. **Concurrence de M22.** La réserve précédente est inchangée.
