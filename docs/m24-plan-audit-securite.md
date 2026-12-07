# Mission 24 (reprise) — Plan d'audit de sécurité complet

> Préparé en Mission 25B, **pas encore exécuté**. La Mission 24 d'origine (commit `e627044`)
> n'a traité que les dépendances npm vulnérables. Elle n'est **pas** considérée comme un audit
> de sécurité complet.

## Règles

- Audit **défensif** uniquement.
- Aucun test destructif sur `ai_soc_dev`. Les essais dynamiques se font sur une base de test
  isolée, avec autorisation.
- Aucun secret affiché dans les rapports : les valeurs de `.env` ne sont jamais recopiées.
- Classement des constats : P0 critique, P1 élevé, P2 moyen, P3 faible.

## Points de contrôle

| Domaine | Éléments à vérifier |
|---|---|
| Mots de passe | Paramètres argon2id, politique de longueur, comptes désactivés, message d'erreur de connexion uniforme, limitation des tentatives (`loginLimit`) |
| Sessions et cookies | `httpOnly`, `secure` en production, `sameSite=lax`, durée, rotation à la connexion, invalidation à la déconnexion et à la désactivation d'un compte, intégrité du magasin de sessions (HMAC) |
| Contrôle d'accès | `requireAuthentication` et `requireRole` sur **chaque** route (admin, alerts, analysis, imports, predictions, events, dashboard) ; accès direct par identifiant (IDOR) ; dernier administrateur actif |
| CSRF | `requireSameOrigin` : en-tête `Origin` et en-tête de garde, méthodes couvertes, comportement si `Origin` est absent |
| Imports | Taille maximale (25 Mio), refus des ZIP, UTF-8 strict, caractères de contrôle, nombre de lignes, profils autorisés, nettoyage en cas d'échec |
| Injection MongoDB | Validation zod `.strict()`, refus des opérateurs `$` dans les entrées, filtres construits côté serveur, `ObjectId` validés |
| XSS | Rendu React sans `dangerouslySetInnerHTML`, affichage des champs importés (messages, types), en-têtes `helmet` (CSP) |
| Exposition des erreurs | Gestionnaire d'erreurs Express : aucune pile d'appels ni message interne en réponse ; journaux sans données sensibles |
| Secrets et environnement | `.env` hors dépôt (`.gitignore`), longueur minimale des secrets, `.env.example` sans valeur réelle, sauvegardes hors dépôt |
| CORS | Aucune ouverture CORS sur Express ni sur FastAPI ; origine du frontend fixée par `FRONTEND_ORIGIN` |
| Service ML | Écoute sur le bouclage local uniquement (`AI_SOC_ML_API_URL` validée en Mission 25B) ; absence d'authentification documentée ; artefact `joblib` de confiance |
| Configuration de production | `NODE_ENV=production`, route de test désactivée, cookies `secure`, HTTPS derrière un proxy (`trust proxy`), en-têtes de sécurité, liaison sur 127.0.0.1 |
| Dépendances | `npm audit` (0 vulnérabilité en Mission 24), `pip-audit` côté FastAPI à évaluer, fichiers de verrouillage |

## Méthode proposée

1. Revue de code ciblée, domaine par domaine, avec preuve (fichier et ligne) pour chaque
   constat.
2. Tests automatisés de non-régression pour chaque correction (Supertest et Vitest).
3. Essais dynamiques non destructifs sur une base isolée, après autorisation.
4. Rapport classé P0 à P3, avec les corrections proposées. Les corrections sont appliquées
   seulement après validation.
