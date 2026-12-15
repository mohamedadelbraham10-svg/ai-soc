# Procédure de démonstration AI-SOC

Durée du scénario : **10 à 12 minutes**. Tout fonctionne sur le PC, sans Internet, sauf deux
fonctions : la connexion Google et l'envoi du code de connexion par Gmail (plan B en section 5).

Le scénario a été répété le 15/12/2026 dans un environnement isolé (base jetable, mêmes
versions du code et du modèle) avec le fichier [demo/flux-demonstration.csv](demo/flux-demonstration.csv) :
import de 8 flux sans rejet, 2 signaux d'anomalie, 2 alertes de priorité moyenne.

## 1. La veille

- [ ] **Comptes de démonstration** (page Utilisateurs, en administrateur) : créer un compte
      `analyst` et un compte `viewer` avec des adresses que vous contrôlez. Se connecter une fois
      avec chacun pour vérifier.
- [ ] **Votre compte administrateur** : vérifier que vous connaissez son mot de passe (le compte
      créé avec Google doit en avoir un ; sinon : page Utilisateurs → « Mot de passe »).
- [ ] **Répétition complète** du scénario de la section 4, chronomètre en main.
- [ ] **Sauvegarde à jour** sur le disque externe :
      `git bundle create D:\ai-soc-sauvegarde\ai-soc-<date>.bundle HEAD main`.
- [ ] Fermer `backend/.env` dans VS Code, et tout fichier contenant un secret.
- [ ] Désactiver les notifications Windows (mode « Ne pas déranger »).

## 2. Démarrage (15 minutes avant)

Quatre terminaux PowerShell, depuis la racine du projet, **dans cet ordre** :

