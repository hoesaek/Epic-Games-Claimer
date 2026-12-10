# Epic Games Claimer

Vous vous connectez une fois ; il ajoute ensuite à votre bibliothèque les jeux offerts
par l'Epic Games Store, tout le catalogue gratuit, puis les nouveautés.
Un seul conteneur : le démon, le tableau de bord et un navigateur pilotable à distance.
Images `linux/amd64` et `linux/arm64` : Linux, Windows et macOS (Docker Desktop, Intel ou
Apple Silicon), NAS et Raspberry Pi 64 bits.

## Version portable, sans Docker

Une archive par système (Windows, macOS, Linux, en x64 et arm64) contenant un seul
exécutable. Lancez-le : il tourne en arrière-plan, sans fenêtre.

- **Première fois :** une fenêtre de votre navigateur s'ouvre pour vous connecter à Epic,
  puis se ferme. C'est la seule.
- **Ensuite :** navigateur invisible, deux passages par jour, démarrage avec la session
  (`AUTOSTART`), notification à chaque jeu ajouté.
- **Captcha :** Epic peut en demander un, surtout derrière un VPN. Il n'est jamais contourné :
  une notification vous invite à cliquer sur « Résoudre », qui ouvre une fenêtre.
- **Tableau de bord :** relancer l'exécutable ou ouvrir <http://127.0.0.1:8080> (historique,
  journal, démarrage automatique, « Quitter »). Journal aussi dans `data/claimer.log`.

Il utilise le navigateur par défaut s'il est basé sur Chromium (Brave, Chrome, Edge,
Vivaldi), sinon un autre installé, avec un profil séparé. Détails dans `LISEZMOI.txt`.

Les archives sont jointes à chaque exécution de la CI, et à la page *Releases* pour les
étiquettes `v*`. Pour construire celle de votre machine (Node 24) :

```sh
cd app
npm ci
npm run portable      # résultat dans dist/
```

## Démarrage avec Docker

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

- Deux passages par jour (`CHECK_TIMES`). Les jeux offerts viennent du flux public d'Epic.
  Avec `CLAIM_CATALOG=0`, le navigateur ne démarre que pour un nouveau jeu ou pour la
  visite quotidienne.
- Le catalogue gratuit est ajouté par lots (`CATALOG_BATCH`, 10 par passage), avec une
  pause entre deux jeux. Un catalogue de plusieurs centaines de jeux prend donc des semaines.
  `CLAIM_CATALOG=0` limite l'outil aux jeux offerts.
- Une visite par jour entretient la session. Epic peut tout de même l'expirer ou demander
  une nouvelle vérification : vous êtes alors prévenu.
- Seul le bouton **Get** est cliqué : un article payant n'est jamais commandé.
- Si Epic demande un captcha ou un code parental, vous êtes prévenu (tableau de bord et
  `NOTIFY_URL`) et vous le validez vous-même dans la vue en direct. Rien n'est contourné.
  Les captchas sont bien plus fréquents derrière un VPN.
- Une série s'arrête si un captcha reste sans réponse ou après trois échecs de suite.

## Dépannage

| Problème | Solution |
|---|---|
| Voir ce qui se passe | `docker compose logs -f` |
| Un jeu échoue | Capture dans `/data/screenshots` : `docker cp epic-claimer:/data/screenshots .` |
| Tester sans commander | `docker compose run --rm -e DRY_RUN=1 --service-ports epic-claimer` |
| Repartir de zéro (déconnexion) | `docker compose down` puis `docker volume rm epic-claimer-data` |

Pour `DRY_RUN`, arrêtez d'abord le service (`docker compose down`).

## Vérifier l'image

```sh
docker compose build
bash scripts/smoke-test.sh ghcr.io/hoesaek/epic-games-claimer:latest
```

Ce test démarre un conteneur jetable sans contacter Epic : tableau de bord, noVNC, tests
de parcours dans le Chromium de l'image, persistance de la session et arrêt propre.
La CI le lance en amd64 et en arm64, puis publie l'image depuis `main`.

## Développement

```sh
cd app
npm ci
npm test
```

Les tests de parcours s'exécutent si `CHROMIUM_PATH` pointe vers un Chrome ou Chromium.
Ils utilisent de fausses pages : aucun appel à Epic.

L'automatisation de la boutique n'est pas prévue par les conditions d'Epic : usage à vos risques.
