# AUTH-03 — Changement d'adresse e-mail et mot de passe oublié

Rapport d'implémentation du 14 décembre 2026. Ces fonctions dépendent de l'envoi d'e-mails : elles
sont indisponibles tant que `AI_SOC_AUTH_OTP=required` n'est pas configuré (voir
[AUTH-01](auth-01-double-authentification.md)). Rien n'a été activé sur `ai_soc_dev`.

## Changement d'adresse

Page « Adresse e-mail », pour tout utilisateur connecté :

1. Saisie de la nouvelle adresse et du mot de passe actuel.
2. Un code à 6 chiffres part vers la **nouvelle** adresse. L'adresse du compte ne change pas encore.
3. Code correct : l'adresse est remplacée, l'ancienne est prévenue et les autres sessions sont fermées.

| Route | Réponses |
|---|---|
| `GET /api/v1/auth/email` | `200` disponibilité et demande en cours |
| `POST /api/v1/auth/email` | `202`, `400 INVALID_CURRENT_PASSWORD` ou `EMAIL_UNCHANGED`, `429` |
| `POST /api/v1/auth/email/confirm` | `204`, `400 INVALID_EMAIL_CODE`, `409 EMAIL_ALREADY_EXISTS` ou `EMAIL_CHANGE_RESTART_REQUIRED`, `429` |
| `DELETE /api/v1/auth/email` | `204` abandon |

## Mot de passe oublié

**Analystes et lecteurs :** lien « Mot de passe oublié ? » sur l'écran de connexion.

| Route | Réponses |
|---|---|
| `GET /api/v1/auth/password-reset` | `200` disponibilité |
| `POST /api/v1/auth/password-reset` | `202` toujours identique, `429 RESET_RATE_LIMITED` (adresse IP) |
| `POST /api/v1/auth/password-reset/confirm` | `204`, `400 INVALID_RESET_TOKEN`, `429` |

**Administrateurs :** aucun lien n'est envoyé. Le code de connexion arrive dans la même boîte : une
boîte piratée suffirait à prendre le compte. Sur le serveur, dans le dossier `backend` :

```
npm run auth:reset-admin
```

La commande affiche la base visée, demande l'adresse, le nouveau mot de passe deux fois et une
confirmation. Elle fonctionne aussi quand la double authentification est désactivée. Toute personne
qui a accès au serveur et à sa configuration peut l'utiliser, comme `npm run admin:create`.

| Situation d'un administrateur | Solution |
|---|---|
| Mot de passe oublié | `npm run auth:reset-admin` |
| E-mails non reçus | `npm run auth:recover` (exige le mot de passe) |
| Boîte e-mail perdue | `npm run auth:recover`, puis changement d'adresse dans l'application |

## Sécurité

| Exigence | Réalisation |
|---|---|
| Code de changement d'adresse | Mêmes règles que le code de connexion : HMAC-SHA256, usage unique, 5 essais ; valable 15 minutes |
| Lien de réinitialisation | 256 bits aléatoires, seule l'empreinte est en base, 15 minutes, usage unique, 3 messages par heure et par adresse |
| Jeton absent des journaux web | Placé dans le fragment `#` de l'URL, puis retiré de la barre d'adresse |
| Origine du lien | `FRONTEND_ORIGIN` uniquement, jamais l'en-tête `Host` |
| Existence d'un compte | Réinitialisation : réponse envoyée avant toute recherche. Adresse déjà prise : même réponse, et le message envoyé ne contient pas de code |
| Sessions | Le changement d'adresse renouvelle `sessionEpoch` sur le compte, ce qui ferme les autres sessions et annule les codes et liens en cours |
| Après une réinitialisation | Aucune session ouverte : connexion normale, code compris |
| Journaux | Événements `auth.email.*`, `auth.reset.*`, `auth.recovery.password_reset`, sans code, jeton ni mot de passe |

Argon2id, les rôles et les permissions ne sont pas modifiés.

## Données

- Nouvelles collections `auth_email_changes` et `auth_password_resets`, créées au démarrage
  **seulement** si la double authentification est activée.
- Champ facultatif `sessionEpoch` ajouté à un compte lors de son premier changement d'adresse. Les
  comptes existants ne sont pas migrés et leurs sessions restent valables.
- `npm run auth:reset-admin` écrit une trace dans `auth_recovery_events`, créée au besoin.

## Vérifications exécutées

Bases MongoDB jetables sur un serveur séparé, jamais `ai_soc_dev`.

| Contrôle | Résultat |
|---|---|
| Backend, Node 24 et Node 26 | 559 réussis, 0 échec, 19 ignorés (ils exigent le service ML ou Mailpit) |
| dont nouveaux tests AUTH-03 | 36 |
| Frontend | 106 réussis, dont 9 nouveaux |
| Types, lint, builds | Aucune erreur |
| E2E : Edge, backend, MongoDB, Mailpit, console Windows, CSP stricte | 12 sur 12 |

Un test existant (`auth-01.routes`) a reçu le nouveau stockage en mémoire dans sa préparation. Ses
vérifications sont inchangées.

## Réserves

1. **Boîte e-mail piratée.** Pour un analyste ou un lecteur, le lien et le code de connexion arrivent
   dans la même boîte : qui la contrôle peut prendre le compte. C'est la raison de l'exclusion des
   administrateurs.
2. **Plafonds partagés.** Les codes de changement d'adresse comptent dans les limites d'envois et
   d'échecs de la connexion (AUTH-01).
3. **Limites en mémoire.** Les plafonds de réinitialisation par adresse e-mail et par adresse IP
   repartent de zéro au redémarrage du serveur, comme ceux de la connexion.
4. **Vrai fournisseur SMTP non testé.** Seul Mailpit a été utilisé.
