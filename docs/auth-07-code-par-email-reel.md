# AUTH-07 — Code de connexion reçu dans une vraie boîte e-mail

Rapport d'implémentation du 15 décembre 2026. Complète
[AUTH-01](auth-01-double-authentification.md).

## Ce qui change

1. **Vrai serveur d'envoi hors production.** Jusqu'ici, le backend de développement n'acceptait que
   Mailpit, sur ce poste. `AI_SOC_SMTP_ALLOW_REMOTE=true` autorise un vrai serveur, par exemple Gmail,
   à condition qu'il soit chiffré (`tls` ou `starttls`) et qu'un identifiant et un mot de passe soient
   fournis. Sans ce réglage, le comportement est inchangé.
2. **Code demandé pour la connexion par mot de passe seulement.** Google vérifie déjà l'identité :
   après « Continuer avec Google », la session s'ouvre sans code. Elle est marquée comme validée par
   un second facteur et reste donc valable quand la double authentification est active.

Le code reste à **6 chiffres**, valable 5 minutes, avec les limites d'essais d'AUTH-01. Quatre
chiffres ne laisseraient que 10 000 combinaisons.

## Activation avec Gmail

À faire par le responsable du projet, sans transmettre les secrets :

1. Sur le compte Gmail qui enverra les codes, activer la validation en deux étapes, puis créer un
   **mot de passe d'application** (Compte Google › Sécurité › Mots de passe des applications).
2. Ajouter dans `backend/.env` :

```
AI_SOC_AUTH_OTP=required
AI_SOC_OTP_HMAC_KEY=<au moins 32 caractères aléatoires, différents des autres secrets>
AI_SOC_SMTP_ALLOW_REMOTE=true
AI_SOC_SMTP_HOST=smtp.gmail.com
AI_SOC_SMTP_PORT=465
AI_SOC_SMTP_SECURITY=tls
AI_SOC_SMTP_USER=<adresse Gmail expéditrice>
AI_SOC_SMTP_PASSWORD=<mot de passe d'application, sans espaces>
AI_SOC_SMTP_FROM=<la même adresse Gmail>
```

3. Redémarrer le backend.

**Effets sur `ai_soc_dev`.** L'activation crée les collections `auth_challenges`, `auth_otp_limits`,
`auth_email_changes` et `auth_password_resets`, et ferme toutes les sessions ouvertes. Elle rend
aussi disponibles le changement d'adresse et le mot de passe oublié (AUTH-03), avec de vrais
e-mails. Avant d'activer, vérifier que chaque compte, et d'abord celui de l'administrateur, a une
adresse qui reçoit réellement les e-mails.

**Revenir en arrière.** Retirer `AI_SOC_AUTH_OTP=required` et redémarrer. Les collections restent,
sans effet.

## Vérifications exécutées

Aucun e-mail réel n'a été envoyé : la configuration est contrôlée sans connexion réseau, et les
parcours utilisent Mailpit. Bases MongoDB jetables, jamais `ai_soc_dev`.

| Contrôle | Résultat |
|---|---|
| Configuration : serveur distant accepté ou refusé selon les règles | 7 tests |
| Google avec la double authentification active : aucun code, session valable | 1 test, remplace celui d'AUTH-02 qui exigeait le code |

## Réserves

1. **Envoi réel non essayé** avant l'activation par le responsable du projet.
2. **Limites de Gmail.** Un compte Gmail personnel limite le nombre d'envois par jour ; il convient
   à une démonstration, pas à un service réel.
3. **Sécurité des connexions Google.** Sans code AI-SOC, elle repose entièrement sur le compte Google
   (dont sa propre validation en deux étapes).
4. **Le mot de passe d'application donne accès à l'envoi depuis ce compte Gmail.** Le révoquer depuis
   le compte Google après le projet.
