# Procédure de validation sur un serveur nginx HTTPS réel (Mission 24, V-02)

Cette procédure s'exécute **sur le serveur cible, après un déploiement autorisé**. Elle ne déploie rien et ne modifie aucune donnée : toutes les requêtes sont en lecture seule, ou sont des `POST /api/v1/auth/logout` **sans session**.

Notations : `<DOMAINE>` désigne le nom public (par exemple `soc.exemple.fr`) et `<RACINE_FRONTEND>` le dossier du build. Ne jamais utiliser `localhost` pour la validation finale, car les navigateurs n'y appliquent pas HSTS.

Chaque étape produit un résultat à reporter dans la grille de la section 7.

## 0. Prérequis

- nginx ≥ 1.25.1 (directive `http2 on;`), un certificat valide pour `<DOMAINE>` (ou un certificat de préproduction, voir 3.1).
- `deploy/nginx/ai-soc.conf` installé dans `/etc/nginx/sites-available/`, avec les espaces réservés remplacés.
- `deploy/nginx/security-headers.conf` copié **sans modification** vers `/etc/nginx/snippets/ai-soc-security-headers.conf`.
- Variables de l'API : voir [../README.md](../README.md), en particulier `FRONTEND_ORIGIN=https://<DOMAINE>` (sans barre finale).
- Sur le poste de contrôle : `bash`, `curl`, `openssl`, Node.js ≥ 22, Edge ou Chrome.

## 1. Syntaxe nginx

Sur le serveur :

```sh
sudo nginx -t
```

Attendu : `syntax is ok` et `test is successful`. Aucun avertissement `duplicate` ni `conflicting server name`.

```sh
sudo nginx -T 2>/dev/null | grep -n 'include /etc/nginx/snippets/ai-soc-security-headers.conf'
sudo nginx -T 2>/dev/null | grep -n 'add_header'
```

Attendu :
- l'inclusion apparaît dans **chaque** `location` qui sert le frontend (`/`, `/assets/`) ;
- aucun autre `add_header` de sécurité n'est défini ailleurs. Un `add_header` local supprime l'héritage nginx des en-têtes inclus.

Le fichier copié doit être identique à la référence :

```sh
sha256sum deploy/nginx/security-headers.conf /etc/nginx/snippets/ai-soc-security-headers.conf
```

Les deux empreintes doivent être égales.

Après validation seulement : `sudo systemctl reload nginx`.

**Option sans serveur** : contrôle de syntaxe dans un conteneur jetable, avec un certificat auto-signé.

```sh
docker run --rm -v "$PWD/ai-soc.conf:/etc/nginx/conf.d/default.conf:ro" \
  -v "$PWD/snippets:/etc/nginx/snippets:ro" -v "$PWD/certs:/etc/ssl/ai-soc:ro" nginx:stable nginx -t
```

Ce contrôle valide la syntaxe, pas le comportement.

## 2. Contrôle HTTP, TLS, en-têtes, HSTS et CSRF : `https-check.sh`

Depuis le dépôt, sur le poste de contrôle :

```sh
bash deploy/validation/https-check.sh https://<DOMAINE>
# Préproduction avec une autorité interne :
bash deploy/validation/https-check.sh https://<DOMAINE> --cacert <autorite.pem>
```

