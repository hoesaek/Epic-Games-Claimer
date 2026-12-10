# Epic Games Claimer

Récupère automatiquement les jeux offerts chaque semaine sur l'Epic Games Store.
Un seul conteneur : le démon, le tableau de bord et un navigateur pilotable à distance.

## Démarrage

```sh
cp .env.example .env      # puis renseignez VNC_PASSWORD et DASHBOARD_PASSWORD
docker compose up -d --build
```

1. Ouvrez le tableau de bord : <http://localhost:8080>
2. Au premier démarrage, le navigateur attend votre connexion Epic (15 minutes).
   Connectez-vous dans la vue en direct, ou sur <http://localhost:6080/vnc.html>.
   Délai dépassé ? Cliquez sur **Se connecter**.
3. C'est terminé : la session est conservée dans le volume `epic-claimer-data`.

Aucun identifiant n'est demandé ni stocké par l'application. En revanche, le volume
contient votre session Epic : traitez-le comme un mot de passe.

### Accès depuis un autre appareil (serveur, NAS)

Dans `.env`, mettez `BIND_IP=0.0.0.0` **et** les deux mots de passe, puis utilisez
`http://IP_DU_SERVEUR:8080`. Le trafic n'est pas chiffré : n'exposez jamais ces ports
sur Internet sans reverse proxy HTTPS ou VPN.

### Sans Docker Compose

```sh
docker build -t epic-games-claimer .
docker run -d --name epic-claimer --restart unless-stopped \
  -p 127.0.0.1:8080:8080 -p 127.0.0.1:6080:6080 \
  -e TZ=Europe/Paris -e VNC_PASSWORD=changez -e DASHBOARD_PASSWORD=changez \
  -v epic-claimer-data:/data epic-games-claimer
```

## Fonctionnement

- Deux vérifications par jour (`CHECK_TIMES`) via le flux public d'Epic. Le navigateur
  n'est lancé que s'il y a un jeu nouveau, ce qui économise mémoire et CPU.
- Seul le bouton **Get** est cliqué : un article payant n'est jamais commandé.
- Si Epic demande un captcha ou un code parental, vous êtes prévenu (tableau de bord et
  `NOTIFY_URL`) et vous le validez vous-même dans la vue en direct. Rien n'est contourné.
- La **récupération massive F2P** traite au plus `F2P_LIMIT` (20) jeux par clic et
  s'arrête si un captcha reste sans réponse.

## Dépannage

| Problème | Solution |
|---|---|
| Voir ce qui se passe | `docker compose logs -f` |
| Un jeu échoue | Capture dans `/data/screenshots` : `docker cp epic-claimer:/data/screenshots .` |
| Tester sans commander | `docker compose run --rm -e DRY_RUN=1 --service-ports epic-claimer` |
| Repartir de zéro (déconnexion) | `docker compose down` puis `docker volume rm epic-claimer-data` |

Pour `DRY_RUN`, arrêtez d'abord le service (`docker compose down`).

## Développement

```sh
cd app
npm ci
npm test
```

Les tests de parcours s'exécutent si `CHROMIUM_PATH` pointe vers un Chrome ou Chromium.
Ils utilisent de fausses pages : aucun appel à Epic.

L'automatisation de la boutique n'est pas prévue par les conditions d'Epic : usage à vos risques.
