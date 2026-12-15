# Audit final AI-SOC

Date : 15 décembre 2026 · Version auditée : commit `d1779c9` (branche `main`)

Audit en **lecture seule** : aucun code, aucune base MongoDB, aucun fichier ML et aucun état Git
n'a été modifié. Les tests ont été exécutés sur une copie identique du code (comparée fichier par
fichier) et sur une base MongoDB jetable (port 27117). `ai_soc_dev` n'a jamais été contactée par
les tests : le garde réseau a compté 452 connexions vers 27117 et **0** ailleurs.

## 1. Synthèse

| Gravité | Nombre |
|---|---|
| Critique | **0** |
| Important | 4 |
| Mineur | 9 |

Le projet est **présentable en l'état** : toutes les suites de tests passent, aucune vulnérabilité
connue dans les dépendances, aucun secret versionné. Les points importants concernent la
**préparation de la démonstration** et la **documentation**, pas la sécurité du code.

## 2. Résultats des vérifications

| Vérification | Résultat |
|---|---|
| Backend, Node 26.10.0 : types, lint, tests | OK · **647 réussis**, 19 ignorés, 0 échec (54 fichiers) |
| Backend, Node 24.21.0 : types, lint, tests | OK · **647 réussis**, 19 ignorés, 0 échec |
| Frontend : lint, types, tests | OK · **133 réussis** (21 fichiers) |
| Service IA (pytest, `.venv` racine) | **113 réussis** + 65 sous-tests |
| Expériences Phase 2 (fichier non suivi, pour information) | 54 réussis, 1 ignoré |
| `npm audit` backend et frontend | **0 vulnérabilité** |
| Recherche de secrets (fichiers suivis et historique) | Rien : aucun `.env` commité, aucun secret Google ou SMTP |
| Empreinte du modèle | `ab92edd7…7a80`, identique à la Mission 25 |

Les 19 tests ignorés (3 fichiers) sont des tests conditionnels (`skipIf`/`runIf`) dont la
condition n'est pas remplie dans ce banc ; le même nombre était ignoré lors des missions
précédentes. Ce ne sont pas des échecs.

## 3. Constats importants

### I1. Les 29 commits locaux n'existent qu'à un seul endroit
- **Preuve** : `main` a 29 commits d'avance sur `origin/main` (AUTH-01 à AUTH-07, graphique,
  corrections). Le dépôt est dans un dossier OneDrive, qui a déjà laissé des fichiers parasites
  (`tmp_obj`) dans `.git/objects`.
- **Risque** : une corruption du dossier ou un mauvais conflit OneDrive ferait perdre tout le
  travail d'authentification juste avant la soutenance.
- **Correction** : pousser sur GitHub (avec votre autorisation) ou, a minima, faire une copie
  `git bundle create ai-soc.bundle --all` sur un support externe.
- **Temps** : 5 minutes.

### I2. Le README ne décrit plus le projet actuel
- **Preuve** : [README.md](../README.md), lignes 51-70 : aucune route d'authentification
  (`/auth/signup`, `/auth/google/*`, `/auth/login/otp`, `/auth/password/first`,
  `/auth/password-reset`, `/auth/email`), aucune route `/admin/users`, `/events`,
  `DELETE /predictions`, `POST /alerts/...`. La section « État du projet » s'arrête aux Sprints
  1-3. Le service IA est décrit « depuis WSL avec `.venv-wsl` ».
- **Risque** : c'est le premier document lu par un membre du jury.
- **Correction** : mettre à jour l'état du projet, la liste des routes, le lancement Windows du
  service IA, et renvoyer vers les documents `docs/auth-0x-*.md`.
- **Temps** : 1 heure.

