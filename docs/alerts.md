# Gestion des alertes

Une alerte est créée après la persistance d’une prédiction dont `result.anomaly` vaut `true`. Les prédictions normales n’en créent pas. `predictionId` porte un index MongoDB unique et la création utilise un upsert : une nouvelle tentative de traitement d’une même prédiction retrouve l’alerte existante. Les prédictions ne sont ni modifiées ni remplacées. Une nouvelle exécution d’analyse du même événement réutilise sa prédiction persistée et peut retenter la création de l’alerte après un échec; un événement distinct peut produire une autre prédiction, même si ses caractéristiques sont identiques.

Une alerte décrit un **signal d’anomalie**, pas une attaque confirmée. Le score n’est pas une probabilité ni une mesure de sévérité métier.

### Priorité de triage (Mission 25B)

Le score d’Isolation Forest est compris entre 0 et 1, et une alerte n’existe que si `score > threshold`. La plage utile ]threshold, 1] est découpée en quatre parts égales. La priorité dépend de la position du score dans cette plage : `(score − threshold) / (1 − threshold)`.

| Priorité | Position dans ]threshold, 1] | Score correspondant avec le seuil actuel (0,5567) |
|---|---:|---:|
| Low | moins de 25 % | moins de 0,6675 |
| Medium | de 25 % inclus à 50 % exclu | de 0,6675 à 0,7783 |
| High | de 50 % inclus à 75 % exclu | de 0,7783 à 0,8892 |
| Critical | 75 % ou plus | 0,8892 ou plus |

**C’est une heuristique de triage, pas une gravité validée** : aucun jeu de données étiqueté ne relie ces niveaux à l’impact réel d’un incident. Elle ne modifie ni le score, ni le seuil, ni la décision du modèle. Un score non fini, un seuil non fini ou égal à 1, ou un score qui ne dépasse pas le seuil donnent `low`.

Avec le modèle de démonstration actuel, entraîné sur des données synthétiques, les scores observés ne dépassent pas environ 0,80 (20 000 entrées aléatoires et extrêmes testées en Mission 25B). `High` est donc rare et `Critical` n’est pas atteignable en pratique. C’est une propriété de ce modèle ; le découpage ne lui est pas ajusté.

**Alertes existantes.** La priorité est calculée **une seule fois, à la création** de l’alerte, puis enregistrée. Elle n’est pas recalculée. Les alertes créées avant la Mission 25B gardent la priorité de l’ancienne règle, qui utilisait des marges fixes de 0,10, 0,25 et 0,50. Dans la base de développement, 2 alertes sur 4 seraient `low` avec la nouvelle règle mais restent `medium`. Un recalcul demanderait une migration explicitement autorisée.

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
