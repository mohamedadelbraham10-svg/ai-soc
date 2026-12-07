# Mission 25B — Validation MongoDB et E2E

**Verdict : COMPLETED_WITH_RESERVATIONS**

Tous les tests exécutés ont réussi. Les bases existantes sont strictement identiques avant et
après. Les réserves (§8) portent sur la couverture : certaines vérifications reposent sur un
script ponctuel hors dépôt ou sur des tests unitaires, et non sur les suites d'intégration
versionnées.

Validation du 7 décembre 2026, HEAD `e627044`. Aucun commit, aucune migration, aucune
modification de code pendant cette phase.

## 1. Contrôles préalables

- HEAD : `e627044c7fc5fa7431331fdb4f87ed59d7454b28`.
- Index Git : `A docs/m25-audit-module-ia.md` uniquement (blob `f68cff35`). Il n'a pas été
  modifié.
- 10 suites concernées : les 9 `*.mongodb.integration.test.ts` et `analysis.e2e.integration.test.ts`.
- Toutes obtiennent leur base par `createIsolatedMongoDatabase` ou `createTemporaryMongoDatabase`
  (`test/helpers/mongodb-test-database.ts`, **inchangé depuis HEAD**). Ce harnais assure :
  - une URI locale `mongodb://` seulement, sans base dans le chemin, refusée si elle cite
    `ai_soc_dev` ;
  - un nom aléatoire `ai_soc_…_t_<32 hex>`, incompatible avec `ai_soc_dev` et
    `ai_soc_rehearsal_m21d` ;
  - le refus d'une base qui existe déjà ou qui n'est pas vide ;
  - une suppression uniquement si le marqueur de propriété est intact.
- Seul autre accès MongoDB dans les suites : `listDatabases` en lecture (m21c).
- Aucune suite n'a été jugée risquée ; aucune n'a été écartée.

## 2. Suites exécutées

| Suite | Passe 1 | Passe 2 |
|---|---|---|
| `alerts.mongodb` | 1/1 | réussie |
| `analysis.idempotency.mongodb` | 11/11 | réussie |
| `analysis.reanalysis-after-delete.mongodb` | 1/1 | réussie |
| `events.mongodb` | 8/8 | réussie |
| `imports.mongodb` | 3/3 | réussie |
| `m21b.idempotency.mongodb` | 16/16 | réussie |
| `m21c.rollback.mongodb` | 14/14 | réussie |
| `m22.backend.mongodb` | 5/5 | réussie |
| `predictions.mongodb` | 2/2 | réussie |
| **Total MongoDB** | **61/61** | **61/61** |
| `analysis.e2e` (FastAPI réel) | **3/3** | **3/3** |
| `m25b-ml-config` (unitaire, sans base) | 28/28 | — |

Les suites MongoDB exécutent le nouveau code : les réponses ML simulées contiennent
l'empreinte, et les contrôles d'idempotence la comparent. Mais **aucune n'affirme
directement `modelSha256` en base**. C'est pourquoi le script du §3 a été ajouté.

## 3. Vérification directe de la traçabilité en base (script hors dépôt)

Le script `verify.mts` se trouve dans le dossier temporaire de la session, pas dans le dépôt.
Il utilise le harnais audité (base `ai_soc_m21b_m25b_verif_t_6564c4a2…`, supprimée après
vérification du marqueur) et les vrais `PredictionsRepository` et
`AnalysisReservationsRepository`. Aucun fichier du dépôt n'a été modifié.

| # | Vérification | Résultat |
|---|---|---|
| 1a–1d | Nouvelle prédiction : `modelSha256` et `modelVersion` présents dans le document MongoDB et dans le DTO | OK |
| 2a–2c | Idempotence : un second appel avec une autre empreinte renvoie `existing`, l'empreinte d'origine est conservée, un seul document | OK |
| 3a–3b | Ancienne prédiction sans champ : `findById` et `list` renvoient `modelSha256: null` | OK |
| 3c–3d | Ancienne prédiction : document identique (empreinte) après lecture, aucun champ ajouté | OK |
| 3e | Réanalyse d'un événement ancien : `existing`, sans réécriture | OK |
| 4a | Ancienne réservation et résultat sans empreinte : réconciliation acceptée | OK |
| 4b | Ancienne réservation et résultat avec empreinte : refusée (pas de mélange) | OK |
| 4c–4d | Réservation tracée : autre empreinte refusée, même empreinte acceptée | OK |

**Résultat : 16/16.**

## 4. E2E avec FastAPI réel

- Le port 8000 était libre avant le démarrage. Les processus `python.exe` déjà présents sont
  des serveurs `blender-mcp`, sans lien avec le projet ; ils n'ont pas été touchés.
- Démarrage : `uvicorn ai_soc_ml.api:app --host 127.0.0.1 --port 8000` (PID 8712).
- `/health` : `model_sha256 = ab92edd72a520a76fbb0e5845417c0ee472d475b3cb22ff1f7b1b915c7347a80`.
  C'est **identique** au SHA-256 du fichier `.joblib`, calculé indépendamment avec `sha256sum`.
