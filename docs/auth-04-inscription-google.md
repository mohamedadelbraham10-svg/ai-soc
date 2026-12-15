# AUTH-04 — Inscription avec Google, validée par un administrateur

Rapport d'implémentation du 14 décembre 2026. Voir aussi l'inscription par formulaire,
[AUTH-05](auth-05-inscription-formulaire.md). Complète
[AUTH-02](auth-02-connexion-google.md). La fonction est active dès que la connexion Google l'est ;
elle n'ajoute ni réglage, ni dépendance, ni collection, ni index.

## Fonctionnement

1. Le visiteur choisit « Continuer avec Google » sur l'écran de connexion.
2. Si son compte Google est inconnu, AI-SOC crée un compte **inactif**, en **consultation seule**
   (`viewer`), déjà lié à Google. Aucune session n'est ouverte.
3. L'administrateur voit la demande en tête de la page « Administration » et choisit « Accepter » ou
   « Refuser ». Il peut changer le rôle avant d'accepter.
4. Une fois accepté, l'utilisateur se connecte en un clic. Si la double authentification est active,
   le code par e-mail reste demandé.

| Situation au retour de Google | Résultat |
|---|---|
| Compte Google inconnu, adresse vérifiée par Google | Demande créée |
| Demande déjà en attente | Même message, aucun doublon |
| Demande refusée ou compte désactivé | Accès refusé, aucune nouvelle demande |
| Adresse d'un compte AI-SOC existant | Accès refusé : la liaison avec mot de passe reste obligatoire |
| Adresse absente ou non vérifiée par Google | Accès refusé, rien n'est créé |

## Sécurité

| Risque | Protection |
|---|---|
| Accès d'un inconnu aux données | Compte inactif jusqu'à la décision d'un administrateur, puis rôle le plus limité |
| Prise de contrôle d'un compte existant | Aucune liaison par correspondance d'adresse |
| Connexion par mot de passe à un compte sans mot de passe | Mot de passe aléatoire de 256 bits, haché avec Argon2id et connu de personne |
| Demandes en masse | 50 demandes en attente au maximum, 20 départs vers Google par adresse IP et par quart d'heure |
| Demandes simultanées | Index uniques sur l'adresse et le compte Google |
| Traçabilité | `auth.google.signup_requested` et `admin.user.signup_reviewed`, sans adresse ni identifiant Google |

**Liaison après un clic trop tôt.** Un titulaire de compte AI-SOC qui utilise le bouton Google avant
d'avoir lié son compte crée une demande. Quand il fait ensuite la liaison avec son mot de passe, sa
demande en attente est supprimée. Un compte déjà accepté ou refusé n'est jamais supprimé ainsi.

## Vérifications exécutées

Bases MongoDB jetables sur un serveur séparé et faux serveur Google local.

| Contrôle | Résultat |
|---|---|
| Backend, Node 24 et Node 26 | 618 réussis, 0 échec, 19 ignorés (ils exigent le service ML ou Mailpit) |
| dont nouveaux tests | 16 |
| Frontend | 122 réussis, dont 4 nouveaux |
| Types, lint | Aucune erreur |
| E2E AUTH-04 dans Edge, CSP stricte | 6 sur 6 |
| E2E AUTH-02 et AUTH-03 rejoués | 9 sur 9 et 12 sur 12 |

Dans l'E2E AUTH-02, deux étapes attendaient un refus pour un compte Google inconnu. Elles attendent
maintenant le message « attend la validation » : c'est le changement demandé.

## Réserves

1. **Inscription non essayée avec le vrai Google.** La connexion et la liaison (AUTH-02) l'ont été.
2. **Mode « Test » de Google.** Seules les adresses déclarées comme utilisateurs test dans Google Cloud
   peuvent s'inscrire.
3. **Pas d'alerte automatique.** Ni l'administrateur ni le demandeur ne reçoivent d'e-mail :
   l'administrateur consulte la page « Administration ».
4. **Compte sans mot de passe** (corrigé par AUTH-06, 15 décembre 2026). Un compte créé avec Google
   reçoit un mot de passe aléatoire que personne ne connaît. Tant que son titulaire n'en a pas choisi
   un :
   - un bandeau le lui rappelle sur toutes les pages ;
   - la page « Mot de passe » lui permet d'en choisir un sans « mot de passe actuel », dans les
     10 minutes qui suivent sa connexion (`POST /api/v1/auth/password/first`). Sa liaison Google est
     conservée et ses autres sessions sont fermées ;
   - le retrait de son compte Google est refusé (`PASSWORD_REQUIRED`).

   Si le compte Google est supprimé chez Google avant ce choix, un administrateur donne un mot de
   passe avec le bouton « Mot de passe » de la page « Utilisateurs ». C'est aussi la seule solution pour
   les comptes créés avec Google avant cette correction : ils ne portent pas encore l'indicateur
   `passwordless`, et aucune donnée existante n'a été modifiée.
5. **Pas de suppression.** Une demande refusée reste visible comme compte désactivé. L'administrateur
   peut l'activer plus tard.
