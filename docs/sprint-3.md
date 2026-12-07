# Sprint 3 — contrats et consultation des événements

Ce document fige le contrat des étapes 1 à 4 du Sprint 3. L’API d’événements est en lecture seule. Les profils, parseurs et données existants du Sprint 2 restent inchangés.

## `GET /api/v1/events`

Réponse :

```json
{
  "events": [
    {
      "id": "66f2a4b8c123456789012345",
      "importId": "66f2a4b8c123456789012300",
      "recordNumber": 12,
      "profile": "network-flow-v1",
      "kind": "network_flow",
      "observedAt": "2026-09-25T10:00:00.000Z",
      "ingestedAt": "2026-09-25T10:01:00.000Z",
      "source": { "ip": "192.0.2.10", "port": 51514 },
      "destination": { "ip": "198.51.100.20", "port": 443 },
      "protocol": "tcp",
      "flow": { "bytes": 1400, "packets": 12, "durationMs": 82.5 }
    }
  ],
  "nextCursor": null
}
```

Chaque entrée expose uniquement `id`, `importId`, `recordNumber`, `profile`, `kind`, `observedAt`, `ingestedAt`, `source`, `destination`, `protocol`, `flow` et `event`. Les sous-objets absents sont omis. Les identifiants sont des chaînes ObjectId hexadécimales et les dates des chaînes ISO 8601 UTC. Aucun champ MongoDB interne ni contenu brut n’est exposé.

`GET /api/v1/events/:eventId` renvoie `{ "event": <même représentation> }`. Un identifiant mal formé renvoie `400 INVALID_EVENT_ID`; un identifiant valide sans document renvoie `404 EVENT_NOT_FOUND`.

## Filtres et pagination

`GET /api/v1/events` accepte uniquement les paramètres suivants. Tout autre paramètre renvoie `400 INVALID_QUERY`.

| Paramètre | Contrainte |
|---|---|
| `profile` | `network-flow-v1` ou `security-event-v1` |
| `kind` | `network_flow` ou `security_event` |
| `importId` | ObjectId hexadécimal de 24 caractères |
| `protocol` | `tcp`, `udp`, `icmp`, `icmpv6` ou `other` |
| `severity` | `info`, `low`, `medium`, `high` ou `critical` |
| `eventType` | Texte exact de 1 à 100 caractères |
| `sourceIp`, `destinationIp` | Adresse IPv4/IPv6 exacte, sans expression régulière |
| `from`, `to` | Date ISO 8601 avec fuseau ; si les deux existent, `from` doit être inférieur ou égal à `to` ; bornes inclusives |
| `limit` | Entier de 1 à 50, défaut 20 |
| `before` | ObjectId hexadécimal de 24 caractères ; curseur exclusif |

Les résultats sont triés par `_id` décroissant, ordre stable d’ingestion. La requête demande `limit + 1` documents pour établir `nextCursor`, qui contient l’identifiant du dernier événement de la page affichée. Une page finale renvoie `nextCursor: null`. Les filtres sont transformés champ par champ en critères MongoDB fixes ; aucun objet de requête fourni par le client n’est transmis au pilote.

## Étape 4 — préparation des données et preprocessing ML

### Contrat versionné `ai-soc-flow-v1`

Le contrat ML est indépendant des lignes CSV/JSONL et des profils d’import. Il décrit exactement six features brutes :

| Feature | Type et validation | Mapping depuis un événement normalisé |
|---|---|---|
| `source_port` | entier de 0 à 65535, ou `null` | `source.port` |
| `destination_port` | entier de 0 à 65535, ou `null` | `destination.port` |
| `bytes` | entier positif ou nul, représentable comme `float` fini, ou `null` | `flow.bytes` |
| `packets` | entier positif ou nul, représentable comme `float` fini, ou `null` | `flow.packets` |
| `duration_ms` | nombre fini positif ou nul, ou `null` | `flow.durationMs` |
| `protocol` | chaîne, catégorie connue ou inconnue, ou `null` | `protocol` |

Exemple du contrat :

```json
{
  "contract": "ai-soc-flow-v1",
  "source_port": 51514,
  "destination_port": 443,
  "bytes": 1400,
  "packets": 12,
  "duration_ms": 82.5,
  "protocol": "tcp"
}
```

