# Mission 25 — Audit du module IA

> **Avertissement.** Le modèle de production est un **démonstrateur entraîné sur 256 flux
> synthétiques**. Il n'a jamais été validé sur du trafic réseau réel. Un « signal d'anomalie »
> veut dire que le flux s'écarte des exemples synthétiques d'entraînement. Ce n'est pas la
> détection d'une attaque.

Cet audit est en lecture seule. Aucun de ces éléments n'a été modifié : modèle, seuil,
preprocessing, contrat, artefacts, expériences CIC-IDS2017, Phase 2. L'empreinte SHA-256 de
l'artefact est identique avant et après l'audit :
`ab92edd72a520a76fbb0e5845417c0ee472d475b3cb22ff1f7b1b915c7347a80`.

## 1. Ce que fait réellement le modèle

- **Algorithme** : Isolation Forest (scikit-learn 1.9.1), 100 arbres, `max_samples` = 256,
  `contamination` = 0,05, `random_state` = 42.
- **Données d'entraînement** : 256 flux générés par `synthetic_demo.py` (graine 20260928),
  type `SYNTHETIC/DEMO`, sans labels.
  - Ports destination : 7 valeurs seulement (443, 80, 53, 22, 123, 8080, 25).
  - Ports source : éphémères, tirés au hasard entre 49152 et 65535.
  - Protocoles : `tcp`, `udp`, rarement `icmp` ou `icmpv6`.
- **Entrée (`ai-soc-flow-v1`)** : 6 champs bruts (ports source et destination, octets,
  paquets, durée, protocole), transformés en un vecteur de 17 nombres :
  - 5 valeurs numériques brutes, sans normalisation ;
  - 5 indicateurs « valeur manquante » ;
  - 7 colonnes pour le protocole (`tcp`, `udp`, `icmp`, `icmpv6`, `other`, `unknown`, `missing`).
- **Score** : `-score_samples`, compris entre 0 et 1. Plus il est élevé, plus le flux est facile
  à isoler.
- **Seuil** : 0,5567. C'est le quantile à 5 % des scores d'entraînement (`-offset_`). Il est
  fixé par construction pour que 5 % des flux d'entraînement soient signalés.

## 2. Mesures effectuées (en mémoire, sans service ni base)

| Jeu | Flux signalés | Scores |
|---|---|---|
| Entraînement (256 flux synthétiques) | 5,1 % (13) | min 0,376 · médiane 0,435 · max 0,688 |
| Synthétique de contrôle (2 000 flux, autre graine) | 2,4 % | — |

| Cas testé | Score | Résultat |
|---|---|---|
| HTTPS typique | 0,413 | normal |
| DNS typique | 0,429 | normal |
| Tous les champs absents | 0,564 | anomalie (marge +0,007) |
| Port destination 4444 | 0,453 | normal |
| Protocole inconnu (`gre`) | 0,481 | normal |
| Scan : 1 paquet de 60 octets vers 3389 | 0,514 | normal |
| Transfert de 10 Go | 0,704 | anomalie |
| Valeurs extrêmes partout | 0,731 | anomalie |

## 3. Constats

| Priorité | Constat |
|---|---|
| **P1** | **8 des 17 colonnes ne sont jamais utilisées par le modèle.** Les 5 indicateurs de valeur manquante et les protocoles `other`, `unknown` et `missing` sont constants à l'entraînement : aucun des 100 arbres ne s'en sert (vérifié sur les nœuds des arbres). Un protocole inconnu ou un champ manquant n'influence donc pas le score directement. |
| **P1** | **Le modèle détecte surtout les volumes extrêmes.** Le port source, aléatoire dans les données synthétiques, est la colonne la plus utilisée (1 340 nœuds). Le port 4444, un protocole inconnu et un scan d'un paquet restent « normaux ». C'est un effet direct de l'entraînement synthétique, et une limite à présenter. |
| **P2** | **Priorités d'alerte en partie inaccessibles.** `alerts.priority.ts` attribue la priorité selon l'écart entre le score et le seuil. `critical` exige un écart ≥ 0,5, donc un score ≥ 1,057 : c'est impossible, le score ne dépassant pas 1. `high` exige un score ≥ 0,807 ; le maximum mesuré est 0,731. En pratique, seules `low` et `medium` apparaissent. |
| **P2** | **Traçabilité limitée à des libellés.** Express enregistre `isolation-forest-v1`, `v1` et `ai-soc-flow-v1`. Ces libellés sont écrits en dur dans le backend ; ils ne viennent pas de l'artefact. Un artefact réentraîné sous le même nom serait impossible à distinguer dans les prédictions : aucune empreinte d'artefact n'est stockée. |
| P3 | L'URL du service ML (`http://127.0.0.1:8000/predict`) est écrite en dur dans `ml-api.client.ts`. Elle n'est pas configurable par variable d'environnement. |
| P3 | Express vérifie la forme de la réponse ML (schéma zod strict), mais pas la cohérence `anomaly == (score > threshold)`. FastAPI la garantit déjà (`RuntimeError` en cas d'incohérence). |
| P3 | Le service FastAPI n'a pas d'authentification. C'est acceptable seulement parce qu'il écoute sur 127.0.0.1, ce qui dépend de la commande de lancement documentée. `protocol` n'a pas de longueur maximale. |
| P3 | Le seuil est calculé sur les données d'entraînement elles-mêmes. Sur des données synthétiques de contrôle, le taux de signaux tombe à 2,4 % au lieu de 5 %. |

## 4. Ce qui est correct

- **Contrat strict de bout en bout** :
  - Express (zod `.strict()`) et FastAPI (Pydantic `extra="forbid"`, `strict=True`)
    refusent tout champ supplémentaire ;
  - les ports sont bornés à 0–65535, les compteurs doivent être positifs, la durée finie ;
  - les nombres non représentables sont refusés (422 `INVALID_ML_REQUEST`).
- **Preprocessing** : déterministe, ordre des colonnes figé et vérifié au chargement. Il ne
  copie ni IP, ni texte libre, ni identifiants.
- **Chargement du modèle** :
  - un seul chargement au démarrage ;
  - vérification du nom, de la version, du contrat, du preprocessing, de l'ordre des colonnes,
    de la version de scikit-learn et du nombre de colonnes ;
  - le service refuse de démarrer si l'artefact est absent ou invalide.
  - `joblib` étant un format pickle, l'artefact doit rester un fichier de confiance (c'est
    documenté).