### I3. Le lancement du service IA n'est pas reproductible tel quel
- **Preuve** :
  - deux environnements Windows existent. `services/ml-api/.venv` **ne contient pas** le paquet
    `ai_soc_ml` (tous les tests échouent à l'import) ; seul le `.venv` à la racine fonctionne ;
  - `fastapi` et `uvicorn` ne sont pas figés dans [pyproject.toml](../services/ml-api/pyproject.toml) :
    les deux environnements ont divergé (FastAPI 0.165 contre 0.143, Starlette 1.10 contre 1.8) ;
  - le service IA n'était pas démarré pendant l'audit (port 8000 fermé) : l'analyse échoue tant
    qu'il ne l'est pas.
- **Risque** : échec de l'étape « analyse » en pleine démonstration.
- **Correction** : documenter une seule commande, testée, depuis le `.venv` racine
  (`uvicorn ai_soc_ml.api:app --host 127.0.0.1 --port 8000`), et figer les versions qui
  fonctionnent. Ne rien installer sans votre accord.
- **Temps** : 30 minutes.

### I4. Les limites du modèle doivent être dites, pas découvertes
- **Preuve** : [m25-audit-module-ia.md](m25-audit-module-ia.md). Isolation Forest entraîné sur
  **256 flux synthétiques**, jamais validé sur du trafic réel. Il réagit surtout aux volumes
  extrêmes : un scan d'un paquet vers 3389 ou le port 4444 restent « normaux ». 8 des 17 colonnes
  ne servent jamais.
- **Ce qui est déjà bien** : l'interface dit qu'un signal d'anomalie n'est pas une attaque
  confirmée, et les priorités d'alerte ont été corrigées (Mission 25B).
- **Correction** : une diapositive « Limites et suite » dans la présentation (données
  synthétiques, Phase 2 CIC-IDS2017 préparée mais non intégrée). Pas de changement du modèle.
- **Temps** : 30 minutes (dans la préparation de la présentation).

## 4. Constats mineurs

| # | Constat | Preuve | Correction conseillée | Temps |
|---|---|---|---|---|
| M1 | Test d'alertes concurrentes instable | `m24-v04-alerts.mongodb.integration.test.ts` échoue environ 1 fois sur 3 sous forte charge (mesuré avant AUTH-03). Il a réussi aux deux passages de cet audit | Ne plus exiger que les deux ordres de course se produisent | 30 min |
| M2 | Taille du dépôt local | 375 Mio dans `.git`. Ce sont les CSV CIC-IDS2017 bruts de la conversion vers LFS, rattachés à aucune branche, **jamais publiés** | `git gc --prune=now` après sauvegarde (I1), avec votre accord | 10 min |
| M3 | Références Git temporaires | Plus de 100 références `refs/agents/*` et `refs/codex/*` laissées par des outils d'assistance. Non poussées par défaut | Les supprimer après sauvegarde, avec votre accord | 5 min |
| M4 | Règle `.gitignore` en double | `/datasets/CIC-IDS2017/*.csv` est ignoré alors que ces fichiers sont suivis par Git LFS | Retirer la règle ou la commenter | 5 min |
| M5 | Pas de secret entre Express et le service IA | `AI_SOC_ML_SHARED_SECRET` absent du `.env` : `/predict` répond sans signature. Acceptable car tout écoute sur 127.0.0.1 | Définir le même secret des deux côtés pour la démo, ou le présenter comme option de production | 10 min |
| M6 | Adresse e-mail non vérifiée à l'inscription par formulaire | N'importe qui peut demander un compte au nom d'une adresse. Atténué : compte inactif jusqu'à validation par l'administrateur, et code e-mail exigé à chaque connexion | Mentionner la limite ; option future : lien de confirmation | — |
| M7 | E-mails dans le journal de sécurité | Les échecs de connexion enregistrent l'adresse saisie (choix assumé pour l'investigation) | Le mentionner (RGPD) ; option : n'enregistrer qu'une empreinte | 20 min |
| M8 | Dépendances en retard de version | 0 vulnérabilité, mais express 5.2.1 → 5.3.0, vite 8.4.1 → 8.4.4, recharts 3.10 → 3.11, etc. ; 150 entrées du `package-lock` sans empreinte `integrity` | Mettre à jour **après** la soutenance, pas avant | 1 h |
| M9 | Code de connexion dépendant d'Internet | La double authentification passe par Gmail (SMTP 465). Sans réseau le jour J, plus aucune connexion | Prévoir un plan B documenté (`AI_SOC_AUTH_OTP` désactivé le temps de la démo, puis réactivé) ; changer le mot de passe d'application Gmail après la soutenance | 15 min |

Remarque : le serveur de développement Vite n'envoie pas de CSP. C'est normal : la CSP stricte
est définie dans [deploy/nginx/security-headers.conf](../deploy/nginx/security-headers.conf),
pour un déploiement derrière nginx.

## 5. Points forts

- **Authentification complète et défendue en profondeur** : Argon2id, sessions MongoDB à
  identifiant haché, expiration après 30 minutes d'inactivité et 8 heures au maximum, révocation à
  chaque changement de mot de passe, double authentification par code e-mail (HMAC, 5 minutes),
  connexion et inscription Google (PKCE, `state`, `nonce`), inscriptions validées par un
  administrateur et plafonnées à 50.
- **Protections HTTP** : helmet, garde CSRF (`Origin` + en-tête dédié), limitation de débit sur
  toutes les routes sensibles, corps JSON limité à 16 Ko, imports limités (1 fichier, taille
  maximale), `Cache-Control: no-store` sur toute l'API, messages d'erreur sans détail interne.
- **Droits cohérents sur toutes les routes** : lecture pour tout compte connecté ; analyse,
  imports et alertes pour `analyst` et `admin` ; gestion des comptes et suppression des prédictions
  pour `admin` seulement.
- **Contrat IA strict de bout en bout** (zod `.strict()` côté Express, Pydantic `extra="forbid"`
  côté FastAPI), vérification du modèle au chargement, signature HMAC optionnelle des échanges.
- **Tests nombreux et isolés** : 647 tests backend sur deux versions de Node, 133 frontend,
  113 IA, scénarios de bout en bout dans un vrai navigateur ; les tests MongoDB refusent toute
  base non isolée.
- **Traçabilité** : journal de sécurité structuré sans secret, un document par mission dans
  `docs/`, audits antérieurs (Missions 24 et 25) conservés.

## 6. Ordre conseillé avant la soutenance

1. I1 : sauvegarde du dépôt (5 min).
2. I3 et M9 : procédure de démonstration écrite et répétée, avec plan B sans Internet (45 min).
3. I2 : mise à jour du README (1 h).
4. I4 : diapositive « Limites » dans la présentation.
5. Le reste peut attendre après la soutenance.

## 7. Suivi

- **I1, fait le 15/12/2026** : sauvegarde `ai-soc-main-20261215-d1779c9.bundle` (1,1 Mo) sur le
  disque externe D:, dossier `ai-soc-sauvegarde`. Restauration testée par `git clone` : 34 commits,
  299 fichiers, arbre identique au projet. Non inclus : les CSV CIC-IDS2017 (Git LFS), les travaux
  non commités du dossier `services/ml-api`, les fichiers `.env`.
- **I2, fait le 15/12/2026** : README réécrit (architecture, état, lancement Windows, comptes,
  routes complètes, limites du modèle). La commande de lancement du service IA a été testée sur
  un port temporaire : `/health` répond avec l'empreinte attendue du modèle.
- **I3, en partie** : commande de lancement documentée et testée (le `.venv` racine) ; versions
  Python non figées (pas de modification des environnements sans accord).
