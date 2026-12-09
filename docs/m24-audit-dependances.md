# Mission 24B-1 — Audit des dépendances

**Verdict : aucune vulnérabilité connue dans les dépendances de l'application** (backend,
frontend, service ML).

Une seule vulnérabilité **modérée** existe, dans l'environnement Python d'**expérimentation** à
la racine (`.venv`), qui n'est pas utilisé par l'application : `opentelemetry-api` 1.45.1,
corrigée en 1.45.2. Elle relève de la gravité **P3**.

Audit du 7 décembre 2026, sur HEAD `9fff731`. Aucun paquet installé ni mis à jour, aucune
commande de correction automatique (`npm audit fix` n'a pas été utilisé), aucun manifeste ni
fichier de verrouillage modifié.

## 1. Résultats par périmètre

| Périmètre | Outil | Dépendances analysées | Critique | Élevée | Modérée | Faible |
|---|---|---:|---:|---:|---:|---:|
| Backend (`backend/package-lock.json`) | `npm audit` 11.19.1 | 333 (114 de production, 220 de développement) | 0 | 0 | 0 | 0 |
| Backend, production seule (`--omit=dev`) | `npm audit` | 114 | 0 | 0 | 0 | 0 |
| Frontend (`frontend/package-lock.json`) | `npm audit` | 230 (78 de production, 100 de développement) | 0 | 0 | 0 | 0 |
| Frontend, production seule (`--omit=dev`) | `npm audit` | 78 | 0 | 0 | 0 | 0 |
| Service ML (`services/ml-api/.venv`, Python 3.14.7) | OSV, voir §2 | 31 paquets installés | 0 | 0 | 0 | 0 |
| Environnement d'expérimentation (`.venv` à la racine) | OSV | 43 paquets installés | 0 | 0 | **1** | 0 |

**Cohérence des arbres npm** : `npm ls --all` sort sans erreur et sans anomalie (paquet manquant,
invalide ou en trop) dans les deux projets. Les versions installées sont donc bien celles des
fichiers de verrouillage audités.

## 2. Méthode pour Python (à la place de `pip-audit`)

`pip-audit` n'est pas installé dans les environnements du projet. Le lancer par `uvx pip-audit`
l'aurait téléchargé et installé dans un environnement temporaire, ce qui est contraire à
l'interdiction d'installer des paquets.

La méthode de `pip-audit` a donc été reproduite **sans rien installer** :

1. **Inventaire** : `python -m pip list --format=json` dans chaque environnement (lecture
   seule).
2. **Interrogation** : envoi des couples nom/version (écosystème PyPI) à la base publique
   **OSV** (`https://api.osv.dev/v1/querybatch`), celle que `pip-audit` utilise lui-même. Puis
   récupération de chaque fiche (`/v1/vulns/<id>`) pour la gravité, le CVSS et les versions
   corrigées.
3. **Contrôle de la méthode** : la même requête avec des versions notoirement vulnérables
   (`jinja2==2.10`, `urllib3==1.24.1`) renvoie **38 vulnérabilités**, dont CVE-2019-10906. Un
   résultat nul n'est donc pas dû à un échec silencieux de la requête.

Seuls des noms de paquets et des numéros de version ont été envoyés, aucune donnée du projet.
Le script de requête est hors du dépôt, dans le dossier temporaire de la session.

## 3. Vulnérabilités trouvées

| Gravité | Paquet | Version installée | Identifiants | Description | Version corrigée | Environnement |
|---|---|---|---|---|---|---|
| **Modérée** (CVSS 3.1 `AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L`) | `opentelemetry-api` | 1.45.1 | GHSA-mf5v-w3w3-f6cg, CVE-2026-126360 (publiée le 13/11/2026) | Déni de service par une analyse de complexité quadratique de l'en-tête `traceparent` | **1.45.2** ou plus | `.venv` à la racine (expérimentation) uniquement |

**Analyse :**

- **Origine** : la dépendance est tirée par `fastapi` 0.143.0 (`opentelemetry-api>=1.44.0`).
- **Service ML** : son environnement utilise `fastapi` 0.165.0 avec `opentelemetry-api`
  **1.45.3**, version déjà corrigée. Il n'est **pas concerné**.
- **Environnement d'expérimentation** : il sert aux expériences hors ligne (`pyod`, `numba`,
  `matplotlib`). Aucun service HTTP n'y est exposé ; la documentation lance le service ML depuis
  `services/ml-api`. La vulnérabilité ne serait exploitable que si une application de cet
  environnement recevait des requêtes HTTP contenant un `traceparent` contrôlé par un
  attaquant.
