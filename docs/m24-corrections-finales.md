# Mission 24 — Corrections finales et levée des réserves

Travaux et tests : 9 décembre 2026. Mise à jour documentaire : 11 décembre 2026, après les commits V-04 (`1a5d100`) et V-02 (`c6ee359`).

**Cadre d'utilisation.** AI-SOC est un projet académique destiné à fonctionner **localement**. **Aucun déploiement n'est prévu.** Le dossier `deploy/` est une configuration de référence et une procédure de validation, prêtes au cas où un déploiement serait décidé un jour. Il n'est ni utilisé ni requis pour le fonctionnement local.

Aucun push, aucun déploiement, aucune migration. Aucune donnée MongoDB n'a été modifiée par ces travaux. Le modèle, son seuil et son contrat, les datasets CIC et les artefacts de Phase 2 n'ont pas été touchés.

## 1. Fichiers modifiés (commités depuis : V-04 dans `1a5d100`, V-02 dans `c6ee359`)

### V-04 — politique des commentaires

| Fichier | Modification |
|---|---|
| `backend/src/modules/alerts/alerts.repository.ts` | Le contrôle de propriété ne s'applique plus à `addComment`. Il reste appliqué à `updateStatus`, `assign` et `reopen`. Un commentaire documente la règle. |
| `backend/src/modules/alerts/alerts.types.ts` | Documentation : tout analyste peut commenter. |
| `backend/src/modules/alerts/alerts.routes.ts` | Message `ALERT_ASSIGNED_TO_OTHER` : le refus porte sur le statut, l'affectation et la réouverture. |
| `frontend/src/features/alerts/alertsApi.ts` | `canCommentAlert(user)` : administrateur ou analyste. |
| `frontend/src/features/alerts/AlertsPage.tsx` | Le formulaire de commentaire forme une section distincte (« Ajouter un commentaire »), visible pour tout analyste. Les actions de statut et d'affectation restent soumises à `canModifyAlert`. |
| `backend/test/m24-v04-alerts-ownership.test.ts` | 7 nouveaux tests d'accès croisés. Le test « refus » ne porte plus sur les commentaires. |
| `backend/test/m24-v04-alerts.mongodb.integration.test.ts` | La course 3 devient « B commente pendant que A change le statut ». Les refus sont réduits aux 3 opérations de modification. |
| `frontend/src/features/alerts/AlertsPage.test.tsx`, `frontend/src/features/alerts/m24-v04.test.ts` | Un analyste peut commenter l'alerte d'un collègue sans pouvoir la modifier. `canCommentAlert` est testé. |

Les autres fichiers V-04 (`security-log.ts`, tests existants adaptés au paramètre `actorRole`) datent de l'étape précédente et sont inchangés dans leur principe.

### V-02 — préparation de la validation HTTPS (dossier `deploy/`)