Le champ `contract` est obligatoire et doit valoir exactement `ai-soc-flow-v1`. Les six propriétés peuvent être omises ou valoir `null` pour représenter une donnée absente. Les propriétés supplémentaires sont refusées. Le schéma de contrat n’est pas lié aux profils d’import ; l’adaptateur d’événement est, lui, limité à `profile: network-flow-v1` et `kind: network_flow`.

Seules les six features listées sont lues par l’adaptateur. `source.ip`, `destination.ip`, les identifiants d’événement/import/utilisateur, les horodatages, les champs `event`, les messages, tout texte libre et toute autre propriété ne sont pas copiés dans le contrat ni dans le vecteur final. Aucun document ni schéma de `network_events` n’est modifié.

### Preprocessing déterministe

La version explicite du preprocessing est `ai-soc-flow-v1`. Les cinq valeurs numériques sont converties en `float` sans mise à l’échelle dépendante d’un jeu d’entraînement. Une valeur numérique absente ou `null` devient `0.0` et reçoit un indicateur dérivé `<feature>__missing` à `1.0` ; une valeur présente reçoit l’indicateur `0.0`. Les valeurs zéro réelles restent ainsi distinguables des valeurs imputées.

Les protocoles sont normalisés par suppression des espaces périphériques et conversion en minuscules. Le one-hot utilise toujours cet ordre fixe : `tcp`, `udp`, `icmp`, `icmpv6`, `other`, `unknown`, `missing`. Une chaîne qui ne correspond pas à une catégorie connue active `protocol__unknown` ; `null` ou une propriété absente active `protocol__missing`. Le texte d’un protocole inconnu n’est jamais ajouté au vecteur.

Le vecteur contient toujours 17 nombres finis, dans cet ordre :

1. Les cinq valeurs : `source_port`, `destination_port`, `bytes`, `packets`, `duration_ms`.
2. Les cinq indicateurs manquants, dans le même ordre et suffixés `__missing`.
3. Les sept colonnes one-hot `protocol__tcp`, `protocol__udp`, `protocol__icmp`, `protocol__icmpv6`, `protocol__other`, `protocol__unknown`, `protocol__missing`.

Le même contrat d’entrée produit le même ordre de colonnes et le même vecteur. Aucun vocabulaire n’est construit à partir de l’ordre des données reçues.

### Limites actuelles

Cette étape prépare et teste les données pour le profil `network-flow-v1` uniquement. Elle n’entraîne aucun modèle et n’expose aucun modèle, service web ou endpoint de prédiction. Aucun résultat n’est stocké. Il n’y a ni normalisation apprise, ni imputation ajustée sur un jeu de données, ni détection automatique de dérive ; le protocole est limité au mapping one-hot documenté.

## Format de réponse d’analyse

POST /api/v1/analysis renvoie directement la réponse validée de FastAPI :

    {
      "contract": "ai-soc-flow-v1",
      "model": "isolation-forest-v1",
      "prediction": { "anomaly": false, "score": 0.12, "threshold": 0.5 }
    }

Le score est -score_samples(X), le seuil -offset_, et le signal vaut anomalie si le score est strictement supérieur au seuil. Une anomalie signifie seulement un comportement atypique selon ce modèle; ce n’est pas une confirmation d’attaque. L’analyse n’est pas associée ni persistée à un événement dans cette étape.

## Permissions et stockage

Les trois rôles authentifiés (`admin`, `analyst`, `viewer`) peuvent lire la liste et le détail. Un visiteur reçoit `401`. Les routes ne modifient et ne suppriment aucun événement. Les index présents restent en place ; cette étape n’ajoute aucun index.

## Étape 5 — baseline ML offline (Isolation Forest)

### Données et labels

L'inspection du dépôt a trouvé `backend/test/fixtures/imports/network-flow-valid.csv` avec deux lignes de fixture destinées à valider l'import. Ce fichier ne contient aucun label et son volume n'est pas suffisant pour entraîner une baseline. Aucun autre dataset annoté avec une correspondance vérifiable vers `ai-soc-flow-v1` n'est présent. Ces fixtures ne sont pas utilisées pour l'entraînement. Aucun accès MongoDB n'est effectué et `network_events` n'est pas modifié.

