# AUTH-01 — Double authentification par e-mail

Rapport d'implémentation du 14 décembre 2026. La fonction est livrée **désactivée** : rien n'a été
déployé, migré ou activé sur `ai_soc_dev`.

## Fonctionnement

1. Email et mot de passe corrects : le serveur crée un défi, envoie un code à 6 chiffres et répond
   `202`. La session ne contient que l'identifiant du défi : aucune route protégée n'est accessible.
2. Code correct : la session est régénérée et ouverte, avec le même rôle qu'avant.

| Route | Réponses |
|---|---|
| `POST /api/v1/auth/login` | `202` code attendu, `401 INVALID_CREDENTIALS`, `429` |
| `POST /api/v1/auth/login/otp` | `200` connecté, `401 INVALID_OTP` ou `OTP_RESTART_REQUIRED`, `429 OTP_RATE_LIMITED` |
| `POST /api/v1/auth/login/otp/resend` | `202`, `401 OTP_RESTART_REQUIRED`, `429 OTP_RESEND_TOO_SOON`, `OTP_RESEND_LIMIT` ou `OTP_RATE_LIMITED` |
| `GET /api/v1/auth/login/otp` | `200` état du défi, `404 OTP_NOT_PENDING` |
| `DELETE /api/v1/auth/login/otp` | `204` abandon |

## Sécurité

| Exigence | Réalisation |
|---|---|
| Code aléatoire | `crypto.randomInt`, 6 chiffres |
| Expiration | Code : 5 minutes. Défi complet : 15 minutes |
| Usage unique | Consommation atomique dans MongoDB ; testée avec des requêtes simultanées |
| Pas de code en clair | HMAC-SHA256 avec une clé dédiée, liée au défi et au compte ; comparaison à temps constant |
| Essais limités | 5 par connexion ; 10 échecs par 15 minutes et 20 par 24 heures pour un compte ; limite par adresse IP existante conservée |
| Renvois limités | 60 secondes d'attente, 3 par connexion, 10 envois par heure pour un compte ; l'ancien code est invalidé et les essais ne sont pas remis à zéro |
| Session | Aucune session authentifiée avant le code ; identifiant régénéré à chaque étape ; HttpOnly, SameSite, CSRF et HMAC des identifiants inchangés |
| Existence d'un compte | Réponse identique pour un compte inconnu, désactivé ou un mauvais mot de passe ; adresse masquée ensuite |
| Journaux | Événements `auth.otp.*` et `auth.recovery.*`, sans code, mot de passe ni clé |

Argon2id, les rôles, les permissions et le service ML ne sont pas modifiés.

## Configuration

Les variables sont décrites dans `backend/.env.example`. `AI_SOC_AUTH_OTP=required` active la
fonction. Elle est obligatoire en production : sans elle, le serveur refuse de démarrer. Hors
production, seul un serveur SMTP local (Mailpit) est accepté : aucun véritable e-mail ne peut partir.

## Récupération d'un administrateur

À utiliser quand l'e-mail n'arrive pas, sur le serveur, dans le dossier `backend` :

1. Se connecter dans le navigateur (email et mot de passe) et laisser l'écran du code ouvert.
2. Lancer `npm run auth:recover` dans un terminal, puis saisir email et mot de passe.
3. Confirmer la connexion en attente et saisir le code affiché dans le navigateur.

Ce code suit les mêmes règles : 5 minutes, usage unique, 5 essais. Il ne sert qu'à la connexion en
attente de cet administrateur. La commande remet aussi à zéro les limites du compte. Chaque demande,
acceptée ou refusée, est écrite dans la collection `auth_recovery_events`.

## Activation sur une base existante

L'activation crée `auth_challenges` et `auth_otp_limits` (index compris) au démarrage et invalide
toutes les sessions ouvertes. `auth_recovery_events` apparaît à la première récupération. Les
collections existantes ne sont pas migrées. Pour revenir en arrière hors production : remettre
`AI_SOC_AUTH_OTP=disabled` et redémarrer.

Avant d'activer :

- Vérifier que l'adresse e-mail de l'administrateur est correcte. Depuis AUTH-03, elle est modifiable
  dans l'application, mais seulement après activation et connexion.

## Vérifications exécutées

| Contrôle | Résultat |
|---|---|
| Backend, bases MongoDB isolées et Mailpit | 487 réussis, 0 échec, 17 ignorés (ils exigent le service ML, arrêté) |
| dont tests AUTH-01 | 70 réussis |
| Frontend | 97 réussis (88 avant AUTH-01) |
| Types, lint, builds | Aucune erreur |
| `npm run auth:recover` dans une vraie console Windows, base temporaire | 15 contrôles sur 15 |
| CSP, build de production dans Edge | Conforme |
| E2E : Edge, backend, base temporaire, Mailpit | 17 sur 17, trois rôles |
| `ai_soc_dev` | Contenu et index identiques avant et après le test de récupération (empreintes SHA-256) ; aucune collection ajoutée |

Deux tests existants de configuration de production (`m24-mongodb-db-config`, `m24c.auth-proxy`) ont
reçu les nouvelles variables obligatoires. Leurs assertions sont inchangées.

La récupération en console couvre : réussite sans serveur SMTP, aucune connexion en attente, mauvais mot de
passe, compte inconnu, analyste, confirmation refusée, annulation par Ctrl+C, 2FA désactivée, code
réutilisé ou saisi sans connexion en attente, épuisement des 5 essais, puis déblocage du compte. Le mot de passe
n'apparaît jamais à l'écran.

## Réserves

1. **Terminaux testés.** La commande est vérifiée dans la console Windows, avec des touches envoyées
   par un script. Les terminaux Linux ne sont pas testés.
2. **SMTP chiffré non testé de bout en bout.** Le refus d'envoyer sans chiffrement est vérifié, pas
   l'envoi par un vrai fournisseur.
3. **Blocage par un tiers.** Une personne qui connaît le mot de passe d'un compte peut épuiser ses
   essais et le bloquer jusqu'à 24 heures. La récupération ne débloque que les administrateurs.
4. **Pilote MongoDB : corrigé depuis.** La vulnérabilité critique signalée par `npm audit` a disparu
   avec le passage à `mongodb` 7.10.0 (missions MONGODB-02 à 04).
5. **Test intermittent.** Un test de concurrence des alertes (`m24-v04-alerts`) a échoué une fois avant
   AUTH-01, puis réussi à chaque exécution suivante.
