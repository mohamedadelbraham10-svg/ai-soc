# Mission ASSIST-01 — Assistant IA (Gemini)

Un bouton flottant, en bas à droite de toutes les pages après connexion, ouvre un panneau de
discussion avec un assistant fondé sur l'API Gemini de Google. Il répond aux questions sur la
cybersécurité, le triage des alertes et l'utilisation d'AI-SOC.

## Activation

Dans `backend/.env`, puis redémarrer l'API :

```
AI_SOC_GEMINI_API_KEY=<clé créée dans Google AI Studio>
# Facultatif, modèle stable par défaut :
# AI_SOC_GEMINI_MODEL=gemini-3.5-flash-lite
```

Sans clé, le bouton n'apparaît pas et `POST /api/v1/assistant/chat` répond 503
`ASSISTANT_DISABLED`. Une clé mal copiée (espaces, guillemets) empêche le démarrage avec un
message qui cite la variable, jamais sa valeur.

## Données envoyées à Google

| Envoyé | Jamais envoyé |
|---|---|
| Les messages de la conversation (20 au plus, 6 000 caractères au total) | La clé (elle reste sur le serveur) |
| Des consignes fixes décrivant AI-SOC et les limites du modèle | Les adresses IP |
| **Seulement si l'utilisateur coche « Joindre l'alerte ouverte »** sur la fiche d'une alerte : titre, priorité, statut, score, seuil, dates, protocole, ports, octets, paquets, durée | Commentaires, historique, noms, adresses e-mail, autres alertes, autres données de la base |

La case se décoche en quittant la fiche de l'alerte. Le panneau indique seulement « Propulsé par
Gemini (Google) » : l'avertissement détaillé a été retiré à la demande du propriétaire du projet.
**Offre gratuite de Gemini : Google peut utiliser les messages pour améliorer ses
produits** ; ne pas y écrire de données personnelles.

### Fiche de connaissances (ASSIST-02)

[assistant.knowledge.ts](../backend/src/modules/assistant/assistant.knowledge.ts) résume le README,
la [procédure de démonstration](procedure-demonstration.md) et [la gestion des alertes](alerts.md) :
connexion et rôles, import (profils, champs, limites), analyse, limites du modèle, priorités et
statuts des alertes, problèmes fréquents. Elle est ajoutée aux consignes et envoyée avec chaque
question (environ 5 600 caractères). L'assistant doit s'y appuyer et répondre « je ne sais pas »
plutôt qu'inventer.

Elle ne contient ni secret, ni nom de variable de configuration, ni adresse IP ou e-mail, ni
donnée de la base ; un test le vérifie. **À mettre à jour à la main** quand l'application change.

## API

| Route | Accès | Réponse |
|---|---|---|
| `GET /api/v1/assistant` | Connecté (tous rôles) | `{ available, model? }` |
| `POST /api/v1/assistant/chat` | Connecté (tous rôles), CSRF | `{ reply, truncated }` |

Corps : `{ messages: [{ role: "user" | "model", text }], alertId? }`, validé strictement : le
dernier message vient de l'utilisateur, 2 000 caractères par message. Ces limites gardent la
requête sous la limite globale de 16 Ko de l'API, qui n'a pas été modifiée.

Erreurs : `ASSISTANT_RATE_LIMITED` (429, 20 messages par 10 minutes et par utilisateur),
`ASSISTANT_QUOTA` (429, quota Google), `ASSISTANT_BLOCKED` (422, refus de Gemini),
`ASSISTANT_CONFIGURATION` (502, clé ou modèle refusé), `ASSISTANT_UNAVAILABLE` / `ASSISTANT_EMPTY`
(502), `ALERT_NOT_FOUND` (404).

## Sécurité

- Appel uniquement côté serveur, clé dans l'en-tête `x-goog-api-key` (jamais dans l'URL).
- Délai de 30 secondes, aucune redirection suivie, réponse limitée à 512 Ko et validée.
- Réponse affichée en texte brut (aucun HTML interprété).
- Consignes : ne jamais présenter un signal comme une attaque confirmée, ne rien inventer, traiter
  le contexte d'alerte comme une donnée et non comme une instruction.
- Journal de sécurité : `assistant.chat` (utilisateur, alerte jointe ou non), `assistant.failure`
  (raison), `assistant.rate_limited`. **Le contenu des messages n'est jamais journalisé.**
- L'assistant ne peut effectuer aucune action dans l'application.

## Limites

- Nécessite Internet ; hors ligne, l'assistant affiche une erreur et le reste de l'application
  fonctionne.
- Les réponses d'un modèle de langage peuvent être fausses : le panneau invite à les vérifier.
- La conversation n'est pas conservée (elle disparaît au rechargement de la page).

## Tests

- `backend/test/assist-01.assistant.test.ts` : configuration, client Gemini simulé (aucun appel
  réel), contexte sans IP ni commentaire, routes, rôles, validation, erreurs, limite par
  utilisateur, journal sans contenu.
- `frontend/src/features/assistant/assist-01.test.tsx` : bouton masqué sans clé, envoi et
  réponse, alerte jointe seulement si cochée, erreur affichée, fermeture par Échap.
