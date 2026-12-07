# Mission 25B — Corrections ciblées après l'audit du module IA

Aucun de ces éléments n'a été modifié : modèle Isolation Forest, fichier `.joblib`, seuil,
contrat d'entrée `ai-soc-flow-v1`, preprocessing, expériences CIC-IDS2017, Phase 2. Aucun
entraînement n'a été lancé. L'empreinte de l'artefact reste
`ab92edd72a520a76fbb0e5845417c0ee472d475b3cb22ff1f7b1b915c7347a80`.

## 1. Priorités des alertes

`backend/src/modules/alerts/alerts.priority.ts` : la priorité dépend maintenant de la position
du score dans la plage utile ]seuil, 1], découpée en quatre parts égales. Les détails sont dans
`docs/alerts.md`.

- **Heuristique de triage**, et non une gravité validée.
- Avec le modèle de démonstration, le score maximal observé est d'environ 0,80 : `high` est
  atteignable, `critical` ne l'est pas en pratique.
- **Anciennes alertes** : leur priorité est enregistrée à la création et n'est pas recalculée.
  Une vérification en lecture seule de `ai_soc_dev` montre que 2 alertes sur 4 seraient `low`
  avec la nouvelle règle ; elles restent `medium`. Aucune migration n'a été faite.

## 2. Traçabilité du modèle

- **FastAPI** (`services/ml-api/src/ai_soc_ml/api.py`) :
  - au démarrage, le service calcule le SHA-256 du fichier d'artefact **avant et après** son
    chargement ; si les deux empreintes diffèrent, il refuse de démarrer ;
  - l'empreinte est exposée dans `/health` (`model_sha256`) ;
  - la réponse de `/predict` contient en plus `model_name`, `model_version` et `model_sha256`.
  - Le contrat d'**entrée** `ai-soc-flow-v1` n'a pas changé.
- **Express** :
  - la réponse ML est validée strictement : nom `isolation-forest`, version `v1`, empreinte de
    64 caractères hexadécimaux en minuscules. Une réponse sans empreinte valide donne
    `503 ML_SERVICE_UNAVAILABLE`, et aucune prédiction non traçable n'est enregistrée ;
  - la prédiction enregistre `modelVersion` et `modelSha256` tels que renvoyés par FastAPI ;
    le score et le seuil étaient déjà enregistrés ;
  - les contrôles d'idempotence (`matchesPublishedResult`, `reconcileMaterialized`) comparent
    aussi l'empreinte.
- **Anciennes prédictions** : le champ `modelSha256` est absent dans la base ; l'API renvoie
  `modelSha256: null`. Pour une ancienne réservation, l'absence du champ équivaut à `null`.
  Aucune donnée n'est réécrite.
- **Frontend** : le détail d'une prédiction affiche l'empreinte, ou
  « Non enregistrée (prédiction antérieure à la Mission 25B) ».
- **Déploiement** : FastAPI et Express doivent être mis à jour **ensemble**. Un FastAPI
  antérieur, sans empreinte, ferait échouer toutes les analyses en 503 : c'est voulu.

## 3. Adresse du service ML

La variable `AI_SOC_ML_API_URL` vaut `http://127.0.0.1:8000` par défaut. Elle est validée au
démarrage par `backend/src/config/ml-api-url.ts` ; une valeur invalide arrête le démarrage avec
un message explicite.

Seules sont acceptées les origines `http://` sur `127.0.0.1`, `localhost` ou `[::1]`, avec un
port facultatif. Sont refusés :

- les autres hôtes (y compris `0.0.0.0`, les IP privées et les noms DNS) ;
- `https` ;
- les identifiants, chemins, paramètres et fragments dans l'URL.

`MlApiClient` revalide l'adresse lui-même : un appelant ne peut pas contourner la règle.

## 4. Tests ajoutés

| Fichier | Ce qui est vérifié |
|---|---|
| `backend/test/alerts.repository.test.ts` | toutes les plages de priorité, les bornes exactes, le seuil réel, les cas invalides |
| `backend/test/m25b-ml-config.test.ts` | la configuration (valeurs acceptées et refusées), l'URL réellement appelée, le refus des réponses sans empreinte valide |
| `backend/test/analysis.routes.test.ts` | l'empreinte et la version renvoyées par FastAPI sont enregistrées |
| `backend/test/analysis.e2e.integration.test.ts` | l'empreinte enregistrée est celle de `/health` du FastAPI réel (suite non exécutée en 25B) |
| `services/ml-api/tests/test_api.py` | l'empreinte est recalculée depuis le fichier (jamais écrite en dur) ; un artefact modifié pendant le chargement est refusé |
| `frontend/.../PredictionsPage.test.tsx` | l'affichage de l'empreinte et de son absence |