| # | Service | Commande | Vérification |
|---|---|---|---|
| 1 | MongoDB | service Windows « MongoDB », démarré automatiquement | `sc.exe query MongoDB` affiche RUNNING |
| 2 | Service IA | `.\.venv\Scripts\uvicorn.exe ai_soc_ml.api:app --host 127.0.0.1 --port 8000` | `http://127.0.0.1:8000/health` affiche `"status":"ok"` et `model_sha256` commençant par `ab92edd7` |
| 3 | API | `cd backend` puis `npm run dev` | `http://localhost:5173/api/v1/health` (après l'étape 4) affiche `{"status":"ok"}` |
| 4 | Interface | `cd frontend` puis `npm run dev` | `http://localhost:5173` affiche la page de connexion et « Serveur opérationnel » |

Ouvrir ensuite le navigateur en plein écran, zoom 110 à 125 % pour la salle, sur
`http://localhost:5173`. Garder l'explorateur de fichiers ouvert sur `docs\demo\`.

## 3. Points clés à dire

- **Architecture** : React → Express → MongoDB ; Express seul appelle le service IA (FastAPI),
  qui n'écoute que sur 127.0.0.1.
- **Sécurité** : mots de passe Argon2id, code de connexion par e-mail, rôles, protection CSRF,
  sessions limitées dans le temps, journal de sécurité.
- **IA** : Isolation Forest, entraîné sur 256 flux **synthétiques**. Un signal d'anomalie veut
  dire « inhabituel par rapport à l'entraînement », **pas « attaque confirmée »**.

## 4. Scénario

| Étape | Action | Ce qu'on voit | À dire |
|---|---|---|---|
| 1. Connexion (1 min) | Se connecter en **administrateur** avec e-mail et mot de passe, puis saisir le code reçu par e-mail | Écran du code, puis tableau de bord | Double authentification ; le code est valable 5 minutes |
| 2. Tableau de bord (1 min) | Montrer les compteurs et le graphique d'activité | Barres par jour, analyses et signaux d'anomalie | Vue d'ensemble pour l'analyste |
| 3. Import (1 min) | Page **Imports** → profil « Flux réseau v1 », format CSV → choisir `docs\demo\flux-demonstration.csv` → « Importer le fichier » | Import terminé : 8 enregistrements acceptés, 0 rejeté | Le contenu est validé ligne par ligne ; ZIP refusés, taille limitée |
| 4. Événements (1 min) | Page **Événements** : montrer les 8 flux | Adresses de documentation (192.0.2.x, 203.0.113.x) | Données de démonstration, adresses réservées aux exemples |
| 5. Analyse normale (1 min) | Ouvrir le flux **192.0.2.10** (HTTPS) → **Analyser** | Résultat « normal », score ≈ 0,43, seuil 0,557 | Score entre 0 et 1, comparé à un seuil fixe |
| 6. Analyse anormale (1 min) | Ouvrir le flux **192.0.2.15** (10 Go en 1 heure) → **Analyser** | Signal d'anomalie, score ≈ 0,70 ; une alerte est créée | Le modèle réagit aux volumes extrêmes |
| 7. Limite du modèle (1 min) | Ouvrir le flux **203.0.113.66** (1 paquet vers le port 3389) → **Analyser** | « normal », score ≈ 0,49 | **Honnêteté** : un scan ressemble à une attaque mais le modèle ne le voit pas ; c'est l'effet de l'entraînement synthétique |
| 8. Alertes (2 min) | Page **Alertes** → ouvrir l'alerte → l'assigner à l'analyste, ajouter un commentaire, passer le statut à « En investigation » | Historique des actions | Priorité = règle de triage, pas gravité d'attaque |
| 9. Rôles (1 min) | Se déconnecter, se connecter en **viewer** | Pas de bouton Analyser ni d'import | Moindre privilège ; contrôlé aussi côté serveur |
| 10. Administration (1 min, facultatif) | En administrateur : page **Utilisateurs** | Rôles, activation, validation des inscriptions | Inscription libre, mais compte inactif tant qu'un administrateur ne l'accepte pas |

Flux restants du fichier, si on vous demande d'autres essais :

| Flux | Description | Résultat attendu |
|---|---|---|
| 192.0.2.11 | DNS (UDP 53) | normal ≈ 0,43 |
| 192.0.2.12 | HTTP (80) | normal ≈ 0,38 |
| 192.0.2.13 | SSH (22) | normal ≈ 0,41 |
| 192.0.2.14 | SMTP (25) | normal ≈ 0,40 |
| 192.0.2.16 | 50 Go, 24 heures, port 8080 | anomalie ≈ 0,74 |

**Important** : un flux ne s'analyse qu'une fois. Même si sa prédiction est supprimée, il ne
peut pas être réanalysé. Pour rejouer la démo, **réimporter le fichier** : il crée 8 nouveaux
flux.

## 5. Plan B

| Problème | Ce qu'on voit | Solution |
|---|---|---|
| **Pas d'Internet** : le code e-mail n'arrive pas | Écran « code envoyé », rien dans la boîte | Arrêter l'API (Ctrl+C), mettre `AI_SOC_AUTH_OTP=disabled` dans `backend/.env` **sans afficher le fichier à l'écran**, relancer `npm run dev`. La connexion se fait alors par mot de passe seul. Le dire au jury : « la double authentification dépend de Gmail ; je la désactive pour la démo hors ligne ». |
| Connexion Google impossible | Erreur Google | Se connecter par e-mail et mot de passe |
| Service IA arrêté | Message « Le service ML est indisponible ou sa réponse est invalide. » | Relancer la commande du service IA ; le même flux peut ensuite être analysé normalement (vérifié) |
| « Serveur injoignable » sur la page de connexion | Pastille rouge | L'API (terminal 3) est arrêtée ou MongoDB n'est pas démarré : relancer |
| Flux déjà analysé | Message « La prédiction de cet événement a été supprimée… » ou résultat existant | Réimporter le fichier |
| Session expirée (30 min d'inactivité) | Retour à la connexion | Se reconnecter |

## 6. Après la soutenance

- [ ] Remettre `AI_SOC_AUTH_OTP=required` si le plan B a été utilisé, puis redémarrer l'API ;
      les sessions ouvertes sans code seront fermées (normal).
- [ ] Changer le **mot de passe d'application Gmail** (compte Google → Sécurité) et mettre le
      nouveau dans `backend/.env`.
- [ ] Désactiver ou supprimer les comptes de démonstration.
