# Sprint 1 — Socle et authentification

## Résultat attendu

Une application locale React/TypeScript communique avec une API Express/TypeScript. Les utilisateurs sont stockés dans MongoDB, l’authentification repose sur des sessions serveur, et le backend applique les rôles `admin`, `analyst` et `viewer`.

## Organisation

- `frontend/` : interface React, formulaire de connexion, routes protégées et proxy Vite.
- `backend/` : API Express, configuration, accès MongoDB, modules `auth`, `admin` et `health`.
- `docs/` : documentation du projet et décisions techniques.
- Les tests sont placés près du projet testé ; aucun dossier de tests racine n’est requis pour ce sprint.

## Décisions techniques

- `express-session` utilise `connect-mongo`, jamais son stockage mémoire par défaut.
- L’identifiant de session reste opaque côté navigateur. `connect-mongo` stocke une clé HMAC-SHA-256 de cet identifiant, avec une clé secrète locale.
- La session contient uniquement `userId`. Le backend relit le rôle et l’état du compte lors d’une route protégée.
- L’identifiant de session est renouvelé après une connexion réussie et détruit lors de la déconnexion.
- Le cookie `ai-soc.sid` est HttpOnly, SameSite=Lax et limité au chemin `/`. Secure est activé en production HTTPS.
- Les requêtes qui changent l’état doivent avoir l’origine frontend exacte et l’en-tête `X-CSRF-Guard: 1`. Les GET ne changent jamais l’état.
- Argon2id sert au hachage des mots de passe. Aucun compte par défaut ni mot de passe en clair n’est ajouté au dépôt.
- Le bootstrap interactif valide le courriel, le nom affiché et la longueur du mot de passe. Il n’inscrit aucun administrateur ni mot de passe par défaut.
- Le proxy Vite conserve le préfixe `/api/v1` ; Express monte le routeur sur le même préfixe.

## Critères de fin

1. Frontend et backend démarrent en suivant le README.
2. `/api/v1/health` répond `200` si MongoDB répond, `503` sinon.
3. Le bootstrap interactif crée un administrateur ; la base ne reçoit que son hash.
4. Une connexion correcte pose un cookie de session et donne accès à `/auth/me`.
5. Un login incorrect retourne toujours le même message et le statut `401`.
6. Un visiteur reçoit `401` sur une route protégée ; un utilisateur authentifié sans rôle admin reçoit `403` sur `/admin/status`.
7. La déconnexion invalide l’ancienne session côté serveur.
8. Les tests du backend et du frontend, la compilation TypeScript (y compris celle des tests) et le build Vite réussissent.

## Portée des tests

Les tests backend utilisent des implémentations mémoire injectées pour tester les réponses HTTP, les rôles, la rotation et l’expiration des sessions. Ils exercent également `connect-mongo` avec une fausse collection pour vérifier la dérivation HMAC et les opérations de session. En complément, le serveur MongoDB local a répondu au ping, l’API a démarré, ses index ont été créés et le proxy Vite a relayé les requêtes. Après le bootstrap, le login avec le compte admin réel et l’accès à l’espace administrateur ont été confirmés. La restauration de la session après rechargement de l’interface reste à vérifier.
