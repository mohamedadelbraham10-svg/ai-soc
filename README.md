# AI-SOC

Projet académique de mastère : plateforme SOC expérimentale avec gestion d’événements, alertes et classification ML.

## État du projet

Le Sprint 1 fournit le frontend React, l’API Express, MongoDB, l’authentification par session et les rôles. Le Sprint 2 ajoute l’import contrôlé de CSV UTF-8 et JSON Lines UTF-8 selon deux profils autorisés. Le Sprint 3 ajoute la consultation des événements, l’analyse ML interne des flux, la persistance des prédictions et leur consultation. Express reste le seul point d’accès du navigateur au service ML.

## Prérequis

- Node.js 24 LTS et npm.
- MongoDB Community Server lancé localement, accessible sur `127.0.0.1:27017`.
- Windows 11, PowerShell et VS Code pour l’environnement de développement visé.

## Configuration locale

1. Depuis la racine, copier `backend/.env.example` vers `backend/.env` avec `Copy-Item backend/.env.example backend/.env`.
2. Générer deux secrets indépendants d’au moins 32 caractères, par exemple avec `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64'))"`, puis renseigner `SESSION_SECRET` et `SESSION_STORE_HMAC_KEY` dans `backend/.env`.
3. Vérifier `MONGODB_URI`, `MONGODB_DB` et `FRONTEND_ORIGIN` dans ce fichier.
4. Ne jamais committer `backend/.env`.

## Installation et démarrage

Dans un terminal PowerShell, depuis la racine du dépôt :

```powershell
cd backend
npm install
npm run dev
```

Dans un second terminal :

```powershell
cd frontend
npm install
npm run dev
```

Vite sert l’interface et relaie `/api/v1/*` vers Express sur le port 3000. Les requêtes du navigateur gardent donc une seule origine.

Créer le premier administrateur dans un troisième terminal :

```powershell
cd backend
npm run admin:create
```

La saisie du mot de passe est masquée. Cette commande refuse de créer un deuxième administrateur actif par le bootstrap initial.

## Routes disponibles

- `GET /api/v1/health`
- `POST /api/v1/auth/login`
- `GET /api/v1/auth/me`
- `POST /api/v1/auth/logout`
- `GET /api/v1/admin/status` (rôle admin)
- `GET /api/v1/test/protected` (développement/test uniquement)
- `GET /api/v1/imports/profiles` (utilisateur connecté)
- `POST /api/v1/imports?logicalName=...&format=csv&profile=network-flow-v1` (rôle admin ou analyst)
- `POST /api/v1/analysis` avec `eventId` (rôle admin ou analyst; enregistre la prédiction)
- `GET /api/v1/predictions?limit=20&before=...` (utilisateur connecté; filtres `eventId`, `importId`, `anomaly`, `from`, `to`)
- `GET /api/v1/predictions/:predictionId` (utilisateur connecté)
- `GET /api/v1/dashboard/summary` (utilisateur connecté; compteurs globaux)
- `GET /api/v1/alerts?status=open&priority=high&page=1&limit=20` (utilisateur connecté; filtres et pagination)
- `GET /api/v1/alerts/stats`, `GET /api/v1/alerts/assignees` (utilisateur connecté)
- `GET /api/v1/alerts/:alertId`, `GET /api/v1/alerts/:alertId/history` (utilisateur connecté)
- `PATCH /api/v1/alerts/:alertId/status`, `PATCH /api/v1/alerts/:alertId/assignment` (admin ou analyst)
- `GET /api/v1/imports?limit=20&before=...` (utilisateur connecté)
- `GET /api/v1/imports/:importId` (utilisateur connecté)

Le formulaire POST contient un seul champ fichier nommé `file` en `multipart/form-data`. L’API vérifie aussi l’origine frontend et l’en-tête `X-CSRF-Guard: 1`. `format` et `profile` sont validés côté serveur ; le nom de fichier et son type MIME ne remplacent jamais la validation du contenu.

Les alertes sont générées après la sauvegarde d’une prédiction anormale. Leur priorité est une règle de triage fondée sur l’écart score-seuil et ne représente pas une gravité d’attaque. Les critères et leurs limites sont détaillés dans [docs/alerts.md](docs/alerts.md).

Les profils et leurs champs sont documentés dans [docs/sprint-2.md](docs/sprint-2.md). Les limites initiales sont de 25 Mio par fichier, 100 000 enregistrements, 64 Kio par ligne JSON Lines, 65 536 caractères par enregistrement CSV et 20 colonnes. Les fichiers ZIP sont refusés.

## Vérifications

```powershell
cd backend
npm test
npm run build
npm run typecheck:test
```

```powershell
cd frontend
npm test
npm run build
```

Les tests automatisés couvrent les sessions, les rôles, les parseurs, les profils, le nettoyage et les routes d’import, avec des dépôts simulés pour les tests du repository. Un smoke test local a aussi vérifié les index et les écritures MongoDB. Au démarrage, l’API réconcilie les imports restés en état `processing`. En production, le cookie Secure suppose que le site est servi en HTTPS.

## Service ML local (Sprint 3)

Depuis WSL, lancer FastAPI dans services/ml-api après activation de .venv-wsl :

    source .venv-wsl/bin/activate
    uvicorn ai_soc_ml.api:app --host 127.0.0.1 --port 8000

FastAPI charge l’artifact existant au démarrage et écoute uniquement sur 127.0.0.1:8000. React appelle Express sur POST /api/v1/analysis avec un identifiant d’événement; Express relit le flux, construit les six features autorisées, appelle FastAPI et persiste le résultat dans `predictions`. Le tableau de synthèse et les pages Events et Predictions consultent les données enregistrées. Un signal d’anomalie ne confirme pas une attaque. Voir docs/sprint-3.md.