La seule source d'entraînement prévue est le générateur déterministe dans `services/ml-api/src/ai_soc_ml/synthetic_demo.py`. Il produit 256 contrats de flux `SYNTHETIC/DEMO` avec la graine `20260928`. Ce sont des exemples artificiels de développement, sans labels et sans prétention de représenter le trafic réel. Ils ne sont ni lus depuis ni mélangés avec les données MongoDB.

### Modèle et preprocessing

La baseline est `isolation-forest-v1`, un détecteur non supervisé de signal d'anomalie. Elle réutilise `preprocess_features` sans modifier le preprocessing validé : vecteur de 17 valeurs, dans l'ordre déjà documenté à l'étape 4. Les features brutes proviennent uniquement des six champs autorisés : `source_port`, `destination_port`, `bytes`, `packets`, `duration_ms` et `protocol`. Aucune adresse IP, aucun identifiant, horodatage, message ou texte libre n'entre dans le vecteur.

Paramètres fixés dans le script :

| Paramètre | Valeur |
|---|---:|
| `n_estimators` | 100 |
| `max_samples` | `auto` (256 pour ce dataset) |
| `contamination` | 0.05 |
| `max_features` | 1.0 |
| `bootstrap` | `false` |
| `n_jobs` | 1 |
| `random_state` | 42 |

L'artifact contient le nom et la version du modèle, `ai-soc-flow-v1`, la version du preprocessing `ai-soc-flow-v1`, l'ordre fixe des features, les paramètres, la source des données et la version de scikit-learn. Le chemin de sortie versionné est `services/ml-api/models/isolation_forest_ai-soc-flow-v1_v1.joblib`.

### Prédiction et score

`BaselinePredictor.predict` accepte un objet de contrat strict et retourne :

```json
{
  "model": { "name": "isolation-forest", "version": "v1" },
  "feature_contract_version": "ai-soc-flow-v1",
  "preprocessing_version": "ai-soc-flow-v1",
  "result": {
    "prediction": 1,
    "label": "normal",
    "anomaly_score": 0.0,
    "threshold": 0.0
  }
}
```

Les valeurs numériques d'exemple ci-dessus illustrent le format; les vrais scores dépendent du modèle ajusté. `prediction` reprend la sortie Isolation Forest (`1` normal, `-1` anomalie). `anomaly_score` vaut `-score_samples(X)`, donc un score plus élevé indique un signal plus atypique. Le seuil est `-offset_`, déterminé par `contamination=0.05`; la règle est anomalie si `anomaly_score > threshold`, sinon normal. Une anomalie est un signal du modèle et ne confirme jamais une attaque.

### Évaluation offline et reproductibilité

Comme ces données ne comportent pas de vérité terrain, aucune accuracy, precision, recall ou F1 n'est calculée. Le script rapporte les 256 échantillons scorés, le nombre et la proportion de sorties anomalie, les quantiles et extrêmes des scores, les paramètres et la graine. Il vérifie les scores et leur seuil, réentraîne le modèle avec la même configuration, puis sauvegarde sous un nom temporaire, recharge le modèle et compare les sorties sur les 256 exemples. Le fichier final n'est publié par renommage atomique qu'après la réussite de toutes ces validations; en cas d'erreur, le fichier temporaire est supprimé et aucun nouvel artifact final n'est publié.

**État de reprise : étape 5 terminée et validée.** Sous WSL 2 / Ubuntu 24.04.5 avec Python 3.12.3 dans .venv-wsl, NumPy 2.5.3, SciPy 1.18.1 et scikit-learn 1.9.1 sont installés. Les tests preprocessing (12 tests et 11 sous-tests), baseline (8 tests) et l’entraînement sur les 256 exemples synthétiques ont réussi. L’artifact models/isolation_forest_ai-soc-flow-v1_v1.joblib existe. L’ancien .venv Windows a été conservé.

La règle validée est anomaly_score = -score_samples(X), threshold = -offset_, anomalie si anomaly_score > threshold. La configuration reste random_state=42, n_estimators=100, max_samples=auto, contamination=0.05, n_jobs=1.

### Limites et périmètre

