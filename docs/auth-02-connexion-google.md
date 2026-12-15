# AUTH-02 — Connexion avec Google

Rapport d'implémentation du 14 décembre 2026. La fonction est livrée **désactivée**. Les tests
automatiques utilisent un faux serveur Google local ; la liaison et la connexion ont ensuite été
essayées avec le vrai Google par le responsable du projet, en local.

> Depuis [AUTH-04](auth-04-inscription-google.md), un compte Google inconnu crée une demande
> d'inscription, à valider par un administrateur. Le reste de ce document est inchangé.

## Fonctionnement

Google est un second moyen de se connecter à un compte **existant**. Il ne
change aucun rôle et ne remplace pas la double authentification.

1. **Liaison.** Connecté à AI-SOC, l'utilisateur ouvre « Compte Google », confirme son mot de passe
   et choisit son compte chez Google. Il en est prévenu par e-mail si la messagerie est configurée.
2. **Connexion.** « Continuer avec Google » sur l'écran de connexion. Depuis
   [AUTH-07](auth-07-code-par-email-reel.md), aucun code par e-mail n'est demandé après Google.
3. **Retrait.** Depuis la même page ; les autres sessions sont fermées.

La liaison utilise l'identifiant stable du compte Google (`sub`). L'adresse Gmail ne sert qu'à
l'affichage : posséder une adresse identique à celle d'un compte AI-SOC ne donne aucun accès.

| Route (`/api/v1/auth/google`) | Rôle |
|---|---|
| `GET /` | Disponibilité |
| `POST /start` | Départ d'une connexion : renvoie l'adresse de Google |
| `GET /callback` | Retour de Google : toujours une redirection vers le site |
| `GET /link`, `POST /link`, `DELETE /link` | État, liaison (mot de passe exigé) et retrait |

## Activation

À faire dans [Google Cloud Console](https://console.cloud.google.com/) :

1. Créer un projet et configurer l'écran de consentement. En mode « Test », ajouter les adresses
   Google autorisées à se connecter.
2. Créer un identifiant client OAuth de type « Application Web ».
3. Ajouter l'URI de redirection **exacte** : `FRONTEND_ORIGIN` suivi de `/api/v1/auth/google/callback`.
   En développement : `http://localhost:5173/api/v1/auth/google/callback`.
4. Copier les deux valeurs dans `backend/.env`, jamais dans Git :

```
AI_SOC_GOOGLE_CLIENT_ID=...apps.googleusercontent.com
AI_SOC_GOOGLE_CLIENT_SECRET=...
```

5. Redémarrer le backend et ouvrir le site avec la même adresse que `FRONTEND_ORIGIN`
   (`localhost`, pas `127.0.0.1`).

Au démarrage, l'activation ajoute un index unique à la collection `users`. Aucun compte n'est
modifié avant qu'un utilisateur lie son compte (champ facultatif `googleLink`). Pour désactiver :
retirer les deux variables et redémarrer.

## Sécurité

| Risque | Protection |
|---|---|
| Retour falsifié ou rejoué | `state` aléatoire, lié à la session, usage unique, 10 minutes |
| Code intercepté | PKCE (S256) et secret client, conservés côté serveur |
| Jeton destiné à un autre site ou rejoué | Contrôle de l'émetteur, du destinataire, des dates et du `nonce` |
| Liaison à l'insu de l'utilisateur | Mot de passe exigé, départ protégé contre le CSRF, e-mail au titulaire |
| Deux comptes AI-SOC pour un compte Google | Index unique dans MongoDB |
| Accès conservé après un mot de passe changé | Tout changement ou toute réinitialisation du mot de passe retire la liaison |
| Fixation de session | Identifiant renouvelé au départ et à l'ouverture |
| Redirection détournée | Pages de retour fixes, construites avec `FRONTEND_ORIGIN` |
| Existence d'un compte | Compte désactivé ou adresse déjà utilisée : même message |
| Fuite de secrets | Ni code, ni jeton, ni identifiant ou adresse Google dans les journaux |

Aucun script de Google n'est chargé : la CSP stricte est inchangée. Aucune dépendance n'est ajoutée.

## Corrections faites dans la même mission

- **Port déjà occupé.** Le backend annonçait son démarrage puis restait bloqué. Il s'arrête
  maintenant avec un message clair, avant tout accès à MongoDB : un second serveur lancé par erreur
  ne peut plus marquer comme interrompus les imports en cours du premier. Pendant la préparation de
  la base, le serveur répond `503 STARTING`.
- **Test instable de l'interface** (`f02-states`, session expirée). L'application était correcte : la
  recherche répétée du test épuisait son délai d'une seconde. Le test attend maintenant le texte, avec
  les mêmes vérifications.

## Vérifications exécutées

Bases MongoDB jetables sur un serveur séparé, jamais `ai_soc_dev`. Aucune connexion vers Google.

| Contrôle | Résultat |
|---|---|
| Backend, Node 24 et Node 26 | 602 réussis, 0 échec, 19 ignorés (ils exigent le service ML ou Mailpit) |
| dont nouveaux tests | 41 pour Google, 2 pour le port |
| Frontend | 118 réussis, dont 12 nouveaux |
| Types, lint, builds | Aucune erreur |
| E2E AUTH-02 : Edge, backend, MongoDB, faux Google, Mailpit, CSP stricte | 9 sur 9 |
| E2E AUTH-03 rejoué après ces modifications | 12 sur 12 |

Trois tests existants de `App.auth.test.tsx` simulaient les réponses dans l'ordre des appels. Leur
préparation traite maintenant à part la question sur Google ; leurs vérifications sont inchangées.

## Réserves

1. **Essai réel manuel.** La liaison et la connexion fonctionnent avec le vrai Google en local ; cet
   essai n'est pas automatisé.
2. **Signature du jeton.** Elle n'est pas vérifiée : le jeton vient directement de Google, en HTTPS,
   en réponse à une requête authentifiée. OpenID Connect Core l'autorise (3.1.3.7, point 6).
3. **Sécurité du compte Google.** Sans la double authentification d'AI-SOC, qui contrôle le compte
   Google lié contrôle aussi le compte AI-SOC.
4. **Variable de test.** `AI_SOC_GOOGLE_TEST_ORIGIN` remplace Google par un serveur de ce poste. Elle
   est limitée à `127.0.0.1` et refusée en production. Ne pas la définir en usage normal.
