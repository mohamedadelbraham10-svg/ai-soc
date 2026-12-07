# Mission 25C — Finalisation de la couverture de tests de la Mission 25B

**Verdict : COMPLETED**

Les trois réserves de couverture de la validation 25B (`docs/m25b-validation-mongodb-e2e.md`,
§8, points 1 à 3) sont levées par deux suites versionnées, rejouables automatiquement. Tous
les tests ont réussi à chaque passe. Les bases existantes sont strictement identiques avant et
après.

Travail du 7 décembre 2026, HEAD `e627044`. Aucun commit, aucune migration. Aucun fichier
existant n'a été modifié : seuls deux fichiers de test et ce rapport ont été ajoutés.

## 1. Fichiers ajoutés

| Fichier | Activation | Base utilisée |
|---|---|---|
| `backend/test/m25c.traceability.mongodb.integration.test.ts` | `AI_SOC_MONGODB_TEST_URI` | `ai_soc_m21b_m25c_trace_t_<32 hex>` |
| `backend/test/m25c.traceability.e2e.integration.test.ts` | `AI_SOC_E2E=1` et `AI_SOC_MONGODB_TEST_URI` | `ai_soc_m21b_m25c_e2e_t_<32 hex>` |

Les deux suites obtiennent leur base par `createIsolatedMongoDatabase`
(`test/helpers/mongodb-test-database.ts`, inchangé). Ce harnais :

- accepte seulement une URI locale ;
- refuse toute URI qui cite `ai_soc_dev` ;
- refuse une base qui existe déjà ou qui n'est pas vide ;
- ne supprime la base qu'en fin de suite, et seulement si son marqueur de propriété est intact.

Sans les variables d'environnement, les suites sont ignorées. Elles ne retombent jamais sur une
autre base.

## 2. Correspondance réserves → tests

### Réserve 1 : `modelSha256` en base et compatibilité des anciens documents (suite MongoDB, 9 tests)

| Test | Ce qui est vérifié directement dans MongoDB |
|---|---|
| Enregistrement | `modelSha256` et `modelVersion` sont présents dans le document brut et dans le DTO |
| Idempotence | un second appel avec une autre empreinte renvoie `existing` ; l'empreinte d'origine est conservée ; il y a un seul document |
| Ancienne prédiction (champ absent) | `findById`, `list` et `findLatestByEventId` renvoient `null` ; une réanalyse renvoie `existing` ; l'empreinte du document brut est inchangée |
| Ancienne prédiction (champ `null`) | mêmes vérifications |
| Ancienne réservation `running` sans empreinte | elle est réconciliée et passe à `completed` |
| Ancienne réservation `completed` sans empreinte | la réconciliation est acceptée ; le document est strictement identique (`toEqual`) |
| Ancienne réservation + résultat avec empreinte | la réconciliation est refusée (aucun mélange) ; la réservation reste `running` |
| Réservation tracée | une autre empreinte est refusée ; la même empreinte est acceptée |
| Chaîne complète | `acquire` → `publish` avec empreinte (vérifiée dans `publishedResult`) → `createIdempotently` conserve l'empreinte |

Ces tests reprennent et complètent les 16 vérifications du script hors dépôt de la 25B.

### Réserve 2 : refus d'une empreinte invalide, en E2E (6 tests)

**Méthode.** Le vrai FastAPI ne renvoie jamais une empreinte invalide. Pour ne pas modifier
FastAPI, l'application de test utilise le vrai `MlApiClient` avec un `fetch` qui :

1. appelle réellement `http://127.0.0.1:8000/predict` ;
2. altère ensuite **un seul** champ de la réponse JSON ;
3. laisse la validation zod d'Express juger la réponse.

Les six altérations testées sont :

- `model_sha256` absent ;
- `model_sha256` tronqué (63 caractères) ;
- `model_sha256` en majuscules ;
- `model_sha256` non hexadécimal ;
- `model_sha256` à `null` ;
- `model_version` à `v2`.

**Attendu, et obtenu pour chaque cas :**

- réponse `503 ML_SERVICE_UNAVAILABLE` ;
- FastAPI réel appelé exactement une fois ;
- 0 prédiction et 0 alerte ;
- réservation `failed` sans `publishedResult` ;
- puis une nouvelle analyse avec le client normal réussit (`201`), avec
  `modelSha256` égal à l'empreinte de `/health`.

### Réserve 3 : ancienne prédiction lue via HTTP, en E2E (4 tests)

| Test | Vérifications |
|---|---|
| Lecture HTTP d'une ancienne prédiction (champ absent, puis `null`) | `GET /api/predictions/:id` et la liste renvoient `modelSha256: null` ; le document est inchangé |
| Réanalyse d'un ancien événement avec réservation `completed`, puis `failed` | réponse `200` ; **aucun** appel ML ; même identifiant de prédiction ; `modelSha256: null` ; prédiction inchangée ; réservation `completed` sans empreinte ; exactement une alerte, liée à l'ancienne prédiction |