| Bloc | Vérification | Attendu |
|---|---|---|
| 1 | `http://<DOMAINE>/alerts?x=1` | 301 vers `https://` |
| 2 | TLS 1.2, TLS 1.3 | acceptés, certificat valide |
| 2 | TLS 1.0, TLS 1.1 | refusés, ou « NON TESTÉ » (voir section 5) |
| 3 | CSP, HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP, CORP | valeur **exacte** de `security-headers.conf` sur `/`, `/alerts` et un fichier `/assets/*.js` |
| 3 | `Cache-Control` | `no-cache` sur la page, `immutable` sur les assets ; type JavaScript pour l'asset (détecte un `index.html` servi à la place) |
| 4 | HSTS | une seule occurrence, `max-age` ≥ 31536000, `includeSubDomains` |
| 5 | `/api/v1/health` | `no-store`, HSTS non dupliqué, version de nginx masquée |
| 6 | `POST /api/v1/auth/logout` sans `Origin`, avec une `Origin` étrangère, avec `http://<DOMAINE>`, ou sans `X-CSRF-Guard` | 403 `CSRF_REJECTED` |
| 6 | `Origin: https://<DOMAINE>` et `X-CSRF-Guard` | 401 `UNAUTHENTICATED` (le contrôle CSRF est franchi ; aucune session, rien n'est modifié) |

Codes de sortie : 0 si tout est conforme, 1 en cas d'échec, 2 en cas d'erreur d'usage.

## 3. Navigateur réel automatisé : `browser-check.mjs --url`

```sh
node deploy/validation/browser-check.mjs --url https://<DOMAINE>
```

Le script lance Edge ou Chrome sans interface, avec un profil temporaire supprimé à la fin. Il vérifie :
- les en-têtes reçus par le navigateur et l'application effective des feuilles de style ;
- l'absence de violation CSP ;
- le blocage d'un cadre depuis une page d'une autre origine (clickjacking) ;
- le contrôle CSRF/Origin par un `fetch` réel du navigateur : 401 avec le garde, 403 `CSRF_REJECTED` sans lui ;
- **HSTS réellement appliqué** : après une visite HTTPS, `http://<DOMAINE>/` est redirigé en interne (307, `Non-Authoritative-Reason: HSTS`).

Le résultat est un JSON avec `ok`, `checks` et `skipped`. Le code de sortie vaut 0 seulement si tout est conforme.

### 3.1 Préproduction avec un certificat auto-signé

Ne pas utiliser `--insecure`, qui rend HSTS invérifiable. Épingler le certificat à la place :

```sh
SPKI=$(openssl x509 -in cert.pem -pubkey -noout | openssl pkey -pubin -outform der \
  | openssl dgst -sha256 -binary | base64)
node deploy/validation/browser-check.mjs --url https://<DOMAINE> --spki "$SPKI"
```

Si `<DOMAINE>` n'est pas résolu par le DNS, le faire pointer vers le serveur dans le fichier `hosts` du poste de contrôle.

## 4. Contrôle manuel dans un navigateur

À faire avec un compte de test autorisé, jamais avec des données réelles sensibles.

1. **Console** : aucune erreur `Content Security Policy` pendant la connexion, la liste et le détail des alertes, un commentaire, un import et l'administration.
2. **Réseau** : chaque `POST`, `PATCH` et `DELETE` de l'API porte `Origin: https://<DOMAINE>` et `X-CSRF-Guard`. Les réponses de l'API portent `Cache-Control: no-store`.
3. **Application > Cookies** : `ai-soc.sid` porte `Secure`, `HttpOnly`, `SameSite=Lax`, sans attribut `Domain`.
4. **HSTS** : après la première visite, saisir `http://<DOMAINE>`. L'onglet Réseau montre `307 Internal Redirect`.
5. **Clickjacking** : une page d'un autre domaine contenant `<iframe src="https://<DOMAINE>/">` affiche un cadre vide, et la console mentionne `frame-ancestors`.
6. **Déconnexion** : après la déconnexion, le retour arrière du navigateur ne réaffiche aucune donnée sans nouvelle requête authentifiée.

## 5. Limites connues

- **TLS 1.0/1.1** : un OpenSSL client ≥ 3 ne sait souvent plus proposer ces versions. Le script affiche alors « NON TESTÉ », un avertissement, et ne conclut pas. Confirmer le refus avec `testssl.sh --protocols https://<DOMAINE>` ou `nmap --script ssl-enum-ciphers -p 443 <DOMAINE>`.
- **HSTS sur `localhost`** : Edge et Chrome ne l'appliquent pas, d'où l'obligation d'utiliser un vrai nom de domaine.
- **Syntaxe nginx** : `nginx -t` ne peut être exécuté que là où nginx (ou Docker) est installé.
- **Préchargement HSTS (`preload`)** : volontairement absent, c'est une décision distincte et difficilement réversible.

## 6. Contrôles négatifs recommandés en préproduction

Pour s'assurer que les outils détectent bien les défauts, modifier **temporairement** une préproduction, jamais la production :

| Défaut introduit | Détection attendue |
|---|---|
| `include` des en-têtes retiré dans `location /assets/` | `https-check.sh` bloc 3 en échec |
| `FRONTEND_ORIGIN` erroné côté API | bloc 6 : la requête légitime reçoit 403 au lieu de 401 |
| `frame-ancestors` retiré de la CSP | `browser-check` : clickjacking en échec |

Remettre ensuite la configuration de référence et relancer les sections 1 à 3.

## 7. Grille de résultat

| Étape | Résultat (OK / ÉCHEC / NON TESTÉ) | Preuve (sortie, capture) |
|---|---|---|
| 1. `nginx -t` et inclusion des en-têtes | | |
| 2. `https-check.sh`, code de sortie | | |
| 2. TLS 1.0/1.1 (testssl.sh si NON TESTÉ) | | |
| 3. `browser-check.mjs --url`, `ok` | | |
| 3. HSTS appliqué par le navigateur | | |
| 4. Contrôle manuel, points 1 à 6 | | |

La validation V-02 n'est acquise que si toutes les lignes sont « OK ».