- **Impact réel** : nul pour l'application, très faible pour l'environnement d'expérimentation.
  Gravité retenue : **P3**.
- **Correction recommandée** (non appliquée) : mettre `opentelemetry-api` en version ≥ 1.45.2
  dans `.venv`, ou mettre à jour `fastapi` comme dans le service ML. Cela relève de
  l'environnement Phase 2 : une autorisation spécifique est nécessaire.

## 4. Observations sans vulnérabilité

1. **Pas de fichier de verrouillage Python.**
   - `services/ml-api/pyproject.toml` fixe exactement les dépendances scientifiques
     (`scikit-learn`, `numpy`, `scipy`, `joblib`, etc.), mais seulement par intervalle
     `fastapi>=0.115,<1.0` et `uvicorn>=0.30,<1.0`. Une installation neuve pourrait obtenir
     d'autres versions que celles auditées. Le fichier `.venv/.lock` est un marqueur `uv` vide
     (empreinte de fichier vide), pas un verrou.
   - Recommandation : générer un verrou (`uv lock` ou `pip-compile`, avec empreintes) pour le
     service ML, sur autorisation.
2. **Deux environnements Python désynchronisés.** Le `.venv` à la racine porte des versions plus
   anciennes que le service ML : `fastapi` 0.143.0 contre 0.165.0, `starlette` 1.8.0 contre
   1.10.0, `pydantic` 2.14.1 contre 2.14.4, `uvicorn` 0.54.0 contre 0.55.0. C'est ce qui explique
   la vulnérabilité ci-dessus.
3. **Outils de test présents dans l'environnement du service.** `pytest` et `httpx2` (extra
   `test`) sont installés dans l'environnement qui exécute le service. Sans vulnérabilité
   connue, mais à séparer pour un déploiement.
4. **Hors périmètre.** Les environnements d'exécution Node.js 26.10.0 et Python 3.14.7 eux-mêmes
   n'ont pas été audités, pas plus que les environnements de l'expérience PyOD
   (`experiments/pyod-compatibility-20261126`, Phase 2, non touchée).

## 5. Vérifications de non-modification

| Élément | Avant | Après |
|---|---|---|
| `backend/package.json`, `backend/package-lock.json` | `4e609591…`, `c4cdf78b…` | identiques |
| `frontend/package.json`, `frontend/package-lock.json` | `a9156085…`, `20c49583…` | identiques |
| `services/ml-api/pyproject.toml` | `6c230460…` | identique |
| `git status --porcelain -uall` | 143 lignes | identique (avant l'ajout de ce rapport) |
| HEAD, index, `git diff HEAD` | `9fff731`, vide, `6ae4db76…` | identiques |
| Modèle `.joblib` | `ab92edd7…7a80` | identique |

- **Commandes exécutées** : seulement `npm audit --json`, `npm audit --omit=dev --json`,
  `npm ls --all` et `pip list`, toutes en lecture seule. Aucune commande `install`, `update`,
  `fix` ni `uvx`.
- **Non touchés** : bases MongoDB, données CIC, expériences Phase 2, aucun commit.

## 6. Verdict

**Mission 24B-1 : TERMINÉE.**

- **Point V-01 de la Phase A** : levé. Aucune vulnérabilité connue dans les dépendances de
  l'application (backend, frontend, service ML), à la date des bases consultées (GitHub
  Advisory Database via npm, et OSV).
- **Une vulnérabilité modérée (P3)** se limite à l'environnement d'expérimentation à la
  racine, sans exposition. Sa correction (`opentelemetry-api` ≥ 1.45.2) demande une autorisation
  portant sur cet environnement.
- **Amélioration conseillée** : verrouiller les dépendances Python du service ML.

Un audit de dépendances n'est valable qu'à sa date. Il est à refaire avant la soutenance et à
chaque modification des fichiers de verrouillage.