La baseline a été entraînée uniquement sur 256 exemples synthétiques de démonstration sans labels; ses scores ne mesurent pas la qualité de détection sur du trafic réel. Le service de l’étape 6 charge l’artifact existant et ne réentraîne pas le modèle. La route d’analyse ne persiste aucun résultat et aucun document ou index MongoDB n’est modifié.

## Étape 6 — service FastAPI et prédiction contrôlée

### Service ML interne

FastAPI se trouve dans services/ml-api/src/ai_soc_ml/api.py. À son démarrage, il charge une seule fois models/isolation_forest_ai-soc-flow-v1_v1.joblib, vérifie sa compatibilité au moyen du chargeur existant et échoue clairement si l’artifact est absent ou invalide. Il n’entraîne jamais le modèle. Le service ne communique pas avec MongoDB et n’ouvre pas d’accès navigateur/CORS.

Lancer depuis WSL dans services/ml-api :

    source .venv-wsl/bin/activate
    uvicorn ai_soc_ml.api:app --host 127.0.0.1 --port 8000

- GET /health retourne l’état du service, isolation-forest-v1 et le preprocessing ai-soc-flow-v1, sans chemin local.
- POST /predict attend le contrat { "contract": "ai-soc-flow-v1", "features": { ... } }. features accepte uniquement source_port, destination_port, bytes, packets, duration_ms, protocol; une feature absente ou null suit le preprocessing existant. Les champs inconnus, types invalides et contrats inconnus sont refusés.
- La réponse contient contract, model et prediction avec anomaly, score, threshold.

### Relais Express

Le navigateur reste connecté à Express. POST /api/v1/analysis exige une session et les protections d’origine/CSRF existantes; seuls admin et analyst peuvent demander une prédiction. Express valide strictement le contrat, envoie seulement les six features à http://127.0.0.1:8000/predict, vérifie la réponse, puis la relaie. Une indisponibilité ou réponse invalide du service ML devient 503 ML_SERVICE_UNAVAILABLE. Cette étape n’ajoute ni collection de prédictions ni écriture MongoDB.

## Étape 7 — persistance et consultation des prédictions

### Analyse d’un événement et persistance

React envoie uniquement `eventId` à `POST /api/v1/analysis`. Cette route exige une session et le rôle `admin` ou `analyst`, relit l’événement dans `network_events`, et n’autorise l’analyse que pour un événement `network-flow-v1` de type `network_flow`. Express construit lui-même le contrat `ai-soc-flow-v1` à partir des six champs autorisés, puis appelle FastAPI. Les IP et autres champs bruts ne sont pas envoyés au modèle.

Le flux est :

```text
React
→ Express POST /api/v1/analysis
→ FastAPI /predict
→ Isolation Forest
→ résultat validé
→ MongoDB predictions
→ React
```

Une réservation MongoDB atomique avec index unique sur `eventId` accorde le droit d’appeler le modèle à une seule requête à la fois pour un même événement. Chaque acquisition incrémente sa génération; le token, la génération, l’état et le bail non expiré protègent le renouvellement et la publication du résultat ML. Les autres requêtes reçoivent `409 ANALYSIS_IN_PROGRESS` et `Retry-After: 1`; des événements différents restent indépendants. Le résultat publié est conservé dans la réservation avant la matérialisation idempotente de la prédiction. Après un crash à cette étape, une reprise matérialise ce résultat sans rappeler le modèle. La réservation suit les états `pending`, `running`, `completed` et `failed`; son bail est renouvelé pendant le traitement et peut être repris après expiration ou échec sans effacer un résultat publié. Un événement dont l’import est encore en cours ou a échoué est refusé avec `409 IMPORT_NOT_COMPLETED`, sans appel au modèle (Mission 22). FastAPI indisponible ou invalide produit `503 ML_SERVICE_UNAVAILABLE`; si MongoDB ne peut pas matérialiser le résultat, Express retourne `500 PREDICTION_PERSISTENCE_FAILED`. Une analyse acceptée retourne `201` avec la prédiction enregistrée, y compris son identifiant, l’événement, le modèle et sa version, le résultat, sa date et l’identifiant du compte initiateur. Une relance réutilise la prédiction et reprend au besoin la création idempotente de l’alerte.

