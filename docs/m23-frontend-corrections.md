# Mission 23 — Corrections du frontend

## Objet

Supprimer les avertissements oxlint du frontend et corriger les courses de requêtes
qu'ils révélaient. Aucun changement d'API, de backend, de base MongoDB ni du module ML.

## Modèle retenu : état rangé par clé

Chaque résultat asynchrone est stocké avec la clé qui l'a produit : les filtres sérialisés
pour une liste, ou l'identifiant pour un détail. L'état « chargement » est déduit pendant
le rendu (clé stockée différente de la clé courante). C'est le modèle déjà utilisé par la
page Alertes.

Conséquences :

- aucune remise à zéro synchrone dans les effets (règle `react/set-state-in-effect`) ;
- une réponse arrivée après un changement de filtres ou de sélection est ignorée.

## Défauts corrigés

| Page | Défaut | Correction |
|---|---|---|
| Événements, Prédictions | « Charger plus » : une page arrivée après un changement de filtres était ajoutée à la nouvelle liste, et son curseur la remplaçait. | La page n'est ajoutée qu'à la liste de la clé qui l'a demandée. |
| Prédictions | Suppression : la liste rafraîchie avec les anciens filtres pouvait remplacer la liste des nouveaux filtres. | Le rafraîchissement est lié à la clé des filtres. |
| Événements (panneau `?eventId=`) | Une analyse terminée après un changement de sélection écrivait ses prédictions dans le panneau d'un autre événement. | Le résultat n'est appliqué que si l'événement analysé est toujours sélectionné. |
| Détail d'événement, Détail de prédiction | Quand l'identifiant de l'URL changeait, les données ou l'erreur de l'élément précédent restaient affichées. Sans identifiant, le chargement ne se terminait jamais. | Les données sont rangées par identifiant ; un identifiant manquant affiche une erreur. |
| Administration | Remise à zéro synchrone dans l'effet de chargement initial. | Le chargement initial ne fait plus d'écriture synchrone ; il ignore la réponse si la page a été quittée. |

## Rechargement à chaud

`useAuth`, `AuthContext` et le type `SessionUser` ont été déplacés de `App.tsx` vers
`src/lib/auth.ts`, pour que `App.tsx` n'exporte plus que des composants
(règle `react/only-export-components`).

## Tests

Trois tests ont été ajoutés :

- `EventsPage.test.tsx` : une page suivante arrivée après un changement de filtres est
  ignorée ;
- `EventsPage.test.tsx` : le panneau `/events?eventId=…` s'ouvre, permet l'analyse,
  puis se ferme ;
- `PredictionsPage.test.tsx` : une page suivante arrivée après un changement de filtres
  est ignorée.

Les deux tests de course échouent si la garde par clé est retirée : ils ont été vérifiés
en désactivant temporairement cette garde.
