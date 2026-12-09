# Mission 24C — Lot 2 : cache, sessions et mots de passe, journalisation

**Verdict : COMPLETED_WITH_RESERVATIONS**

Les trois constats du Lot 2 sont corrigés :

| Constat | Sujet |
|---|---|
| **M24A-04** | Cache des réponses authentifiées |
| **M24A-05** | Durée de vie des sessions, gestion des mots de passe |
| **M24A-08** | Journal de sécurité |

Chaque correction est couverte par des tests écrits **avant** la correction. Sur le code non
corrigé, 16 tests sur 19 échouaient ; ils réussissent tous après correction.

Toutes les suites existantes passent, corrections du Lot 1 comprises :

| Suite | Résultat |
|---|---|
| Backend complet (MongoDB, E2E, FastAPI réel) | 390/390 |
| Interopérabilité HMAC avec secret | 3/3 |
| Frontend | 52/52 |
| Python | 52 réussis |

Les réserves (§8) concernent des limites assumées pour un prototype : conservation des journaux,
politique de mot de passe minimale, absence de réinitialisation par email.

Travail du 8 décembre 2026, sur HEAD `9fff731`. Aucun commit, aucune migration, aucune
modification de base existante, du modèle, du seuil, du contrat `ai-soc-flow-v1`, des données
CIC, de la Phase 2 ni des environnements Python. Le Lot 3 n'est pas commencé.

---

## 1. Audit préalable (avant toute modification)

L'audit a d'abord été mené sur le code courant, Lot 1 compris. Les tests du §4 ont ensuite été
écrits et exécutés **sur le code non corrigé** pour confirmer chaque constat dynamiquement :
16 échecs sur 19. Les 3 tests déjà réussis portent sur un comportement existant (refus d'un champ
`password` dans `PATCH /admin/users/:id`) et sur le format du module de journal, créé seul en
premier.

**Écart de procédure, déclaré.** Les vulnérabilités, leur impact et les corrections proposées
sont présentés ici, dans le rapport. Je n'ai pas marqué d'arrêt intermédiaire pour une
validation avant de corriger, car l'autorisation portait sur « l'audit et la correction » des
trois constats. Si tu voulais une validation entre l'audit et la correction, aucune correction
n'est commitée : tout reste révisable ou annulable.

### M24A-04 — Cache : **confirmé**

| Élément | Constat |
|---|---|
| En-têtes | `Cache-Control: no-store` n'était posé que sur `POST /auth/login` et `GET /auth/me`. Aucun en-tête de cache sur `/admin/users`, `/admin/status`, `/events`, `/alerts`, `/predictions`, `/imports`, `/dashboard`, ni sur les réponses d'erreur. `helmet` n'en ajoute pas. |
| Frontend | `fetch` sans option `cache` : le cache HTTP du navigateur suit les en-têtes, donc rien ne l'empêchait. Aucun `localStorage`, `sessionStorage`, IndexedDB ni *service worker* (vérifié). |
| **Impact** | Faible. Sur un poste partagé, des listes de comptes, d'alertes ou d'événements pouvaient rester dans le cache du navigateur après la déconnexion. |

**Correction proposée** : `no-store` sur toute l'API, plus `cache: 'no-store'` côté frontend.

### M24A-05 — Sessions et mots de passe : **confirmé**

| Élément | Constat |
|---|---|
| Durée de session | Expiration après 30 min d'inactivité (`rolling`), mais **aucune durée maximale** : une session sollicitée en continu ne meurt jamais. |
| Mots de passe | Aucun changement par l'utilisateur (`POST /auth/password` répondait 404). Aucune réinitialisation par un administrateur (`PATCH` refusait `password`). |
| Révocation | Aucun mécanisme pour fermer les sessions d'un compte dont le mot de passe est compromis, hormis la désactivation du compte. |
| Déjà correct | Régénération de session à la connexion (pas de fixation) ; relecture du compte à chaque requête (désactivation et rôle immédiats) ; Argon2id (19 Mio, t=2) ; longueur de 12 à 128 caractères à la création ; identifiants de session hachés par HMAC dans le magasin. |
| **Impact** | Une session volée restait utilisable tant qu'elle était sollicitée. Un mot de passe compromis ne pouvait pas être changé : il fallait désactiver le compte et en recréer un avec un autre email. |

