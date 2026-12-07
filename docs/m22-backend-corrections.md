# Mission 22 — corrections du backend et évolutions du contrat d’API

Chaque correction a été reproduite par un test qui échouait avant la modification.

## Nouveaux codes d’erreur

| Situation | Avant | Après |
|---|---|---|
| Corps JSON de plus de 16 Kio | `500 INTERNAL_ERROR` | `413 PAYLOAD_TOO_LARGE` |
| Corps JSON dans un jeu de caractères autre que UTF-8 | `500 INTERNAL_ERROR` | `415 UNSUPPORTED_CHARSET` |
| Corps compressé avec un encodage non pris en charge | `500 INTERNAL_ERROR` | `415 UNSUPPORTED_ENCODING` |
| Requête interrompue / taille de corps incohérente | `500 INTERNAL_ERROR` | `400 REQUEST_ABORTED` / `400 INVALID_REQUEST_BODY` |
| `POST /api/v1/admin/users` : création simultanée du même email | `500 INTERNAL_ERROR` | `409 EMAIL_ALREADY_EXISTS` (code déjà utilisé hors concurrence) |
| `PATCH /api/v1/admin/users/:id` : retraits simultanés des derniers administrateurs | `200` et **aucun administrateur actif restant** | au moins un administrateur actif est garanti ; la demande annulée reçoit `409 LAST_ACTIVE_ADMIN` (code existant) |
| `POST /api/v1/analysis` sur un événement dont l’import est `processing` ou `failed` | `201` (prédiction et alerte pouvant devenir orphelines) | `409 IMPORT_NOT_COMPLETED`, sans appel ML ni réservation |

Toutes les réponses d’erreur gardent le format `{ "error": { "code", "message" } }` (plus `requestId` pour celles produites par le gestionnaire d’erreurs global). Une collision d’unicité sur un autre index que `users.emailNormalized` reste une erreur `500`, volontairement non masquée.

## Mission 22B — alerte résolue

| Situation | Avant | Après |
|---|---|---|
| Changement de statut, commentaire ou affectation sur une alerte résolue | `409 INVALID_TRANSITION` (« transition de statut non autorisée », trompeur pour un commentaire) | `409 ALERT_RESOLVED` : « Cette alerte est résolue : rouvrez-la avant de la modifier ou de la commenter. » |
| Changement vers le statut actuel d’une alerte non résolue | `409 INVALID_TRANSITION` | inchangé |

Le frontend affiche le message renvoyé par le serveur ; le formulaire de commentaire est déjà masqué sur une alerte résolue (Mission 19). Le cas visible est une alerte résolue par un autre analyste pendant que la page est ouverte.

## Détails

- **Corps de requête** (`backend/src/shared/http.ts`) : les erreurs de `express.json` portent un `type` (`entity.too.large`, `charset.unsupported`…). Elles sont maintenant traduites en erreurs client au lieu de tomber dans le cas générique.
- **Email en double** (`backend/src/modules/admin/admin.routes.ts`) : la vérification préalable `findByEmail` reste en place (cas courant) ; l’erreur E11000 de l’index unique `emailNormalized` est traduite en 409.
- **Dernier administrateur actif** (`backend/src/db/users.ts`) : MongoDB est en mode autonome, sans transaction. Après la modification, le nombre d’administrateurs actifs est recompté ; s’il vaut zéro, l’utilisateur concerné est rétabli administrateur actif (son état d’avant) et la demande est refusée. Deux demandes simultanées peuvent donc être refusées toutes les deux ; un état sans administrateur peut exister quelques millisecondes, jamais à la fin d’une demande.
- **Import non terminé** (`backend/src/modules/analysis/analysis.routes.ts`) : un import en cours ou en échec peut encore voir ses événements supprimés. Un événement sans document d’import (données historiques) reste analysable.

## Test de la Mission 21B ajusté

Le test « course suppression / matérialisation » exigeait exactement un résultat `created`. Sous charge, la suppression peut survenir entre l’insertion et la relecture ; l’auteur de l’insertion reçoit alors `deleted`, ce qui est correct (1 document supprimé, aucune prédiction active, réponse `409 PREDICTION_DELETED` sans alerte). L’assertion vérifie désormais « au plus un `created` ».