| Fichier | Rôle |
|---|---|
| `deploy/validation/PROCEDURE-HTTPS.md` | **Nouveau.** Procédure sur un vrai serveur nginx HTTPS. Couvre : syntaxe (`nginx -t`, `nginx -T`, empreinte du fichier d'en-têtes), `https-check.sh`, `browser-check.mjs --url` (avec `--spki` en préproduction), contrôle manuel dans un navigateur, limites, contrôles négatifs, grille de résultat. |
| `deploy/validation/https-check.sh` | **Nouveau.** Contrôle en lecture seule avec curl et openssl : redirection 301, TLS, en-têtes exacts (page, route, asset), HSTS, API, CSRF/Origin. |
| `deploy/validation/browser-check.mjs` | Ajout du mode `--url`. Il vérifie dans un vrai navigateur : en-têtes, CSP, clickjacking, CSRF/Origin par `fetch`, et l'application effective de HSTS. |
| `deploy/nginx/security-headers.conf` | Commentaire `Referrer-Policy` corrigé d'après une mesure sur Edge. Les valeurs des en-têtes sont inchangées. |
| `deploy/README.md` | Renvoi vers la procédure et les deux scripts. |

### Rapport

`docs/m24-corrections-finales.md` (le présent document, non commité).

`docs/m24-cloture-execution.md` est le rapport de l'étape précédente. Il est conservé tel quel comme trace historique et n'est pas commité. Trois de ses points sont remplacés par le présent document :
- son §3 indique que les commentaires suivent la règle de propriété, « choix à confirmer ». La décision finale ouvre les commentaires à tout analyste (§3 ci-dessous) ;
- sa réserve 1 (connexion de 18:50:48) est levée (§4 ci-dessous) ;
- il indique que V-02 et V-04 ne sont pas commités. Ils le sont désormais (§6).

## 2. Résultats des tests (exécutés le 9 décembre 2026)

| Ensemble | Résultat |
|---|---|
| Backend `tsc` (application et tests), ESLint | sans erreur |
| Backend, suite par défaut | 329 réussis, 105 ignorés (tests MongoDB et E2E non activés) |
| Backend, suite complète (MongoDB isolé + E2E + service ML) | 431 réussis, 3 ignorés, **2 exécutions** |
| dont `m24-v04-alerts-ownership.test.ts` | 16/16 |
| dont `m24-v04-alerts.mongodb.integration.test.ts` (vrai MongoDB, entrelacement forcé) | 4/4 |
| Frontend `tsc`, oxlint | sans erreur |
| Frontend, Vitest | 60/60 |
| Service ML (API, sécurité, baseline, prétraitement) | 52 réussis |
| `browser-check.mjs --build` (Edge 158 sans interface) | 15/15, code de sortie 0 |

**Tests de mutation (V-04).** Deux défauts ont été introduits temporairement dans `alerts.repository.ts` :
- restriction des commentaires rétablie : 6 tests échouent ;
- contrôle de propriété désactivé : 5 tests échouent.

Le fichier a été restauré à l'identique, ce qui a été vérifié par empreinte.

**Répétition locale de la procédure HTTPS.** Elle a été faite avec un serveur Node en HTTPS qui reproduit les en-têtes nginx, pas avec nginx lui-même. Ces résultats montrent que les outils de contrôle fonctionnent et détectent les défauts. **Ils ne constituent pas une validation de production** : ni la configuration nginx, ni un certificat réel, ni le refus de TLS 1.0/1.1 n'ont été vérifiés (voir §5).

| Contrôle | Résultat |
|---|---|
| `https-check.sh`, serveur conforme | 47 OK, code 0. TLS 1.0 et 1.1 « NON TESTÉ » (voir §5) |
| `https-check.sh`, contrôle négatif CSRF affaibli | 5 échecs détectés (403 attendu, 401 reçu ; `CSRF_REJECTED` absent), code 1 |
| `browser-check --url`, nom `localhost` | 15/16 : HSTS non appliqué par Edge sur `localhost`, comportement attendu |
| `browser-check --url`, nom `ai-soc.test` + `--spki` | 16/16, dont HSTS appliqué (307 « Internal Redirect », motif HSTS) |
| Asset servi par erreur en `index.html` | détecté par le contrôle du type de contenu |

## 3. Règles d'autorisation effectivement vérifiées

| Règle | Vérification |
|---|---|
| Les administrateurs consultent les commentaires de toutes les alertes | Lecture du détail par admin, analystes et viewer, avec auteur et date de chaque commentaire (test « chaque analyste commente l'alerte de l'autre… ») |
| Tous les analystes consultent les commentaires des alertes accessibles | Même test : l'analyste A lit le commentaire de B, et inversement |
| Tout analyste commente une alerte affectée à un collègue | 201 pour B sur l'alerte de A et pour A sur celle de B. Vrai MongoDB : le commentaire de B est accepté pendant que A change le statut |
| Commentaires ni modifiables ni supprimables | PATCH, PUT et DELETE sur `/api/v1/alerts/:id/comments/:commentId` répondent 404 pour tous les rôles. Les commentaires sont identiques avant et après (instantané JSON). Aucune route de modification n'existe |
| Auteur et date conservés, fixés par le serveur | Un corps contenant `authorId`, `authorName` ou `createdAt` est refusé (400 `INVALID_ALERT_COMMENT`, schéma strict). L'auteur enregistré est celui de la session |
| Commenter ne donne aucun autre droit | Après son commentaire, B reçoit 403 `ALERT_ASSIGNED_TO_OTHER` ou `ASSIGNMENT_FORBIDDEN` sur le statut, la prise en charge, la libération, la réaffectation et la réouverture. L'alerte reste inchangée |
| Règles de modification inchangées | Les 9 tests de modification V-04 existants passent sans changement de règle. Aucun commentaire n'est possible sur une alerte résolue, quel que soit l'auteur (409 `ALERT_RESOLVED`). Le viewer reste refusé (403 `FORBIDDEN`) |
| Refus journalisés | `alerts.modification_refused` (niveau `warn`, opération, motif) pour chaque refus de propriété. `access.forbidden` pour le viewer |
| Commentaires journalisés | `alerts.commented` porte l'auteur, l'alerte et l'analyste affecté, **sans le texte** du commentaire |
| Concurrence | 20 manches de deux commentaires simultanés : aucun n'est perdu. Sur vrai MongoDB, les deux ordres d'arrivée sont observés et des conflits d'écriture se produisent effectivement |

## 4. Investigation MongoDB : `lastLoginAt` de l'administrateur de `ai_soc_dev`

Investigation en lecture seule, sans modification ni restauration de données.

**Constat.** Seuls `lastLoginAt` et `updatedAt` du compte administrateur ont changé, tous deux à `2026-12-09T17:50:48.105Z` (18:50:48, heure locale). Aucun autre document de `ai_soc_dev` ne diffère.

**Sources examinées.**
1. **Journal mongod** (`C:\Program Files\MongoDB\Server\8.3\log\mongod.log`) :
   - à 18:50:27, ouverture d'un pool de connexions par un client « Node.js v26.10.0, driver nodejs 6.21.0 », identique au backend du projet ;
   - à 18:50:48, nouvelles connexions de ce pool ;
   - le pool a été fermé puis rouvert à 18:52:44, 18:53:03, 18:53:06 et 18:53:39, puis s'est terminé à 18:55:06.
2. **Chronologie de mes actions** (transcription de la session) :
   - ma première commande de cette étape date de 18:51:08, après la connexion ;
   - les réouvertures du pool suivent, à une seconde près, mes modifications de fichiers du backend (18:52:43, 18:53:02, 18:53:05, 18:53:38). C'est le rechargement automatique de `tsx watch`.
3. **Historique PowerShell** (PSReadLine), dernière écriture à 18:50:27. Ses dernières lignes :
   - activation automatique du `.venv` par VS Code ;
   - `cd backend` ;
   - `npm run dev` ;
   - `cd frontend`.
   Aucune de mes commandes ne figure dans cet historique.

**Conclusion.** À 18:50:27, le serveur de développement (`npm run dev`, c'est-à-dire `tsx watch src/server.ts`, sur `ai_soc_dev`) a été lancé depuis le terminal interactif de VS Code, pas par mes outils. À 18:50:48, une connexion par mot de passe à l'application avec le compte administrateur a mis à jour `lastLoginAt`. C'est le comportement normal de la route de connexion. Ce serveur a ensuite rechargé mes modifications non commitées à chaque enregistrement. Son démarrage (`ensureIndexes`) n'a modifié aucun index.

**Limites.**
- MongoDB ne journalise pas les opérations ordinaires : l'écriture elle-même n'est pas tracée.
- La ligne `auth.login.success` du journal de sécurité, avec adresse et identifiant, n'existe que dans la sortie de ce terminal, à laquelle je n'ai pas accès.
- La session créée n'existe plus (0 session) ; je ne peux pas dire si c'est par déconnexion ou par expiration.

L'attribution au terminal VS Code reposait donc sur la concordance de plusieurs sources indépendantes, sans preuve directe de l'auteur de la connexion.

**Confirmation (11 décembre 2026).** L'administrateur du projet a confirmé avoir effectué lui-même cette connexion à AI-SOC avec le compte administrateur à 18:50:48. **La réserve est levée.** La modification de `lastLoginAt` et `updatedAt` est une utilisation légitime de l'application de développement. L'instantané `b7a5345d…` devient la référence de `ai_soc_dev`.

## 5. Réserves restantes

Le projet fonctionnant localement sans déploiement prévu, les réserves 1 à 3 ne bloquent pas son utilisation. Elles devraient être levées seulement si un déploiement HTTPS était un jour décidé, et **V-02 ne doit pas être présenté comme validé en production**.

1. **Nginx — réserve maintenue.** `nginx -t` n'a pas été exécuté : ni nginx ni Docker ne sont installés sur le poste. La procédure est prête, et les outils ont été répétés contre un serveur HTTPS local qui imite nginx.
2. **TLS 1.0/1.1 — réserve maintenue.** L'OpenSSL local (3.5.7) ne peut pas proposer ces versions, d'où « NON TESTÉ ». Il faudrait confirmer leur refus avec `testssl.sh` ou `nmap` sur le serveur réel.
3. **HSTS** n'est vérifiable qu'avec un vrai nom de domaine. Son application par le navigateur a été démontrée localement avec `ai-soc.test` et l'épinglage du certificat, pas sur un domaine réel.
4. **Connexion de 18:50:48 — réserve levée** : confirmée par l'administrateur (§4).
5. **Commits — réserve levée** : V-04 et V-02 sont commités (`1a5d100`, `c6ee359`) et non poussés.
6. Inchangés par rapport aux étapes précédentes :
   - les fichiers non suivis des missions 10 à 14 ;
   - les fichiers Phase 2 et `services/ml-api/docs|experiments` ;
   - les modifications non commitées CIC-IDS2017, que j'ai préservées sans les toucher.

## 6. Statut Git et intégrité

| Élément | État |
|---|---|
| Branche | `main`, **14 commits** en avance sur `origin/main` (`55a3a93`), rien poussé |
| HEAD | `c6ee35959473e198ab89a1f9d5d28baaf81edf7b` (V-02) |
| Commit V-04 | `1a5d1005178daba1a820bf63576d7fec5a46598c` : 14 fichiers (alertes backend et frontend, journal de sécurité, tests) |
| Commit V-02 | `c6ee35959473e198ab89a1f9d5d28baaf81edf7b` : 6 fichiers, tous dans `deploy/` |
| Les cinq commits précédents de la Mission 24 | `308fd84`, `e11f62c`, `8a209fa`, `8e5aa28`, `0609d5e`, inchangés |
| Index | vide |
| Modèle (SHA-256) | `ab92edd7…7347a80`, inchangé |
| Diff CIC (md5) | `6ae4db76…`, inchangé |
| `datasets/` et expériences (md5) | `e5d6d5cb…`, inchangé |
| Environnements Python | racine `91323812d5eb`, ML `5b8e4a3d8c95`, WSL `42c64ceaf481` : inchangés depuis la mise à jour OpenTelemetry autorisée |
| Instantané MongoDB | `b7a5345d…`, identique à l'état mesuré après la connexion de 18:50:48. 0 base temporaire restante |
| Processus et ports | 3000, 8000, 8443, 8080, 9443 et 9080 libres. Aucun uvicorn, aucun Edge de test. WSL arrêté |

**Fichiers suivis modifiés, non commités :** uniquement les 5 fichiers CIC-IDS2017 antérieurs du service ML, préservés sans modification.

**Fichiers non suivis :**
- `docs/m24-cloture-execution.md` ;
- `docs/m24-corrections-finales.md` ;
- antérieurs : `MISSION10/11/12/13A/14_*.md`, `services/ml-api/docs/`, `services/ml-api/experiments/`, `phase2_candidates/`, `test_phase2_candidates.py`.

Les deux rapports de la Mission 24 ne sont pas commités. Aucune opération Git ni aucun déploiement sans autorisation explicite.
