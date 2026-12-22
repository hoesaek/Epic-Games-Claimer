# Epic Games Claimer

**Récupère tout seul les jeux gratuits d'Epic Games et de Steam, sous Windows.**
Vous vous connectez une fois ; ensuite tout se fait en arrière-plan, sans fenêtre.

- **Epic Games** : le jeu offert de la semaine, les jeux mystère des fêtes (dès leur sortie)
  et tout le **catalogue gratuit**, quelques jeux par jour ;
- **Steam** : les jeux payants offerts quelques jours (« Free to keep »), leurs contenus
  additionnels quand vous possédez le jeu, et les **jeux toujours gratuits**, quelques-uns par jour ;
- **vous gardez la main** : refusez un jeu avant son ajout, retirez un jeu Steam gratuit de votre
  compte, ou demandez à choisir chaque jeu du catalogue ;
- une icône près de l'horloge et une notification à chaque jeu ajouté (Windows, Discord,
  téléphone avec ntfy).

![Tableau de bord](docs/tableau-de-bord.png)

> Windows 10 ou 11 uniquement. L'interface est en français.

**[⬇ Télécharger la dernière version](https://github.com/hoesaek/Epic-Games-Claimer/releases/latest)**

- [Installation (5 minutes)](#installation-5-minutes)
- [Configuration](#configuration)
- [Au quotidien](#au-quotidien)
- [Refuser ou retirer un jeu](#refuser-ou-retirer-un-jeu)
- [VPN et captchas](#vpn-et-captchas)
- [Mettre à jour, désinstaller](#mettre-à-jour-désinstaller)
- [Dépannage](#dépannage)
- [Sécurité et vie privée](#sécurité-et-vie-privée)
- [Développement](#développement)

## Installation (5 minutes)

### Ce qu'il faut

- Windows 10 ou 11, 64 bits (processeur Intel/AMD ou ARM).
- Un navigateur basé sur Chromium : **Microsoft Edge** (déjà présent sur Windows), Chrome,
  Brave… L'application le pilote avec un profil à part : vos onglets, favoris et connexions
  habituels ne sont pas touchés.
- Un compte Epic Games, et un compte Steam si vous voulez aussi les jeux Steam.

### 1. Télécharger

Sur la page [Releases](https://github.com/hoesaek/Epic-Games-Claimer/releases/latest),
section *Assets* :

| Votre PC | Fichier |
|---|---|
| La plupart des PC (Intel, AMD) | `EpicGamesClaimer-windows-x64.zip` |
| PC à processeur ARM (Snapdragon…) | `EpicGamesClaimer-windows-arm64.zip` |

Pas sûr ? *Paramètres › Système › Informations système › Type du système* indique
« processeur x64 » ou « processeur ARM ».

### 2. Décompresser

Clic droit sur le zip › *Extraire tout…*, vers un dossier à vous, par exemple
`C:\Users\<vous>\EpicGamesClaimer` ou `D:\EpicGamesClaimer`.

Évitez *Program Files* et les dossiers synchronisés par OneDrive : l'application range ses
données dans un sous-dossier `data`, à côté de l'exécutable.

### 3. Premier lancement

Double-cliquez sur `EpicGamesClaimer.exe`.

- Windows peut afficher **« Windows a protégé votre ordinateur »** : l'exécutable n'est pas
  signé (un certificat est payant). Cliquez sur *Informations complémentaires* ›
  *Exécuter quand même*. Il est construit par GitHub Actions à partir du code de ce dépôt
  (onglet *Actions*), et chaque release donne les empreintes SHA-256 des fichiers.
- Aucune fenêtre de programme ne s'ouvre : une **icône cadeau orange** apparaît près de
  l'horloge. Si vous ne la voyez pas, cliquez sur la flèche `^` et glissez-la dans la barre
  des tâches pour la garder visible.

### 4. Se connecter à Epic Games

Au premier lancement, une fenêtre s'ouvre sur la page de connexion d'Epic Games.
Connectez-vous comme d'habitude (code de double authentification compris). La fenêtre se
ferme toute seule et la récupération commence, en arrière-plan.

L'application n'enregistre jamais votre mot de passe : elle garde seulement la session du
navigateur (dans `data`), comme un site où vous restez connecté. Elle la renouvelle seule.

### 5. Se connecter à Steam (facultatif)

Une notification « Connexion Steam requise » vous le propose ; sinon : clic sur l'icône ›
**Se connecter à Steam**. Connectez-vous avec le QR code de l'application Steam, ou votre mot
de passe et Steam Guard.

Pas de Steam ? Désactivez *Promotions Steam* dans les paramètres.

**C'est terminé.** L'application démarre désormais avec Windows.

## Configuration

Clic sur l'icône (ou clic droit › *Paramètres*) : le tableau de bord s'ouvre dans votre
navigateur, à l'adresse <http://127.0.0.1:8080>. Changez ce que vous voulez, puis
*Enregistrer*.

| Réglage | Par défaut | Rôle |
|---|---|---|
| Jeux offerts Epic Games | activé | Jeu de la semaine et jeux mystère, dès leur sortie. |
| Catalogue gratuit Epic Games | activé | Les centaines de jeux gratuits en permanence, petit à petit pour rester discret. |
| Promotions Steam | activé | Jeux « Free to keep ». |
| Catalogue gratuit Steam | activé | Les jeux toujours gratuits (Warframe, Dota 2…), les plus populaires d'abord. Les jeux à contenu sexuel et ceux que vous masquez sur Steam sont laissés de côté. Il y en a plus de 20 000 : désactivez-le pour garder une bibliothèque courte. |
| Rythme des catalogues | 10 par jour | Jeux ajoutés par jour pour chaque boutique (1 à 100). |
| Me demander avant d'ajouter | désactivé | Les jeux des catalogues attendent votre accord dans la carte *À choisir*. Les jeux offerts pour une durée limitée restent ajoutés tout seuls. |
| Notifications Windows | activé | Près de l'horloge ; rien pendant un jeu en plein écran. |
| Discord | vide | Adresse d'un webhook Discord (ci-dessous). |
| ntfy (téléphone) | vide | Adresse de votre sujet ntfy (ci-dessous). |
| Démarrer avec Windows | activé | Lance l'application à l'ouverture de session. |
| Pays du compte | `FR` | Code à deux lettres du pays de votre compte (promotions Steam). |

### Notifications sur Discord

1. Sur votre serveur Discord, roue dentée d'un salon › *Intégrations* › *Webhooks* ›
   *Nouveau webhook*.
2. *Copier l'URL du webhook*, collez-la dans le champ *Discord*, puis *Enregistrer*.
3. *Envoyer une notification de test* pour vérifier.

### Notifications sur le téléphone (ntfy)

1. Installez l'application **ntfy** (Android ou iOS).
2. Abonnez-vous à un sujet **difficile à deviner** (quiconque connaît le nom peut le lire),
   par exemple `jeux-gratuits-7f3k9q`.
3. Collez `https://ntfy.sh/jeux-gratuits-7f3k9q` dans le champ *ntfy*, *Enregistrer*, puis
   *Envoyer une notification de test*.

Quand un jeu a besoin de vous, la notification a un bouton qui ouvre directement sa page.

### Réglages avancés (`.env`)

Copiez `.env.example` en `.env` à côté de l'exécutable, modifiez-le, puis relancez
l'application.

| Variable | Rôle |
|---|---|
| `PORT` | Port du tableau de bord (8080 par défaut), si 8080 est déjà utilisé. |
| `CHROMIUM_PATH` | Chemin du navigateur à piloter (par défaut : votre navigateur par défaut s'il est basé sur Chromium, sinon Brave, Chrome ou Edge). Changer de navigateur demande de se reconnecter une fois. |
| `DRY_RUN=1` | Simulation : tout est parcouru, rien n'est ajouté. |

## Au quotidien

Rien à faire. L'application cherche toutes les heures, et pile à la sortie du jeu Epic de la
semaine. Le menu de l'icône (clic droit) propose *Récupérer maintenant*, le tableau de bord,
les paramètres et *Quitter*, plus une ligne en gras quand elle a besoin de vous.

Les magasins demandent parfois un captcha. Il n'est **jamais contourné**, mais il ne bloque
plus rien :

| Situation | Ce qui se passe |
|---|---|
| Récupération normale | Navigateur invisible, aucune fenêtre. |
| Captcha en arrière-plan | Le jeu est mis de côté et la suite continue. |
| Vous êtes devant le PC | Une notification : un clic ouvre la page de commande du jeu dans votre navigateur habituel, il reste à cliquer sur « Add to library ». |
| Plusieurs jeux en attente | Un clic ouvre une seule fenêtre : vous faites le captcha, tout est récupéré d'un coup. |
| Vous êtes absent | Rien ne s'affiche ; Discord et ntfy reçoivent le lien tout de suite, la notification Windows attend votre retour. |
| Catalogue gratuit | Au premier captcha, pause jusqu'au lendemain. |
| Session Epic expirée | Renouvelée toute seule, sans fenêtre. |

## Refuser ou retirer un jeu

Tout se passe dans le tableau de bord.

**Refuser** : le bouton est à côté de chaque jeu en attente, proposé ou bientôt gratuit. Un jeu
refusé n'est plus jamais proposé ; *Ma bibliothèque* › *Refusés et retirés* permet d'annuler.

**Retirer** un jeu déjà ajouté : ouvrez *Ma bibliothèque*, cherchez le jeu, puis *Retirer*. Une
confirmation est toujours demandée, un jeu à la fois.

| Jeu | Retrait |
|---|---|
| Steam, jeu toujours gratuit | Par l'application, avec la commande *Remove* de votre page « Licences » Steam. *Reprendre* le rajoute ensuite. |
| Steam, jeu payant offert (promotion) | Steam n'a pas de retrait direct : le bouton ouvre la page d'assistance Steam du jeu. Un jeu retiré ainsi peut ne plus être gratuit ensuite. |
| Epic Games | Impossible : Epic ne permet pas de retirer un jeu, seulement de le [masquer dans son lanceur](https://www.epicgames.com/help/c-32735058/a11383897). Mieux vaut le refuser avant. |

Si la licence Steam du jeu n'est pas identifiée avec certitude, l'application ne retire rien et
le dit.

## VPN et captchas

Epic demande surtout des captchas aux adresses de VPN et de serveurs. Le plus efficace :
faire passer l'application **hors du VPN** (« split tunneling » ou « tunnel fractionné »),
le reste de votre trafic restant protégé.

- **Mullvad** : roue dentée › *Split tunneling* › activez-le › *Find another app* ›
  choisissez `EpicGamesClaimer.exe`. Le navigateur qu'elle ouvre est exclu avec elle.
- **Autres VPN** (Proton VPN, NordVPN, Surfshark…) : dans leur réglage de split tunneling,
  excluez `EpicGamesClaimer.exe` **et le navigateur qu'il pilote**. Pour ne pas sortir du
  VPN votre navigateur de tous les jours, faites piloter un navigateur que vous n'utilisez
  pas, par exemple Edge : dans `.env`,
  `CHROMIUM_PATH=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`, puis
  excluez seulement `msedge.exe`.

Ensuite, relancez l'application et cliquez sur **Vérifier ma connexion** dans le tableau de
bord : il indique par quel fournisseur elle sort et si l'adresse figure sur des listes de
blocage.

## Mettre à jour, désinstaller

**Mettre à jour**

1. Clic droit sur l'icône › *Quitter*.
2. Remplacez `EpicGamesClaimer.exe` par celui de la nouvelle version, en gardant le dossier
   `data`.
3. Relancez-le : pas besoin de vous reconnecter.

**Désinstaller**

1. Dans les paramètres, décochez *Démarrer avec Windows* et *Enregistrer*.
2. Clic droit sur l'icône › *Quitter*.
3. Supprimez le dossier de l'application (avec `data`, qui contient vos sessions).

## Dépannage

| Problème | Solution |
|---|---|
| Je ne vois pas l'icône | Flèche `^` près de l'horloge. Ou relancez `EpicGamesClaimer.exe` : le tableau de bord s'ouvre. |
| « Connexion Epic Games requise » revient | Cliquez dessus et reconnectez-vous (arrive après un changement de mot de passe ou une déconnexion de tous les appareils). |
| Un captcha presque à chaque jeu | Voir [VPN et captchas](#vpn-et-captchas). |
| « aucun navigateur compatible » | Installez ou réparez Edge ou Chrome, ou indiquez `CHROMIUM_PATH` dans `.env`. |
| Le tableau de bord ne répond pas | Un autre programme utilise peut-être le port 8080 : mettez `PORT=8090` dans `.env`. |
| Pas de notifications Windows | *Paramètres Windows › Système › Notifications* : autorisez « Epic Games Claimer ». L'Assistant de concentration les masque pendant les jeux. |
| Le lien ouvre la page de connexion d'Epic | Normal : votre navigateur doit être connecté à Epic pour valider la commande. Connectez-vous, ou cliquez sur votre compte : Epic revient tout seul à la commande. |
| Epic : « Account id is missing » | Le navigateur n'est pas connecté à Epic. Repassez par la notification ou *Ajouter en 1 clic*. |
| Presque rien sur Steam | Connectez-vous à Steam (menu de l'icône). Peu de jeux payants y sont offerts ; les jeux toujours gratuits arrivent petit à petit avec *Catalogue gratuit Steam*. |
| Steam : « il faut posséder le jeu » | Normal : Steam ne donne un contenu additionnel qu'aux possesseurs du jeu. |
| Un jeu reste dans « Problèmes » | Lisez le journal (tableau de bord › *Journal d'activité*, ou `data\claimer.log`). Après 4 échecs, l'application abandonne ce jeu. |

## Sécurité et vie privée

- Seul un bouton gratuit est cliqué : « Get » sur Epic (jamais « Buy »), « Add to Account »
  sur Steam (jamais « Add to Cart »), et une commande Epic n'est validée que si son total
  est de 0.
- Le tableau de bord n'écoute que votre PC (`127.0.0.1`) et refuse les requêtes venant
  d'autres sites.
- L'application ne contacte qu'Epic Games, Steam, les notifications que vous configurez, et
  `am.i.mullvad.net` quand vous cliquez sur *Vérifier ma connexion*.
- `data` contient vos sessions Epic et Steam : ne le partagez pas. Supprimez-le pour tout
  oublier.

## Développement

Node 24, Windows (l'icône est compilée avec le `csc.exe` fourni par Windows).

```sh
npm ci
npm test          # unitaires, moteur, serveur, et pages dans un vrai navigateur (pages factices)
npm run tray      # compile l'icône de notification pour npm start
npm start
npm run build     # exécutable portable dans dist/
```

`src/engine.js` décide quand chercher, récupérer et vous solliciter ; `src/stores/epic.js` et
`src/stores/steam.js` pilotent les magasins ; `src/tray/Tray.cs` est l'icône.

Une version se publie en poussant un tag `v*` : la CI construit les deux exécutables, les
teste et crée la release.

Inspiré de [vogler/free-games-claimer](https://github.com/vogler/free-games-claimer) (idées,
aucun code repris).