**Correction proposée** :

- durée absolue de 8 h ;
- changement de mot de passe exigeant l'ancien ;
- réinitialisation par un administrateur ;
- révocation de toutes les autres sessions du compte dans les deux cas.

### M24A-08 — Journalisation : **confirmé**

| Élément | Constat |
|---|---|
| Journal | Aucune trace des échecs de connexion, des blocages (429), des rejets CSRF, des refus de rôle (403), des changements de rôle ou d'état d'un compte, ni des suppressions de prédiction. Seul le gestionnaire d'erreurs écrit une ligne, et seulement le nom de l'erreur, ce qui est correct. |
| **Impact** | Ni la force brute ni un abus des droits d'administration ne laissaient de trace. C'est paradoxal pour un SOC. |

**Correction proposée** : un journal de sécurité structuré, sans aucun secret.

## 2. Fichiers modifiés

### Backend

| Fichier | Changement |
|---|---|
| `src/shared/security-log.ts` (nouveau) | Journal de sécurité : événements typés, une ligne JSON par événement, nettoyage et troncature des champs, sortie remplaçable (tests), aucune exception propagée |
| `src/middleware/security.ts` | Middleware `noStore` ; journalisation des rejets CSRF |
| `src/middleware/session.ts` | `SESSION_ABSOLUTE_MAX_AGE_MS` (8 h) ; middleware `enforceSessionLifetime` |
| `src/middleware/auth.ts` | `credentialTagFor()` ; révocation des sessions après changement de mot de passe ; journalisation des révocations et des refus de rôle |
| `src/shared/session.d.ts` | Champs de session `authenticatedAt` et `credentialTag` |
| `src/app.ts` | Branchement de `noStore` et `enforceSessionLifetime` ; option `sessionAbsoluteMaxAgeMs` |
| `src/modules/auth/auth.routes.ts` | Route `POST /auth/password` et son limiteur ; ouverture de session avec date et empreinte ; journalisation des connexions, échecs, blocages, déconnexions et refus HTTPS |
| `src/modules/auth/auth.schemas.ts` | `newPasswordSchema` (12 à 128 caractères) et `changePasswordSchema` |
| `src/modules/admin/admin.routes.ts` | Route `PUT /admin/users/:userId/password` ; journalisation des créations, changements de rôle et d'état, et refus « dernier administrateur » |
| `src/db/users.ts` | `updatePassword(id, hash, expectedCurrentHash?)`, avec comparaison-échange |
| `src/modules/imports/imports.routes.ts` | Blocage d'import journalisé (la clé et la limite du Lot 1 sont inchangées) |
| `src/modules/predictions/predictions.routes.ts` | Suppression de prédiction journalisée |

### Frontend

| Fichier | Changement |
|---|---|
| `src/lib/api.ts` | `cache: 'no-store'` sur toutes les requêtes |
| `src/features/account/ChangePasswordPage.tsx` (nouveau) | Page « Changer mon mot de passe » |
| `src/App.tsx` | Route `/account/password` et lien depuis l'accueil |
| `src/features/admin/adminApi.ts`, `AdminPage.tsx` | Bouton « Réinitialiser le mot de passe », absent sur sa propre ligne |

### Tests ajoutés

- `backend/test/m24c.lot2-security.test.ts` : 19 tests ;
- `backend/test/m24c.lot2-sessions.mongodb.integration.test.ts` : 5 tests ;
- `frontend/src/features/account/m24c-lot2.test.tsx` : 5 tests.

Environ 244 lignes ajoutées et 2 supprimées dans les fichiers existants, plus 180 lignes de
nouveau code applicatif. **Aucun test existant n'a été modifié.** Aucune dépendance n'a été
ajoutée, et `package.json` ainsi que les fichiers de verrouillage sont intacts. Aucun fichier
Python n'a été modifié.

## 3. Corrections réalisées

### M24A-04 — Cache

- Le middleware `noStore`, placé en tête du routeur `/api/v1`, pose `Cache-Control: no-store` et
  `Pragma: no-cache` sur **toutes** les réponses de l'API : réponses authentifiées, erreurs
  401, 403 et 404, et `/health`.
