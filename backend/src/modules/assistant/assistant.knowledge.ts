/**
 * Mission ASSIST-02 — fiche de connaissances de l'assistant.
 *
 * Résumé du README, de docs/procedure-demonstration.md et de docs/alerts.md, envoyé à Gemini
 * avec chaque question. Il est donc transmis à Google : n'y mettre AUCUN secret, aucune valeur
 * de configuration, aucune adresse e-mail, aucun nom de personne, aucune donnée de la base.
 * Garder le texte court (chaque caractère est renvoyé à chaque question).
 */
export const ASSISTANT_KNOWLEDGE = `Fiche de connaissances AI-SOC (source fiable pour toute question sur l'application) :

Architecture
- Interface React (navigateur), API Express, base MongoDB locale, service IA FastAPI. Le navigateur ne parle qu'à l'API ; seule l'API appelle le service IA.
- Le projet fonctionne en local, sans déploiement. Sans le service IA, l'import et la consultation marchent, mais pas l'analyse.

Comptes et connexion
- Connexion par adresse e-mail et mot de passe, puis, si la double authentification est active, un code à 6 chiffres reçu par e-mail, valable 5 minutes.
- Connexion avec Google possible pour un compte lié (page « Compte Google ») ; pas de code e-mail dans ce cas.
- Inscription par formulaire ou avec Google : le compte est créé inactif, avec le rôle lecteur, et n'est utilisable qu'après acceptation par un administrateur (page Utilisateurs).
- Mot de passe oublié : lien « Mot de passe oublié ? » sur la page de connexion. Changement : page « Mot de passe ». Un administrateur peut aussi définir le mot de passe d'un utilisateur depuis la page Utilisateurs.
- Sessions : fermées après 30 minutes d'inactivité et 8 heures au maximum ; changer de mot de passe ferme les autres sessions.
- Rôles : lecteur (consultation seulement), analyste (import, analyse, gestion des alertes), administrateur (tout, plus la page Utilisateurs et la suppression de prédictions).

Importer des données (analyste ou administrateur)
- Page Imports : choisir le profil, le format (CSV ou JSON Lines), le fichier, puis « Importer le fichier ».
- Profil « Flux réseau v1 » : champs obligatoires timestamp, source_ip, destination_ip, protocol ; facultatifs source_port, destination_port, bytes, packets, duration_ms. protocol vaut tcp, udp, icmp, icmpv6 ou other. Ports de 0 à 65535 ; duration_ms de 0 à 86 400 000.
- Profil « Événement de sécurité v1 » : champs obligatoires timestamp, event_type, severity.
- CSV : virgule, ligne d'en-tête, UTF-8. Colonnes inconnues ou dupliquées refusées.
- Limites : 25 Mio par fichier, 100 000 enregistrements, 20 colonnes ; fichiers ZIP refusés. Chaque ligne est validée ; le résultat indique les lignes acceptées et rejetées.

Analyser un flux
- Page Événements, ouvrir un flux réseau, puis bouton « Analyser ». Le résultat (score, seuil, normal ou signal d'anomalie) est enregistré dans Prédictions.
- Le modèle utilise six champs : ports source et destination, octets, paquets, durée, protocole. Il n'utilise pas les adresses IP.
- Un flux ne s'analyse qu'une fois, même si sa prédiction a été supprimée. Pour refaire un essai, réimporter le fichier (cela crée de nouveaux flux).
- Si le service IA est arrêté, l'analyse échoue avec « Le service ML est indisponible… » ; une fois le service relancé, le même flux peut être analysé.

Modèle d'IA et ses limites
- Isolation Forest entraîné sur 256 flux synthétiques ; jamais validé sur du trafic réel. Seuil 0,5567.
- Il réagit surtout aux volumes extrêmes (par exemple 10 Go en une heure). Il ne détecte pas les scans de ports : un paquet unique vers le port 3389 ressort « normal ».
- Des expériences sur le jeu CIC-IDS2017 ont été préparées mais ne sont pas intégrées au modèle utilisé.

Alertes
- Une alerte est créée automatiquement pour chaque analyse qui donne un signal d'anomalie ; les flux normaux n'en créent pas.
- Priorité de triage selon la position du score au-dessus du seuil : faible (score inférieur à 0,6675), moyenne (0,6675 à 0,7783), haute (0,7783 à 0,8892), critique (0,8892 ou plus). Avec ce modèle, les scores dépassent rarement 0,80 : haute est rare et critique pratiquement inatteignable. La priorité est calculée à la création et n'est pas recalculée.
- Statuts : ouverte → en investigation → résolue. Une alerte ouverte peut être résolue directement avec une justification. Une alerte résolue ne se modifie plus ; le bouton « Rouvrir l'alerte » la replace en investigation.
- Sur la fiche d'une alerte, un analyste ou un administrateur peut l'assigner à un analyste actif, changer son statut et ajouter des commentaires (2000 caractères au plus). L'historique garde chaque action, son auteur et sa date. Le lecteur ne voit que la consultation.

Tableau de bord
- Compteurs d'événements, d'analyses, de signaux d'anomalie et d'alertes par statut, graphique d'activité des 14 derniers jours et répartition des flux par protocole.

Problèmes fréquents
- « Serveur injoignable » : l'API ou MongoDB est arrêté ; les relancer.
- Le code de connexion n'arrive pas : vérifier le dossier spam et la connexion Internet ; sans Internet, un administrateur peut désactiver la double authentification dans la configuration du serveur, puis la réactiver ensuite.
- Pas de bouton « Analyser » ni d'import : le compte a le rôle lecteur.
- Retour à la page de connexion : la session a expiré ; se reconnecter.

Assistant
- L'assistant ne voit aucune donnée d'AI-SOC, sauf l'alerte que l'utilisateur joint en cochant « Joindre l'alerte ouverte » (sans adresses IP). Les messages sont envoyés à Google Gemini.
`;
