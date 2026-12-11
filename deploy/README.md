# Déploiement de référence — proxy HTTPS (Mission 24, V-02)

Ce dossier décrit **une référence**. Rien n'y est déployé automatiquement.

| Fichier | Rôle |
|---|---|
| `nginx/ai-soc.conf` | Proxy HTTPS : redirection HTTP → HTTPS, fichiers du frontend, `/api/` vers Express (`127.0.0.1:3000`) |
| `nginx/security-headers.conf` | En-têtes de sécurité des pages : CSP, HSTS, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP, CORP. Source unique, lue aussi par le script de validation |
| `validation/browser-check.mjs` | Validation dans un vrai navigateur (Edge ou Chrome sans interface) : `--build` avant déploiement, `--url` sur le serveur HTTPS réel |
| `validation/https-check.sh` | Contrôle du serveur HTTPS réel (curl, openssl, lecture seule) : redirection, TLS, en-têtes exacts, HSTS, CSRF/Origin |
| `validation/PROCEDURE-HTTPS.md` | **Procédure complète de validation sur un serveur nginx HTTPS réel** et grille de résultat |

## Prérequis de l'API (production)

Variables d'environnement de l'API :
- `NODE_ENV=production` ;
- `AI_SOC_TRUST_PROXY=loopback` ;
- `MONGODB_DB` ;
- `AI_SOC_ML_SHARED_SECRET` ;
- `FRONTEND_ORIGIN=https://<DOMAINE>`.

Sans les quatre premières, l'API refuse de démarrer. `FRONTEND_ORIGIN` doit être l'origine publique exacte : l'API contrôle l'en-tête `Origin` de chaque modification.

## 1. Validation automatique avant déploiement

Le script vérifie les en-têtes, l'absence de violation CSP, le formulaire de connexion (`Origin`, `X-CSRF-Guard`) et le blocage du clickjacking. L'API est simulée : aucune base, aucun compte, aucun secret n'est utilisé.

```sh
cd frontend
npx vite build --outDir <DOSSIER_TEMPORAIRE>/build --emptyOutDir
cd ..
node deploy/validation/browser-check.mjs --build <DOSSIER_TEMPORAIRE>/build
```

Code de sortie : 0 si tout est conforme, 1 si une vérification échoue, 2 en cas d'erreur d'usage.

Pour vérifier un autre jeu d'en-têtes : `--headers <fichier>`. Pour un autre navigateur : `--browser <chemin>`.

## 2. Contrôle sur le déploiement HTTPS réel

La procédure complète et outillée (syntaxe nginx, `https-check.sh`, `browser-check.mjs --url`, limites) est dans [validation/PROCEDURE-HTTPS.md](validation/PROCEDURE-HTTPS.md). Résumé des points manuels, non vérifiables en HTTP local :

1. `curl -sI https://<DOMAINE>/` : les en-têtes de `security-headers.conf` sont présents.
2. `curl -sI http://<DOMAINE>/` : redirection 301 vers HTTPS.
3. Dans le navigateur, outils de développement :
   - **Console** : aucune erreur « Content Security Policy » pendant la connexion, la consultation des alertes, un import et l'administration.
   - **Réseau** : les requêtes `POST`/`PATCH` de l'API portent `Origin: https://<DOMAINE>`.
   - **Application > Cookies** : `ai-soc.sid` est `Secure`, `HttpOnly`, `SameSite=Lax`.
4. HSTS : après une première visite en HTTPS, saisir `http://<DOMAINE>` dans le navigateur. La redirection doit être interne (code 307 « Internal Redirect » dans l'onglet Réseau).
5. Clickjacking : une page d'un autre domaine contenant `<iframe src="https://<DOMAINE>/">` affiche un cadre vide. La console mentionne `frame-ancestors`.

## Points d'attention

- Dans nginx, un bloc `location` qui contient un `add_header` n'hérite d'aucun `add_header` du niveau supérieur. Chaque bloc qui sert le frontend doit donc inclure `security-headers.conf`.
- HSTS n'a pas de `preload` : son inscription dans les navigateurs est difficilement réversible, c'est une décision à prendre à part.
- Toute ressource externe ajoutée au frontend (police, script, image d'un autre domaine) sera bloquée par la CSP. Il faut alors l'ajouter explicitement à la directive concernée, puis relancer la validation.