- Le frontend envoie toutes ses requêtes avec `cache: 'no-store'` (défense en profondeur).

### M24A-05 — Sessions et mots de passe

**Durée maximale absolue (8 h).** À la connexion, la session reçoit deux champs :

- `authenticatedAt` : l'instant de la connexion ;
- `credentialTag` : les 128 premiers bits du SHA-256 du hachage Argon2 du mot de passe.

`enforceSessionLifetime`, placé juste après le middleware de session, refuse une session
authentifiée dans deux cas :

- elle est plus vieille que 8 h ;
- elle n'a pas ces deux champs (session antérieure au correctif).

La session refusée est supprimée du magasin et remplacée par une session vide. Les routes
protégées répondent alors 401, et une nouvelle connexion reste possible immédiatement.
L'expiration après 30 min d'inactivité est inchangée.

**Révocation sans migration.** `requireAuthentication` relit déjà le compte à chaque requête. Il
compare désormais `credentialTag` à l'empreinte du hachage courant. Quand le mot de passe change,
le hachage change, et **toutes les sessions ouvertes avec l'ancien mot de passe sont refusées**,
puis supprimées à leur prochaine utilisation.

Ce choix évite :

- un nouveau champ dans les comptes, donc toute migration de schéma ;
- un parcours du magasin de sessions, dont le contenu est sérialisé.

Le hachage n'est jamais copié dans la session, seule son empreinte l'est. Les sessions de test
créées sans passer par l'application (anciens harnais) ne portent pas d'empreinte. Elles
passent `requireAuthentication` comme avant, mais l'application réelle les refuse au niveau de
`enforceSessionLifetime`.

**`POST /api/v1/auth/password`** (utilisateur connecté, CSRF exigé), corps
`{ currentPassword, newPassword }`. Réponses :

| Situation | Réponse |
|---|---|
| Ancien mot de passe incorrect | `400 INVALID_CURRENT_PASSWORD` (pas 401, pour ne pas simuler une fin de session) |
| Nouveau mot de passe identique à l'actuel | `400 PASSWORD_REUSED` |
| Longueur hors de 12 à 128 caractères, ou champ inconnu | `400 VALIDATION_ERROR` |
| Plus de 5 échecs par compte en 15 min | `429 PASSWORD_RATE_LIMITED`, même avec le bon ancien mot de passe |
| Changement concurrent (autre session, administrateur) | `409 PASSWORD_CHANGED_CONCURRENTLY`, grâce à la comparaison-échange sur l'ancien hachage |
| Succès | `204` |

En cas de succès, la session **courante** est régénérée avec la nouvelle empreinte, et toutes
les **autres** sessions du compte sont révoquées.

**`PUT /api/v1/admin/users/:userId/password`** (administrateur), corps `{ password }`. Le
nouveau mot de passe suit la même politique de longueur. Toutes les sessions du compte visé sont
révoquées. Réponses :

| Situation | Réponse |
|---|---|
| Réinitialisation de son propre compte | `409 SELF_PASSWORD_RESET` : il faut passer par `/auth/password`, qui exige l'ancien mot de passe |
| Compte inconnu | `404` |
| Identifiant ou corps invalide | `400` |
| Utilisateur non administrateur | `403` |
| Succès | `204` |

L'ancienne route `PATCH` refuse toujours un champ `password`.

**Interface** : une page « Changer mon mot de passe », avec saisie de confirmation vérifiée avant
l'envoi, et un bouton « Réinitialiser le mot de passe » par compte dans l'administration.

### M24A-08 — Journal de sécurité

Une ligne JSON par événement, avec `"type":"ai_soc_security"` pour filtrer. Les événements
`warn` partent sur la sortie d'erreur (`console.warn`), les événements `info` sur la sortie
standard (`console.info`).

