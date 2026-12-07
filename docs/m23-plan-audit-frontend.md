# Mission 23 (reprise) — Plan d'audit complet du frontend

> Préparé en Mission 25B, **pas encore exécuté**. La Mission 23 d'origine (commit `c6ad55f`)
> n'a corrigé que les avertissements oxlint et des courses de requêtes. Elle n'est **pas**
> considérée comme un audit complet.

## Périmètre : routes de `App.tsx`

| Route | Page | Accès attendu |
|---|---|---|
| `/login` | LoginPage | public ; redirection vers `/` si une session existe |
| `/` | HomePage + DashboardSummary | session requise (admin, analyst, viewer) |
| `/imports` | ImportsPage | session requise ; envoi de fichier réservé à admin et analyst |
| `/events`, `/events?eventId=…` | EventsPage (liste, filtres, panneau de détail) | session requise ; « Analyser » réservé à admin et analyst |
| `/events/:eventId` | EventDetailPage | session requise |
| `/predictions`, `/predictions?eventId=…` | PredictionsPage | session requise ; suppression réservée à admin |
| `/predictions/:predictionId` | PredictionDetailPage | session requise |
| `/alerts`, `/alerts/:alertId` | AlertsPage (liste, détail, commentaires, statut, affectation) | session requise ; actions selon le rôle |
| `/admin` | AdminPage | admin uniquement (RequireAdmin) |
| `*` | redirection vers `/` | — |

## Grille de contrôle (pour chaque page)

1. **Navigation** : liens entrants et sortants, retour, liens profonds rechargés à froid,
   routes inconnues, identifiants invalides dans l'URL.
2. **Rôles** : affichage et masquage des actions pour admin, analyst et viewer. La réponse 403
   de l'API doit être gérée même si un bouton est affiché par erreur.
3. **États** : chargement, vide, erreur API (400, 401, 403, 404, 409, 422, 500, 503, réseau),
   session expirée en cours d'utilisation.
4. **Interactions** :
   - formulaires (validation, double soumission, champs bornés) ;
   - filtres et pagination (« Charger plus », pages numérotées des alertes) ;
   - confirmations (suppression de prédiction) ;
   - commentaires, transitions de statut, affectation, réouverture d'une alerte.
5. **Messages** : français, cohérents ; aucun message ne présente une anomalie comme une
   attaque confirmée.
6. **Responsive** : largeurs 360, 768 et 1280 px ; tableaux défilants ; formulaires
   utilisables au clavier.
7. **Accessibilité de base** : libellés de champs, rôles `status` et `alert`, focus visible,
   contraste.

## Méthode proposée

- Revue de code page par page, à partir de la grille.
- Tests Vitest et Testing Library pour chaque défaut corrigé (régression).
- Contrôle visuel dans un navigateur : il demande de démarrer les services (frontend, backend,
  FastAPI) sur une base de test isolée, **avec autorisation explicite**. Jamais sur
  `ai_soc_dev`.
- Classement des constats : P0 à P3. Corrections ciblées, sans nouvelle fonctionnalité.

## Livrables

Un rapport de constats, les corrections avec leurs tests, la liste de ce qui n'a pas pu être
vérifié et un commit séparé (après autorisation).