La collection `predictions` contient `_id`, `eventId`, `importId`, `model`, `modelVersion`, `preprocessingVersion`, `result` (`anomaly`, `score`, `threshold`), `createdAt` et `triggeredBy`. Les références sont des ObjectId MongoDB et les dates sont stockées en UTC. `triggeredBy` contient uniquement l’identifiant utilisateur déjà utilisé par les sessions. Aucun IP, payload brut ou copie de `network_events` n’est enregistré. La collection existante `network_events` et son contrat ne sont pas modifiés.

Les index sont `{ eventId: 1, createdAt: -1 }`, `{ createdAt: -1 }` et `{ importId: 1, createdAt: -1 }`. Le dernier soutient le filtre de consultation par import.

### Consultation

`GET /api/v1/predictions` et `GET /api/v1/predictions/:predictionId` sont accessibles aux rôles authentifiés `admin`, `analyst` et `viewer`. Les prédictions sont en lecture seule. La liste accepte les filtres `eventId`, `importId`, `anomaly`, `from`, `to`, ainsi que `limit` et `before` pour la pagination cursor-based. `from` et `to` filtrent `createdAt`; tout paramètre supplémentaire ou opérateur MongoDB est refusé. Le curseur représente la paire date de création et ObjectId, triée par date décroissante. Une page retourne `items` et `nextCursor`.

Le flux de lecture est :

```text
React
→ Express GET /api/v1/predictions
→ MongoDB predictions
→ React
```

La page Prédictions montre l’événement lié, le résultat, le score, le seuil, le modèle et sa version, la date et l’identifiant de l’initiateur. Le lien d’événement ouvre son détail; la page Events donne accès aux prédictions associées. Seuls `admin` et `analyst` voient l’action Analyser.

Une prédiction `anomaly: true` est affichée comme « Signal d’anomalie » ou comportement atypique. Ce signal provient du modèle et ne constitue pas une confirmation d’attaque.

## Étape 8 — synthèse et exploitation des résultats

### Dashboard

La page d’accueil présente les compteurs issus des collections existantes : événements, prédictions, signaux d’anomalie et résultats normaux. `GET /api/v1/dashboard/summary` est une route authentifiée qui utilise `countDocuments` et une agrégation MongoDB; les listes paginées ne fournissant pas de totaux, cette route évite de télécharger tout l’historique dans le navigateur. Elle n’ajoute ni collection ni index. Quand événements et prédictions sont tous deux absents, l’interface affiche « Aucune donnée disponible ». Les compteurs sont calculés sur les documents réels, sans données de démonstration.

### Détails Event et Prediction

Le détail d’un événement charge ses prédictions associées par `eventId`. La plus récente montre son résultat, score, seuil, modèle et date; chaque entrée mène au détail de prédiction. Après une analyse, l’interface rafraîchit la liste et met en avant le nouveau résultat. Les rôles `admin` et `analyst` disposent du bouton « Analyser »; `viewer` peut consulter les prédictions sans lancer d’analyse.

Le détail d’une prédiction est chargé avec `GET /api/v1/predictions/:predictionId` et fournit un lien retour vers l’événement. L’explication du résultat reprend la règle du modèle : si `score > threshold`, le résultat est un signal d’anomalie et décrit un comportement atypique; si `score <= threshold`, aucun signal d’anomalie n’a été produit. Le score n’est pas une probabilité d’attaque. Un signal ne confirme pas une attaque.

### Flux complet et validation

```text
React Events → Express POST /api/v1/analysis → FastAPI /predict
→ preprocessing ai-soc-flow-v1 → Isolation Forest isolation-forest-v1
→ Express valide le résultat → MongoDB predictions → React affiche le résultat
→ GET /api/v1/predictions et GET /api/v1/predictions/:predictionId
```

Le parcours E2E du dépôt, activé par `AI_SOC_E2E=1` avec `AI_SOC_MONGODB_TEST_URI` et FastAPI disponible sur `127.0.0.1:8000`, vérifie l’authentification, l’analyse par le service ML réel, la persistance, les routes de consultation, les compteurs et l’absence de modification de `network_events`. Les autres tests couvrent aussi le refus viewer, le 401, l’événement absent, les erreurs FastAPI et l’absence de prédiction partielle.