| Événement | Niveau | Champs principaux |
|---|---|---|
| `auth.login.success` | info | `userId`, `role`, `ip` |
| `auth.login.failure` | warn | `email` normalisé, `reason` (`unknown_account`, `inactive_account` ou `invalid_password`), `userId` si le compte existe, `ip` |
| `auth.login.rate_limited` | warn | `scope` (`ip` ou `account`), `email` (portée compte), `ip` |
| `auth.login.https_required` | warn | `ip` |
| `auth.logout` | info | `userId` |
| `auth.session.expired` | info | `reason` (`absolute_lifetime` ou `legacy_session`), `userId` |
| `auth.session.revoked` | warn | `reason` (`credentials_changed`, `account_inactive` ou `account_missing`), `userId` |
| `auth.password.changed`, `.change_failed`, `.rate_limited` | info ou warn | `userId`, `reason` |
| `admin.user.created`, `.role_changed`, `.active_changed`, `.password_reset`, `.update_refused` | info ou warn | `actorId`, `targetId`, valeurs avant et après (`previousRole`/`role`, `previousActive`/`active`) |
| `access.forbidden` | warn | `userId`, `role`, `method`, `path` |
| `access.csrf_rejected` | warn | `method`, `path`, `ip` |
| `imports.rate_limited` | warn | `userId` |
| `predictions.deleted` | warn | `actorId`, `targetId` |

**Garanties :**

- Seuls des champs typés existent. Le journal ne contient **jamais** de mot de passe (même
  erroné), de hachage, de cookie, d'identifiant de session, de corps de requête ni de chaîne de
  requête : le chemin est journalisé sans `?…`.
- Chaque champ texte est débarrassé des caractères de contrôle (C0, C1, U+2028, U+2029) et
  tronqué à 256 caractères. On ne peut donc pas injecter de fausses lignes.
- `ip` vient de `req.ip`, donc respecte `AI_SOC_TRUST_PROXY` (Lot 1) : un client ne peut pas
  choisir l'adresse journalisée.
- Une panne de la sortie du journal n'interrompt jamais la requête.
- Le motif d'un échec de connexion n'est écrit **que** dans le journal du serveur. La réponse au
  client reste strictement identique (vérifié), donc aucune énumération de comptes n'est
  possible.

## 4. Tests exécutés et résultats

### Synthèse

| Exécution | Résultat |
|---|---|
| Nouveaux tests Lot 2, **avant** correction | **16 échecs**, 3 réussites (voir §1) |
| `m24c.lot2-security` après correction | **19/19** |
| `m24c.lot2-sessions.mongodb.integration` (base isolée `ai_soc_m21b_m24c_lot2_t_…`, vrai `connect-mongo`) | **5/5** |
| Backend, exécution par défaut (sans base) | 21 fichiers réussis, 15 ignorés ; **295 réussis**, 98 ignorés (276 avant le Lot 2, plus 19) |
| Backend complet : MongoDB, E2E, FastAPI réel sans secret | **35 fichiers, 390/390** ; 1 fichier ignoré (interopérabilité, qui demande un secret) |
| Interopérabilité Lot 1 avec secret (FastAPI relancé avec un secret aléatoire temporaire) | **3/3** |
| `tsc --noEmit` backend (sources, puis tests) ; `npm run lint` backend | 0 erreur |
| Frontend `vitest` | **52/52** (47 existants et 5 nouveaux) |
| Frontend `tsc --noEmit` (application) ; `oxlint` | 0 erreur ; aucune compilation (`dist/` non écrit) |
| Python : `test_api`, `test_api_security`, `test_baseline`, `test_preprocessing` | **52 réussis** (aucun fichier Python modifié) |

Les 19 tests des corrections du Lot 1 (`m24c.auth-proxy`), les 25 de `m24c.ml-client`, les 6 de
`m24c.ml-security` et les 3 d'interopérabilité passent tous : **les corrections du Lot 1 sont
préservées**.

### Couverture par correction

