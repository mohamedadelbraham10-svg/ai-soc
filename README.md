# AI-SOC

Projet académique de mastère : plateforme SOC expérimentale avec import d’événements réseau, analyse par un modèle de détection d’anomalies, alertes et gestion des comptes.

Le projet fonctionne en local uniquement. Aucun déploiement n’est fourni ; le dossier [deploy/](deploy/README.md) décrit seulement une référence de proxy HTTPS.

## Architecture

| Composant | Technologie | Adresse locale |
|---|---|---|
| Interface | React 19, Vite, Tailwind, Recharts | `http://localhost:5173` |
| API | Express 5, TypeScript | `127.0.0.1:3000` (relayée par Vite sous `/api/v1`) |
| Base de données | MongoDB 8 (serveur local, autonome) | `127.0.0.1:27017` |
| Service IA | FastAPI, scikit-learn (Isolation Forest) | `127.0.0.1:8000` |

Le navigateur ne parle qu’à Express. Express seul appelle le service IA ; il peut signer les échanges avec un secret partagé (`AI_SOC_ML_SHARED_SECRET`).

## État du projet

- **Sprints 1 à 3** : interface, API, sessions et rôles (`admin`, `analyst`, `viewer`) ; import contrôlé de CSV et JSON Lines ; consultation des événements ; analyse IA et enregistrement des prédictions.
- **Alertes et tableau de bord** : alertes avec priorité de triage, assignation, historique et commentaires ; synthèse de l’activité.
- **Missions 22 à 26** : corrections backend et frontend, audits de sécurité et leurs corrections, audit du module IA, contrôles de cohérence.
- **Missions MONGODB-01 à 06** : sécurisation de la connexion MongoDB et des migrations.
- **Missions AUTH-01 à 07** : double authentification par code e-mail, connexion et inscription avec Google, inscription par formulaire validée par un administrateur, changement d’adresse et récupération du mot de passe.

L’état détaillé et les limites sont dans [docs/audit-final-ai-soc.md](docs/audit-final-ai-soc.md).

## Prérequis

- Windows 11, PowerShell.
- Node.js 24 LTS et npm (Node 26 est aussi testé).
- MongoDB Community Server lancé localement sur `127.0.0.1:27017`.
- Python 3.14 et l’environnement virtuel `.venv` à la racine du dépôt, qui contient le paquet `ai_soc_ml` (FastAPI, uvicorn, scikit-learn 1.9.1).

## Configuration locale

1. Depuis la racine, copier `backend/.env.example` vers `backend/.env` : `Copy-Item backend/.env.example backend/.env`.
2. Générer des secrets indépendants d’au moins 32 caractères, par exemple avec `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64'))"`, puis renseigner `SESSION_SECRET` et `SESSION_STORE_HMAC_KEY`.
3. Vérifier `MONGODB_URI`, `MONGODB_DB` et `FRONTEND_ORIGIN`.
4. Options, toutes décrites dans `backend/.env.example` :
   - double authentification par e-mail (`AI_SOC_AUTH_OTP`, `AI_SOC_OTP_HMAC_KEY`, `AI_SOC_SMTP_*`) : voir [docs/auth-01-double-authentification.md](docs/auth-01-double-authentification.md) et, pour Gmail, [docs/auth-07-code-par-email-reel.md](docs/auth-07-code-par-email-reel.md) ;
   - connexion Google (`AI_SOC_GOOGLE_CLIENT_ID`, `AI_SOC_GOOGLE_CLIENT_SECRET`) : voir [docs/auth-02-connexion-google.md](docs/auth-02-connexion-google.md) ;
   - secret partagé avec le service IA (`AI_SOC_ML_SHARED_SECRET`, même valeur dans l’environnement de FastAPI).
5. Ne jamais committer `backend/.env`.

## Installation et démarrage

Quatre terminaux PowerShell, depuis la racine du dépôt.

**1. API**

```powershell
cd backend
npm install
npm run dev
```

**2. Interface**

```powershell
cd frontend
npm install
npm run dev
```

Vite sert l’interface et relaie `/api/v1/*` vers Express : le navigateur garde une seule origine.

**3. Service IA**

```powershell
.\.venv\Scripts\uvicorn.exe ai_soc_ml.api:app --host 127.0.0.1 --port 8000
```

FastAPI charge le modèle de `services/ml-api/models/` au démarrage et refuse de démarrer s’il est absent ou incohérent. Vérification : `http://127.0.0.1:8000/health` renvoie le nom du modèle et son empreinte SHA-256. Sans ce service, l’import et la consultation fonctionnent, mais pas l’analyse.

**4. Premier administrateur** (une seule fois)

```powershell
cd backend
npm run admin:create
```

La saisie du mot de passe est masquée. La commande refuse de créer un deuxième administrateur actif. En cas de perte d’accès avec la double authentification active : `npm run auth:recover`.

## Comptes et connexion