- `/predict` renvoie `model_name = isolation-forest`, `model_version = v1` et la même empreinte.
- Suite E2E, deux passes à 3/3. Elle vérifie notamment :
  - qu'Express accepte la réponse réelle ;
  - que la prédiction enregistrée, relue depuis MongoDB, porte
    `modelSha256 = l'empreinte de /health` ;
  - qu'une nouvelle tentative réutilise la même prédiction (idempotence) ;
  - les droits d'accès par rôle, les 401 et 404 ;
  - la chaîne import → prédiction → alerte → statut.
- Refus par Express d'une réponse sans empreinte valide : couvert par 5 tests unitaires
  (`m25b-ml-config`, ML simulé) et par le test de route « aucune prédiction si FastAPI renvoie
  un résultat invalide ». Le FastAPI réel renvoie toujours une empreinte valide : ce cas ne
  peut pas être produit en E2E sans le modifier.

## 5. Empreintes des bases existantes

L'instantané contient, pour chaque base hors `admin`, `config` et `local` (volatiles, seuls
leurs noms sont comparés) : les collections, le nombre de documents, la définition complète de
chaque index (EJSON) et le SHA-256 du contenu, trié par `_id`, en EJSON canonique.

| Base | Collection | Documents | Empreinte du contenu (16 premiers caractères) |
|---|---|---:|---|
| ai_soc_dev | alerts | 4 | 1337716dc41bd146 |
| ai_soc_dev | analysis_reservations | 7 | da1d744f9fb4c588 |
| ai_soc_dev | imports | 1 | 3437568a2a4f6cbf |
| ai_soc_dev | network_events | 12 | 667e04d7066d336a |
| ai_soc_dev | predictions | 4 | 2a80e080109b3d0a |
| ai_soc_dev | sessions | 0 | 4f53cda18c2baa0c |
| ai_soc_dev | users | 1 | 23d55d53126e541e |
| ai_soc_rehearsal_m21d | (mêmes collections) | 4 / 7 / 1 / 12 / 4 / 0 / 1 | identiques, sauf users : a34e81a626fe3d04 |
| ai_soc_test_mission18 | 5 collections | 0 | vides |

- Empreinte de l'instantané complet **avant** :
  `37ffbd225df72ffdd1bb8371adab761f96772fde06c82bfc527c5f22286074b7`.
- Empreinte **après** : identique. Le `diff` est vide.
- Les 4 prédictions et les 7 réservations de `ai_soc_dev` (et de la base de répétition) n'ont
  pas de champ `modelSha256`, comme attendu pour des données antérieures à la Mission 25B. Le
  comptage a été fait en lecture seule ; aucune n'a été réécrite.

**Confirmations :**

- `ai_soc_dev` inchangée ;
- `ai_soc_rehearsal_m21d` inchangée ;
- `ai_soc_test_mission18` inchangée ;
- aucune base temporaire restante (0 base `*_t_<hex>`).

## 6. Service FastAPI et port 8000

Seul le processus démarré pour cette validation a été arrêté (PID 8712). Le port 8000 ne
reçoit plus de connexions et il ne reste aucun processus `uvicorn`.

## 7. Git, index et module ML

- HEAD inchangé (`e627044`) ; **aucun commit**.
- Index inchangé : seulement `docs/m25-audit-module-ia.md`, même blob, aucun fichier ajouté ni
  retiré.
- Modèle `.joblib` inchangé (SHA-256 `ab92edd7…7a80`). Aucune différence par rapport à HEAD
  sur `models/`, `preprocessing.py`, `schemas.py`, `baseline.py`, `predictor.py` ni
  `synthetic_demo.py`.
- L'état Git de `services/ml-api` est identique avant et après (empreinte `6c72ef71…`) : aucun
  fichier CIC ou Phase 2 modifié.
- Aucun entraînement, aucun changement de seuil ou de contrat.
- Les seuls fichiers ajoutés pendant cette phase sont ce rapport et, hors dépôt, les fichiers
  temporaires de vérification.

## 8. Réserves

1. **Couverture des suites versionnées.** Aucune suite MongoDB du dépôt n'affirme
   `modelSha256` en base, et la compatibilité des anciennes prédictions et réservations n'y est
   pas testée explicitement. Ces points sont prouvés par le script hors dépôt (§3), qui n'est
   pas rejouable en intégration continue. Recommandation, sur autorisation : intégrer ces
   16 vérifications dans une suite `m25b.traceability.mongodb.integration.test.ts`.
2. **Refus d'une empreinte invalide** : prouvé au niveau unitaire (ML simulé), pas en E2E.
   C'est une limite inhérente au test, car le vrai FastAPI ne produit pas de réponse invalide.
3. **Ancienne prédiction via HTTP** : la lecture avec `modelSha256: null` est prouvée au niveau
   du dépôt de données sur une base temporaire, et via la route au niveau unitaire
   (`predictions.routes`). Elle n'a pas été rejouée en E2E sur une base contenant une ancienne
   prédiction.
4. **Bases volatiles** : `admin`, `config` et `local` ne sont comparées que par leur nom ; leur
   contenu change pour des raisons internes à MongoDB.
