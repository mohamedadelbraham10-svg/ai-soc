# Déploiement hébergé gratuit — Render + MongoDB Atlas + Vercel (Mission DEPLOY-01)

Ce déploiement complète la référence locale (`deploy/README.md`, nginx sur un serveur unique). Il
repose sur des offres gratuites :

| Élément | Hébergeur | Rôle |
|---|---|---|
| Frontend (React) | Vercel | Fichiers statiques, en-têtes de sécurité, relais de `/api/v1/*` vers Render |
| API Express + service ML FastAPI | Render (Docker, offre gratuite) | Un seul conteneur : FastAPI reste sur `127.0.0.1:8000` |
| Base de données | MongoDB Atlas (grappe M0 gratuite) | Connexion `mongodb+srv://` chiffrée (TLS) |
| E-mails (codes de connexion) | Brevo (API HTTPS) | Render gratuit bloque les ports SMTP 465 et 587 |

```
Navigateur ──HTTPS──> Vercel ──HTTPS /api/v1──> Render ──> Express ──127.0.0.1──> FastAPI
                                                              └──TLS──> MongoDB Atlas
                                                              └──HTTPS──> Brevo, Gemini
```

Le navigateur ne voit qu'une origine (Vercel) : le cookie de session reste `Secure`, `HttpOnly`,
`SameSite=Lax`, et la protection CSRF par `Origin` est inchangée.

## Le mode hébergé (`AI_SOC_HOSTING=render`)

Sans cette variable, toutes les règles locales restent en vigueur. Avec elle, et seulement en
production :

| Règle locale | En mode hébergé |
|---|---|
| Express écoute sur `127.0.0.1` | Écoute sur `0.0.0.0` (le conteneur n'est joignable que par le proxy de Render) |
| MongoDB local uniquement | Uniquement une adresse Atlas `mongodb+srv://` avec identifiants ; `tls=false`, `tlsInsecure`, `proxyHost`… refusés |
| `AI_SOC_TRUST_PROXY=loopback` obligatoire | Remplacé par `AI_SOC_TRUST_PROXY_HOPS` (nombre exact de proxys, de 1 à 5, mesuré sur le déploiement réel) |
| Envoi des codes par SMTP | `AI_SOC_MAIL_TRANSPORT=brevo` possible (API HTTPS de Brevo) |
| Service ML sur `127.0.0.1` | **Inchangé** (même conteneur) |
| Secret ML, double authentification, `MONGODB_DB` obligatoires | **Inchangé** |

Tests : `backend/test/deploy-01.hosting.test.ts`.

### Limites connues

- **Mise en veille** : Render gratuit arrête le service après 15 minutes sans requête. Le premier
  accès suivant prend environ une minute. Avant une démonstration, ouvrir l'application quelques
  minutes à l'avance.
- **Adresse IP des clients** : Express prend l'adresse située avant les proxys (Vercel, Cloudflare,
  puis deux relais Render : mesuré en regardant le champ `ip` d'un événement `auth.login.failure`).
  Une valeur trop faible donne l'adresse d'un proxy (Cloudflare) : un seul visiteur pourrait alors
  bloquer tous les autres. Avec la valeur adaptée au passage par Vercel, une personne qui appelle
  directement l'adresse `onrender.com` peut fausser cette adresse et contourner la limite de
  tentatives **par IP**. La limite **par compte** reste effective.
- **Atlas ouvert à toutes les adresses** (`0.0.0.0/0`) : Render gratuit n'a pas d'adresse IP sortante
  fixe. La base reste protégée par TLS et par un identifiant et un mot de passe forts.
- Brevo gratuit : 300 e-mails par jour.

## Procédure

### 1. MongoDB Atlas

1. Créer un compte sur <https://www.mongodb.com/cloud/atlas/register>, puis une grappe **M0 (Free)**,
   fournisseur AWS, région **Frankfurt (eu-central-1)**.
2. *Database Access* : créer un utilisateur (méthode mot de passe, mot de passe généré, rôle
   *Read and write to any database*).
3. *Network Access* : ajouter `0.0.0.0/0` (voir les limites ci-dessus).
4. *Connect > Drivers* : copier l'adresse, de la forme
   `mongodb+srv://<utilisateur>:<mot_de_passe>@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`.
   Ne pas ajouter de nom de base après le `/` : la base est `MONGODB_DB` (`ai_soc_prod`).

### 2. Brevo

1. Créer un compte sur <https://www.brevo.com>.
2. *Senders, domains & dedicated IPs > Senders* : ajouter l'adresse d'expédition (par exemple l'adresse
   Gmail de l'administrateur) et la valider par le lien reçu.
3. *SMTP & API > API keys* : créer une clé API (`xkeysib-…`).
4. *Security > Authorised IPs* : désactiver le blocage des adresses inconnues (les adresses de Render
   changent), sinon les envois sont refusés.

### 3. Render

1. Créer un compte sur <https://render.com> et le relier au compte GitHub du dépôt.
2. *New > Blueprint*, choisir le dépôt : Render lit `render.yaml` et crée le service `ai-soc-api`.
3. Saisir les valeurs demandées :
   - `MONGODB_URI` : l'adresse Atlas de l'étape 1 ;
   - `FRONTEND_ORIGIN` : l'adresse Vercel, par exemple `https://ai-soc.vercel.app` (à corriger à
     l'étape 5 si Vercel en attribue une autre) ;
   - `AI_SOC_BREVO_API_KEY` : la clé Brevo ;
   - `AI_SOC_SMTP_FROM` : l'adresse validée chez Brevo.
4. Facultatif, assistant : ajouter `AI_SOC_GEMINI_API_KEY` dans *Environment*.
5. Attendre la fin du déploiement, puis vérifier
   `https://<service>.onrender.com/api/v1/health` → `{"status":"ok"}`.

Les secrets `SESSION_SECRET`, `SESSION_STORE_HMAC_KEY`, `AI_SOC_ML_SHARED_SECRET` et
`AI_SOC_OTP_HMAC_KEY` sont générés par Render. Ils ne figurent nulle part dans le dépôt.

### 4. Premier administrateur

Depuis la racine du dépôt, sur ce poste :

```powershell
powershell -ExecutionPolicy Bypass -File deploy/render/create-admin-atlas.ps1
```

Le script demande l'adresse Atlas (saisie masquée), puis l'adresse e-mail, le nom et le mot de passe
de l'administrateur. L'adresse e-mail doit être réelle : le code de connexion y est envoyé.

### 5. Vercel

1. Si l'adresse Render n'est pas celle de `frontend/vercel.json` (actuellement
   `https://ai-soc-api-37d7.onrender.com`), corriger la destination de la première réécriture.
2. Dans un terminal :

   ```powershell
   npm i -g vercel
   vercel login
   cd frontend
   vercel link --project ai-soc --yes
   vercel deploy --prod
   ```

3. Si l'adresse de production n'est pas celle saisie pour `FRONTEND_ORIGIN`, corriger la variable
   dans Render (le service redémarre).

### 6. Vérifications

1. `https://<projet>.vercel.app` : la page de connexion s'affiche, l'indicateur de service est vert.
2. Connexion de l'administrateur : le code arrive par e-mail, puis le tableau de bord s'affiche.
3. Outils de développement > *Application > Cookies* : `ai-soc.sid` est `Secure`, `HttpOnly`,
   `SameSite=Lax`.
4. Import du fichier de démonstration et analyse : les prédictions du service ML apparaissent.

Contrôle automatique des en-têtes sur le site réel :

```sh
node deploy/validation/browser-check.mjs --url https://<projet>.vercel.app
```