| Correction | Ce qui est vérifié |
|---|---|
| M24A-04 | `no-store` et `Pragma` sur `/auth/me`, `/admin/users`, `/admin/status`, sur les erreurs 401, 403 et 404 et sur `/health` ; `cache: 'no-store'` dans les requêtes du frontend |
| Durée absolue | Session sollicitée toutes les 250 ms : 200 avant la durée, puis 401 jusqu'à la fin ; reconnexion immédiate possible ; idem avec le vrai magasin MongoDB, où la session authentifiée est **supprimée** ; une session antérieure au correctif est refusée |
| Changement de mot de passe | Ancien mot de passe exigé ; session courante conservée ; autre session refusée (MemoryStore et MongoDB) ; ancien mot de passe refusé à la connexion, nouveau accepté ; nouveau hachage Argon2id ; longueurs et champs inconnus refusés ; réutilisation refusée ; 401 sans session ; 403 sans en-tête CSRF ; 5 échecs entraînent 429 sans bloquer un autre compte |
| Réinitialisation par un administrateur | Toutes les sessions de la cible refusées ; session de l'administrateur conservée ; non-administrateur : 403 ; soi-même : 409 ; compte inconnu : 404 ; identifiant ou mot de passe invalide : 400 ; `PATCH {password}` toujours refusé |
| Dépôt MongoDB | `updatePassword` : comparaison-échange (hachage périmé refusé, état inchangé), compte inconnu ou identifiant invalide refusés |
| Magasin de sessions | Contient `credentialTag`, **jamais** de mot de passe ni de hachage |
| Journal | Chaque événement du §3 émis avec ses champs ; réponse au client identique quel que soit le motif d'échec ; aucun des mots de passe saisis (bons ou mauvais), ni `$argon2`, `ai-soc.sid`, `cookie` ou `password":`, dans la sortie complète ; caractères de contrôle neutralisés ; troncature ; sortie par défaut via `console.warn`/`console.info` ; aucune exception si la sortie échoue |
| Interface | Lien et page de changement ; corps envoyé et en-tête CSRF ; confirmation différente : rien n'est envoyé ; refus du serveur affiché ; bouton de réinitialisation absent sur sa propre ligne ; corps `PUT` correct |

### Ajustements de tests, déclarés

Deux attentes de **nouveaux** tests ont été corrigées. Le code n'a pas été modifié pour faire
passer un test.

1. **Faux dépôt en mémoire.** Le test « valeurs avant et après » échouait parce que le
   `findById` du faux dépôt renvoyait l'objet même que `updateRole` modifiait ensuite : l'état
   « avant » contenait donc déjà le nouveau rôle. Le faux dépôt renvoie maintenant une copie,
   comme MongoDB. Le test MongoDB réel confirme le comportement.
2. **Session anonyme résiduelle.** Le test MongoDB de durée absolue attendait 0 session dans le
   magasin. Il restait une session **anonyme vide**, sans `userId`, créée par la régénération :
   express-session enregistre une session régénérée parce que son identifiant a changé. La
   session authentifiée, elle, est bien supprimée. L'attente porte désormais sur cette propriété
   réelle (session authentifiée absente, aucune session restante portant un `userId`). Le point
   est repris en réserve 2.

### Tests non exécutés

- `test_cic_ids2017.py` et `test_phase2_candidates.py`, pour ne pas exécuter la Phase 2 ni
  toucher aux données CIC.
- Aucun essai dans un vrai navigateur ni avec une compilation de production du frontend, pour
  ne pas écrire dans `dist/`. Les tests d'interface utilisent jsdom.
- Aucun test de charge.

## 5. Avant / après

| Scénario | Avant | Après |
|---|---|---|
| `GET /admin/users` authentifié | aucun `Cache-Control` | `no-store`, `Pragma: no-cache` |
| Session sollicitée en continu (24B E4) | valide indéfiniment | refusée à la durée absolue (8 h) |
| `POST /auth/password` (24B E5) | `404` | `204` avec l'ancien mot de passe ; `400` sinon |
| Réinitialisation par l'administrateur (24B E5) | impossible (`400`) | `PUT …/password` : `204`, sessions de la cible fermées |
| Session ouverte sur un autre poste après changement du mot de passe | sans objet | `401` |
| 24 échecs de connexion, 429, rejets CSRF, rétrogradation, désactivation, suppression (24B E6) | **aucune** trace | une ligne JSON par événement, avec auteur, cible et IP |

## 6. Configuration et exploitation

- **Aucune nouvelle variable d'environnement.** La durée absolue (8 h) est une constante, que
  les tests peuvent remplacer par injection.
- **Au déploiement**, toute session ouverte avant ce correctif est refusée une fois
  (`legacy_session`) : les utilisateurs se reconnectent.
