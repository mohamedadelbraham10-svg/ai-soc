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

Les statuts sont `open`, `investigating` et `resolved`. Chaque mise à jour de statut ou d’affectation ajoute une entrée d’historique dans la même opération atomique que la modification courante. L’API utilise un index unique sur la référence de prédiction, des index de liste par statut, priorité, analyste et date, ainsi qu’une comparaison optimiste de l’état courant pour détecter les écritures concurrentes.

Toutes les routes `GET /api/v1/alerts` sont accessibles à tout utilisateur authentifié, y compris les viewers. Les changements de statut et d’affectation nécessitent un rôle admin ou analyst; une affectation cible uniquement un compte admin/analyst actif.
