# AUTH-05 — Inscription par formulaire, validée par un administrateur

Rapport d'implémentation du 15 décembre 2026. Même principe que
[l'inscription avec Google](auth-04-inscription-google.md), pour les visiteurs sans compte Google.
Toujours disponible : elle ne dépend ni de Google ni de la messagerie.

## Fonctionnement

1. Sur l'écran de connexion, le visiteur choisit « S'inscrire », puis saisit son nom, son adresse et
   un mot de passe d'au moins 12 caractères, deux fois.
2. AI-SOC crée un compte **inactif**, en **consultation seule** (`viewer`). Aucune session n'est ouverte.
3. Tant que la demande attend, une connexion avec le bon mot de passe affiche « Votre demande
   d'inscription attend la validation d'un administrateur ». Avec un mauvais mot de passe, le message
   habituel s'affiche.
4. L'administrateur accepte ou refuse la demande depuis la page « Utilisateurs », comme une demande
   Google. Une demande refusée se comporte ensuite comme un compte désactivé.

Route : `POST /api/v1/auth/signup`, corps strict `{ displayName, email, password }`, réponse `202`.

## Sécurité

| Risque | Protection |
|---|---|
| Accès d'un inconnu aux données | Compte inactif jusqu'à la décision d'un administrateur, puis rôle le plus limité |
| Rôle ou état imposé par le visiteur | Corps strict : tout champ en plus est refusé |
| Découverte des adresses existantes | Même réponse et même durée si l'adresse est déjà utilisée ; rien n'est créé ni modifié |
| Demandes en masse | 5 demandes par adresse IP et par heure, 50 demandes en attente au maximum |
| Envoi depuis un autre site | Garde CSRF de l'application |
| Mot de passe | Argon2id, jamais écrit dans la base en clair ni dans les journaux |
| Traçabilité | `auth.signup.requested` et `auth.signup.ignored`, sans adresse ni mot de passe |

## Vérifications exécutées

Bases MongoDB jetables sur un serveur séparé, jamais `ai_soc_dev`.

| Contrôle | Résultat |
|---|---|
| Backend, Node 24 et Node 26 | 632 réussis, 0 échec, 19 ignorés (ils exigent le service ML ou Mailpit) |
| dont nouveaux tests | 14 |
| Frontend | 127 réussis, dont 5 nouveaux |
| Types, lint | Aucune erreur |
| E2E AUTH-05 dans Edge, CSP stricte, sans Google | 7 sur 7 |

## Réserves

1. **Adresse non vérifiée.** Aucun code n'est envoyé : une personne peut demander un compte avec
   l'adresse d'une autre. L'administrateur doit vérifier l'identité du demandeur avant d'accepter.
2. **Adresse occupée par une demande.** Tant qu'une demande attend, personne d'autre ne peut s'inscrire
   avec cette adresse. Le visiteur reçoit le même message que d'habitude : c'est le prix de la
   protection contre la découverte des comptes. L'administrateur règle ce cas en refusant la demande.
3. **Pas d'alerte automatique**, comme pour Google : l'administrateur consulte la page « Utilisateurs ».
4. **Pas de suppression** : une demande refusée reste visible comme compte désactivé.