- **Journal** : il suffit de rediriger les sorties du processus (`journald`, fichier, SIEM) et
  de filtrer `"type":"ai_soc_security"`. La conservation, la rotation et la protection des
  journaux relèvent du déploiement.
- Comme au Lot 1, `backend/.env` n'a pas été modifié.

## 7. Éléments protégés : preuve d'intégrité

| Vérification | Avant le Lot 2 | Après le Lot 2 |
|---|---|---|
| HEAD | `9fff731` | `9fff731` ; **aucun commit** |
| Index Git | vide | vide |
| `git status` | 31 lignes | uniquement les ajouts du §2 ; toutes les lignes d'avant sont présentes |
| Modèle `.joblib` (SHA-256) | `ab92edd7…7a80` | `ab92edd7…7a80` |
| Diff des fichiers CIC (md5) | `6ae4db76…` | `6ae4db76…` |
| Datasets et expériences Phase 2 (8 888 fichiers, md5 global) | `e5d6d5cb…` | `e5d6d5cb…` |
| `.venv` racine (liste des paquets) | `cb0c1552aa66` | `cb0c1552aa66` |
| `.venv` du service ML | `5b8e4a3d8c95` | `5b8e4a3d8c95` |
| Fichiers Python | — | aucun modifié par le Lot 2 |
| Bases MongoDB, instantané en lecture seule | `37ffbd225df72ffdd1bb8371adab761f96772fde06c82bfc527c5f22286074b7` | identique ; 0 base temporaire restante |
| Seuil et contrat ML | — | non touchés : aucun fichier ML modifié |
| Services | — | FastAPI lancé deux fois (sans secret, puis avec), arrêté à chaque fois ; ports 3000 et 8000 libres ; aucun `uvicorn` restant |
| Secret de test | — | aléatoire, stocké dans le dossier temporaire de la session, jamais affiché, **supprimé** |

## 8. Réserves

1. **Conservation des journaux.** Le journal part sur les sorties du processus. Il n'est pas
   écrit dans MongoDB, ce qui aurait modifié une base existante. Sa conservation, sa rotation et
   sa protection contre l'altération dépendent du déploiement.
2. **Session anonyme résiduelle.** Après une expiration absolue, une session vide sans
   identité peut rester dans le magasin, jusqu'à 30 min d'inactivité. Elle ne donne aucun accès.
3. **Révocation paresseuse.** Une session révoquée reste dans le magasin jusqu'à sa prochaine
   utilisation, où elle est refusée et supprimée, ou jusqu'à son expiration. Elle est
   inutilisable entre-temps.
4. **Politique de mot de passe minimale.** Elle se limite à 12 à 128 caractères, différent du
   mot de passe actuel : ni historique, ni liste de mots de passe compromis, ni changement
   imposé après une réinitialisation (cela demanderait un champ de compte, donc une évolution
   de schéma).
5. **Pas de réinitialisation en libre-service.** Il n'y a pas d'envoi d'email. Un utilisateur
   qui a oublié son mot de passe passe par un administrateur, qui connaît alors le mot de passe
   provisoire.
6. **Données personnelles dans le journal.** Le journal contient des emails (y compris ceux
   saisis pour des comptes inexistants) et des adresses IP. Il faudra définir une durée de
   conservation (RGPD).
7. **Périmètre du journal.** Les changements d'alertes (qui ont leur propre historique), les
   imports réussis et les analyses ne sont pas journalisés comme événements de sécurité. Les
   erreurs 500 restent journalisées comme avant (nom de l'erreur et identifiant).
8. **Limiteurs en mémoire**, comme au Lot 1, y compris le nouveau limiteur de changement de mot
   de passe. Une réinitialisation par l'administrateur ne lève pas un blocage de connexion en
   cours (15 min au plus).
9. **Sessions simultanées non limitées** : un compte peut avoir plusieurs sessions actives. C'est
   le comportement existant, et toutes sont révocables par un changement de mot de passe.
10. **Durée absolue non configurable** par variable d'environnement (8 h codées en dur), pour ne
    pas élargir la configuration.

## 9. Arrêt

Le Lot 2 est terminé. Le Lot 3 n'est pas commencé, et aucun commit n'a été créé. J'attends ton
autorisation explicite.
