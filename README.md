# Epic Games Claimer

Récupère tout seul les jeux gratuits, en arrière-plan sous Windows :

- **Epic Games** : le jeu offert de la semaine, les jeux mystère des fêtes (dès leur sortie),
  et tout le **catalogue gratuit**, quelques jeux par jour ;
- **Steam** : les jeux payants offerts quelques jours (« Free to keep »).

Vous vous connectez une fois, puis il n'y a plus rien à faire : pas de fenêtre, une icône près
de l'horloge, une notification à chaque jeu ajouté.

## Installation

1. Téléchargez `EpicGamesClaimer-windows-x64.zip` (ou `-arm64`) depuis la page *Releases*
   (ou les artefacts de la dernière exécution de la CI).
2. Décompressez où vous voulez et lancez `EpicGamesClaimer.exe`.
3. La première fois, une fenêtre s'ouvre pour vous connecter à Epic Games. C'est tout.

Il démarre ensuite avec Windows. Il pilote votre navigateur Chromium (Brave, Chrome, Edge…)
avec un profil à part : vos onglets et vos connexions habituelles ne sont pas touchés.

## Les captchas, sans casser l'expérience

Les magasins demandent parfois un captcha. Il n'est **jamais contourné**, mais il ne bloque plus rien :

| Situation | Ce qui se passe |
|---|---|
| Récupération normale | Navigateur invisible, aucune fenêtre. |
| Captcha en arrière-plan | Le jeu est mis de côté (sans compter comme un échec) et la suite continue. |
| Vous êtes au PC | Une notification : un clic ouvre la **page de commande du jeu dans votre navigateur habituel**, il reste à cliquer sur « Place Order ». |
| Plusieurs jeux en attente | Un clic ouvre **une seule fenêtre** : vous faites le captcha, tout est récupéré d'un coup. |
| Vous êtes absent | Rien ne s'affiche ; Discord / ntfy reçoivent le lien tout de suite, la notification Windows attend votre retour. |
| Catalogue gratuit | Au premier captcha, pause jusqu'au lendemain. |
| Session Epic expirée | Renouvelée toute seule (« se souvenir de moi »), sans fenêtre. |

Le plus efficace pour les éviter : **ne pas passer par un VPN**. Avec Mullvad, excluez
`EpicGamesClaimer.exe` (engrenage › *Split tunneling* › *Find another app*) : le navigateur qu'il
lance est exclu avec lui. Le bouton « Vérifier ma connexion » du tableau de bord confirme le réglage.

## Tableau de bord

Clic sur l'icône (ou relancez l'exécutable, ou <http://127.0.0.1:8080>) : jeux à valider,
jeux ajoutés, journal, et les réglages : catalogue (jeux par jour), Steam, notifications Windows,
**Discord** (webhook), **ntfy** (téléphone), démarrage avec Windows.

## Sécurité

- Seul un bouton gratuit est cliqué : « Get » sur Epic (jamais « Buy »), « Add to Account » sur
  Steam (jamais « Add to Cart »), et la commande Epic n'est validée que si son total est de 0.
- Le serveur local n'écoute que `127.0.0.1` et refuse les requêtes d'autres sites.
- `data/` contient vos sessions Epic et Steam : ne le partagez pas. Supprimez-le pour tout oublier.

## Développement

Node 24, Windows (l'icône est compilée avec le `csc.exe` fourni par Windows).

```sh
npm ci
npm test          # tests unitaires, moteur, serveur, et pages dans un vrai navigateur (pages factices)
npm run tray      # compile l'icône de notification pour npm start
npm start
npm run build     # exécutable portable dans dist/
```

`src/engine.js` décide quand chercher, quand récupérer et quand vous solliciter ;
`src/stores/epic.js` et `src/stores/steam.js` pilotent les magasins ; `src/tray/Tray.cs` est l'icône.

Inspiré de [vogler/free-games-claimer](https://github.com/vogler/free-games-claimer) (idées, pas de code repris).
