# Gestion des alertes

Une alerte est créée après la persistance d’une prédiction dont `result.anomaly` vaut `true`. Les prédictions normales n’en créent pas. `predictionId` porte un index MongoDB unique et la création utilise un upsert : une nouvelle tentative de traitement d’une même prédiction retrouve l’alerte existante. Les prédictions ne sont ni modifiées ni remplacées. Une nouvelle exécution d’analyse du même événement réutilise sa prédiction persistée et peut retenter la création de l’alerte après un échec; un événement distinct peut produire une autre prédiction, même si ses caractéristiques sont identiques.

Une alerte décrit un **signal d’anomalie**, pas une attaque confirmée. Le score n’est pas une probabilité ni une mesure de sévérité métier. Pour aider au triage, la priorité opérationnelle compare `score - threshold` :

| Priorité | Marge du score au-dessus du seuil |
|---|---:|
| Low | inférieure à `0.10` |
| Medium | de `0.10` inclus à `0.25` exclu |
| High | de `0.25` inclus à `0.50` exclu |
| Critical | supérieure ou égale à `0.50` |

Cette règle fixe ne prédit pas l’impact d’un incident; elle ne sert qu’au triage et ne modifie pas la décision du modèle. Toute anomalie signalée dont la marge est négative ou faible reste de priorité Low.

Les statuts sont `open`, `investigating` et `resolved`. Les transitions sont `open` → `investigating`, `investigating` → `resolved` ou `open`, et `open` → `resolved` avec une justification. Une alerte résolue ne peut plus recevoir de modification ordinaire; l’action explicite de réouverture la replace en investigation.

Erreurs du workflow (HTTP 409 sauf mention) : `ALERT_RESOLVED` pour tout changement de statut, commentaire ou affectation sur une alerte résolue (Mission 22B) ; `INVALID_TRANSITION` pour une transition refusée, par exemple vers le statut actuel ; `ALERT_NOT_RESOLVED` pour une réouverture d’alerte non résolue ; `NO_CHANGE` pour une affectation identique ; `JUSTIFICATION_REQUIRED` (400) pour une résolution directe sans justification ; `INVALID_ASSIGNEE` (400) pour un compte qui n’est pas un analyste actif.

Les affectations peuvent être créées ou remplacées par un admin ou un analyst, mais seules les personnes ayant un compte analyst actif peuvent être désignées. L’alerte conserve l’analyste courant, l’acteur de l’affectation et sa date.

Les commentaires d’investigation sont des entrées distinctes stockées dans le document MongoDB de l’alerte. Ils contiennent l’identifiant de l’alerte, le texte (1 à 2000 caractères après suppression des espaces de bord), l’auteur et la date. Les entrées d’historique indiquent aussi l’action, l’acteur, la date et les valeurs pertinentes avant/après. Une mutation pousse l’historique avec la modification de l’alerte et utilise une comparaison optimiste afin de ne pas perdre de commentaires ou d’actions concurrents. Les alertes historiques sans type d’action explicite restent lisibles; leur action est inférée à partir des champs déjà enregistrés.

Toutes les routes de lecture sont accessibles à tout utilisateur authentifié, y compris les viewers. Les mutations exigent un rôle admin ou analyst, une session et la protection Origin/CSRF globale. Les événements et prédictions référencés ne sont jamais modifiés par le workflow. Les statistiques dashboard d’alertes sont agrégées à partir des alertes présentes dans MongoDB.

Routes de workflow :

- `PATCH /api/v1/alerts/:alertId/assignment` : affecter, réaffecter ou retirer une affectation;
- `PATCH /api/v1/alerts/:alertId/status` : effectuer une transition autorisée;
- `POST /api/v1/alerts/:alertId/comments` : ajouter un commentaire;
- `POST /api/v1/alerts/:alertId/reopen` : rouvrir explicitement une alerte résolue;
- `GET /api/v1/alerts/:alertId/history` : consulter l’historique chronologique.