**Test complémentaire.** Avec le vrai FastAPI, une première analyse renvoie `201` et une
seconde renvoie `200`, avec la même prédiction. L'empreinte du document est inchangée et
`publishedResult.modelSha256` correspond à `/health`.

## 3. Exécutions

### Préparation

- Le port 8000 était libre.
- FastAPI a été démarré pour cette mission seulement :
  `uvicorn ai_soc_ml.api:app --host 127.0.0.1 --port 8000` (PID 2012).
- `/health` renvoie
  `model_sha256 = ab92edd72a520a76fbb0e5845417c0ee472d475b3cb22ff1f7b1b915c7347a80`. C'est
  identique au `sha256sum` du fichier `.joblib`.

### Résultats

| Exécution | Passe 1 | Passe 2 | Passe 3 |
|---|---|---|---|
| `m25c.traceability.mongodb` | 9/9 | 9/9 | 9/9 |
| `m25c.traceability.e2e` + `analysis.e2e` (FastAPI réel) | 14/14 | 14/14 | 14/14 |
| Régression backend complète (MongoDB + E2E activés) | **30 fichiers, 316/316** | — | — |
| Backend sans base (exécution par défaut, après arrêt de FastAPI) | 18 fichiers réussis, 12 ignorés ; 232 réussis, 84 ignorés | — | — |
| `npm run lint` | 0 erreur | — | — |
| `tsc --noEmit` (sources et tests) | 0 erreur | — | — |

L'exécution par défaut confirme que, sans les variables d'environnement, les suites MongoDB et
E2E sont ignorées et n'échouent pas.

## 4. Intégrité des bases existantes

L'instantané couvre chaque base sauf `admin`, `config` et `local`. Pour chacune, il enregistre :

- les collections ;
- le nombre de documents ;
- les index complets ;
- le SHA-256 du contenu, en EJSON canonique trié par `_id`.

Résultats :

- **Avant** : `37ffbd225df72ffdd1bb8371adab761f96772fde06c82bfc527c5f22286074b7`. C'est la même
  valeur que la référence 25B.
- **Après** : identique ; le `diff` est vide.
- Bases présentes après : `admin`, `ai_soc_dev`, `ai_soc_rehearsal_m21d`,
  `ai_soc_test_mission18`, `config`, `local`.
- Aucune base temporaire restante (0 base `*_t_<hex>`).

`ai_soc_dev`, `ai_soc_rehearsal_m21d` et `ai_soc_test_mission18` sont inchangées.

## 5. FastAPI, Git et module ML

- **FastAPI** : seul le processus démarré pour cette mission (PID 2012) a été arrêté. Plus rien
  n'écoute sur le port 8000 et aucun processus `uvicorn` ne reste. Les processus
  `blender-mcp` déjà présents n'ont pas été touchés.
- **Commits et index** : HEAD est inchangé (`e627044`) ; aucun commit. L'index contient
  seulement `docs/m25-audit-module-ia.md`, avec le même blob (`f68cff35`).
- **Modifications existantes** : `git diff HEAD` est identique, octet par octet, avant et après.
  Les modifications non commitées de la 25B sont donc intactes.
- **Nouveaux fichiers** : `git status` ne diffère que par les deux fichiers de test (et ce
  rapport).
- **Modèle** : `.joblib` inchangé (SHA-256 `ab92edd7…7a80`). L'état Git de `services/ml-api` est
  identique (empreinte `6c72ef71…`).
- **Non modifiés** : les données CIC-IDS2017, la Phase 2, le contrat `ai-soc-flow-v1`, les
  seuils.
- **Non effectués** : aucun entraînement, aucune migration.

## 6. Remarques (sans réserve sur le verdict)

1. **Altération des réponses côté client.** Les réponses invalides sont produites en altérant
   la vraie réponse de FastAPI dans le `fetch` du client de test, et non par FastAPI lui-même.
   Le reste de la chaîne est réel : appel HTTP, validation zod, routes, réservations, MongoDB.
   On ne pourrait pas faire autrement sans modifier le service ML, ce qui est interdit.
2. **Pas de test de mutation.** Il aurait fallu modifier temporairement le code source. La
   précision des assertions repose sur la comparaison directe des documents bruts (empreintes
   et `toEqual`).
3. **Bases internes.** `admin`, `config` et `local` ne sont comparées que par leur nom, comme en
   25B.

## 7. Commande de reproduction

FastAPI doit déjà tourner localement. L'URI désigne un serveur MongoDB **local, sans nom de
base** : les suites créent puis suppriment elles-mêmes leur base isolée.

```bash
cd backend
AI_SOC_E2E=1 AI_SOC_MONGODB_TEST_URI=mongodb://127.0.0.1:27017 \
  npx vitest run test/m25c.traceability.mongodb.integration.test.ts \
                 test/m25c.traceability.e2e.integration.test.ts
```