- Connexion par e-mail et mot de passe (Argon2id), puis code à 6 chiffres envoyé par e-mail, valable 5 minutes, si la double authentification est active.
- Connexion avec Google pour un compte lié ; pas de code e-mail dans ce cas, Google ayant déjà authentifié l’utilisateur.
- Inscription par formulaire ou avec Google : le compte est créé inactif, avec le rôle `viewer`, et n’est utilisable qu’après acceptation par un administrateur (page Utilisateurs).
- Sessions : expiration après 30 minutes d’inactivité et 8 heures au maximum ; toutes les sessions d’un compte sont fermées quand son mot de passe change.

## Routes de l’API

Toutes les routes sont sous `/api/v1`. Les requêtes qui modifient des données exigent l’origine du frontend et l’en-tête `X-CSRF-Guard: 1`.

**Public**

- `GET /health`
- `POST /auth/login`, `GET|POST|DELETE /auth/login/otp`, `POST /auth/login/otp/resend`
- `POST /auth/signup`
- `GET /auth/google`, `POST /auth/google/start`, `GET /auth/google/callback`
- `GET|POST /auth/password-reset`, `POST /auth/password-reset/confirm`

**Utilisateur connecté**

- `GET /auth/me`, `POST /auth/logout`
- `POST /auth/password` (changement), `POST /auth/password/first` (premier mot de passe d’un compte créé avec Google)
- `GET|POST|DELETE /auth/email`, `POST /auth/email/confirm` (changement d’adresse)
- `GET|POST|DELETE /auth/google/link` (liaison du compte Google)
- `GET /dashboard/summary`
- `GET /imports/profiles`, `GET /imports?limit=20&before=...`, `GET /imports/:importId`
- `GET /events`, `GET /events/:eventId`
- `GET /predictions?limit=20&before=...` (filtres `eventId`, `importId`, `anomaly`, `from`, `to`), `GET /predictions/:predictionId`
- `GET /alerts?status=open&priority=high&page=1&limit=20`, `GET /alerts/stats`, `GET /alerts/assignees`, `GET /alerts/:alertId`, `GET /alerts/:alertId/history`

**Rôle `analyst` ou `admin`**

- `POST /imports?logicalName=...&format=csv&profile=network-flow-v1`
- `POST /analysis` avec `eventId` (enregistre la prédiction et crée une alerte si le flux est anormal)
- `PATCH /alerts/:alertId/status`, `PATCH /alerts/:alertId/assignment`, `POST /alerts/:alertId/comments`, `POST /alerts/:alertId/reopen`

**Rôle `admin`**

- `GET /admin/status`, `GET|POST /admin/users`, `PATCH /admin/users/:userId` (rôle, activation, validation d’une inscription), `PUT /admin/users/:userId/password`
- `DELETE /predictions/:predictionId`

`GET /test/protected` n’existe qu’en développement et en test.

L’import attend un seul champ fichier nommé `file` en `multipart/form-data`. `format` et `profile` sont validés côté serveur ; le nom de fichier et son type MIME ne remplacent jamais la validation du contenu. Les profils sont documentés dans [docs/sprint-2.md](docs/sprint-2.md). Limites : 25 Mio par fichier, 100 000 enregistrements, 64 Kio par ligne JSON Lines, 65 536 caractères par enregistrement CSV, 20 colonnes ; les fichiers ZIP sont refusés.

## Modèle d’IA et limites

- Isolation Forest entraîné sur **256 flux synthétiques** de démonstration (`services/ml-api/src/ai_soc_ml/synthetic_demo.py`). Il n’a **jamais été validé sur du trafic réseau réel**.
- Six champs par flux : ports source et destination, octets, paquets, durée, protocole. Aucune adresse IP n’est utilisée.
- Un « signal d’anomalie » signifie que le flux s’écarte des exemples d’entraînement ; **ce n’est pas une attaque confirmée**. Le modèle réagit surtout aux volumes extrêmes.
- La priorité d’une alerte est une règle de triage fondée sur l’écart entre le score et le seuil, pas une gravité d’attaque (voir [docs/alerts.md](docs/alerts.md)).
- Des expériences sur le jeu CIC-IDS2017 (Git LFS) ont été préparées, mais ne sont pas intégrées au modèle utilisé.

Détails : [docs/sprint-3.md](docs/sprint-3.md) et [docs/m25-audit-module-ia.md](docs/m25-audit-module-ia.md).

## Vérifications

```powershell
cd backend
npm run lint
npm run typecheck:test
npm test
npm run build
```

```powershell
cd frontend
npm run lint
npm test
npm run build
```

```powershell
cd services/ml-api
..\..\.venv\Scripts\python.exe -m pytest tests
```

Les tests MongoDB du backend n’utilisent qu’une base isolée, désignée par `AI_SOC_MONGODB_TEST_URI` ; ils refusent la base de développement. Au démarrage, l’API réconcilie les imports restés en état `processing`. En production, le cookie `Secure` suppose que le site est servi en HTTPS.

## Documentation

- [docs/](docs/) : un document par sprint et par mission (décisions, tests, limites).
- [docs/audit-final-ai-soc.md](docs/audit-final-ai-soc.md) : audit final.
- [deploy/README.md](deploy/README.md) : référence de proxy HTTPS (non déployée).