- **Seuil** : `predict` vérifie que la décision d'Isolation Forest et la règle
  « score > seuil » concordent.
- **Délai d'attente et indisponibilité** :
  - le client Express coupe l'appel au bout de 5 s (`AbortSignal.timeout`, qui couvre aussi la
    lecture de la réponse) ;
  - une erreur réseau, un statut non-2xx, un JSON invalide ou un schéma inattendu donnent
    `503 ML_SERVICE_UNAVAILABLE`, et la réservation est marquée en échec puis peut être reprise.
- **Garde métier** : seuls les événements `network_flow` / `network-flow-v1` sont analysables
  (422 sinon), et pas ceux d'un import en cours ou en échec (409 `IMPORT_NOT_COMPLETED`).
- **Persistance et traçabilité** :
  - chaque prédiction enregistre le modèle, sa version, le preprocessing, le score, **le seuil
    utilisé**, la date, l'utilisateur déclencheur et l'import ;
  - l'idempotence (réservation, `publishedResult`, M21B) empêche un double appel au modèle ;
  - une prédiction supprimée n'est pas recréée en silence.
- **Interface** : la page explique qu'un signal d'anomalie « ne constitue pas une confirmation
  d'attaque ».

## 5. Ce qui a été testé

| Test | Résultat |
|---|---|
| pytest `test_api`, `test_baseline`, `test_preprocessing` | 32 réussis, 11 sous-tests réussis |
| Vitest backend (client ML, routes d'analyse) | 193 réussis (Mission 24) |
| E2E réel React/API/FastAPI/MongoDB | 3/3 (Mission 22D, avant la mise à jour des dépendances de la Mission 24) |
| Mesures de comportement du modèle | §2 de ce document |

**Non exécutés dans cette mission :** `test_cic_ids2017.py` et `test_phase2_candidates.py`
(expériences protégées), et les fichiers CIC-IDS2017.

## 6. Ce qui reste expérimental

Les éléments suivants ne sont pas en production et ne doivent pas être présentés comme
résultats du système déployé :

- les expériences CIC-IDS2017 (`experiments/cic_ids2017/`) ;
- les candidats de Phase 2 (ECOD, HBOS, Isolation Forest `log1p`) et les rapports
  `services/ml-api/experiments/` ;
- les modifications en cours de ces expériences (non commitées).

## 7. Améliorations possibles (chacune demande une autorisation)

1. **Recalibrer les priorités d'alerte** sur l'échelle réelle des scores, par exemple par
   quantiles. Ce changement concerne le backend seulement, pas le modèle.
2. **Améliorer la traçabilité du modèle** : `/health` ou `/predict` exposent l'empreinte de
   l'artefact, et Express l'enregistre avec chaque prédiction.
3. **Rendre l'URL du service ML configurable**, et ajouter la vérification de cohérence
   `anomaly`/`score`/`threshold` côté Express.
4. **Côté modèle (Phase 2, autorisation spécifique)** :
   - données d'entraînement plus variées, ou données réelles ;
   - retrait des colonnes constantes ou données qui les font varier ;
   - transformation `log1p` des volumes ;
   - seuil calibré sur un jeu de validation distinct.
