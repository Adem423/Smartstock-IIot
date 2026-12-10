# SmartStock IIoT : inventaire intelligent par RFID

Système d'inventaire pour un **magasin alimentaire**, basé sur des étiquettes **RFID**, une carte **ESP32** et une base de données **Firebase**. Chaque passage d'un produit devant le lecteur est enregistré (entrée ou sortie) et l'état du stock s'affiche **en temps réel** sur une page web.

> Projet réalisé par [NOM 1], [NOM 2], [NOM 3] : [ÉTABLISSEMENT / FILIÈRE], année [2026].

---

## Objectifs

- Identifier chaque produit grâce à son étiquette RFID.
- Enregistrer automatiquement les **entrées** et les **sorties**.
- Stocker les mouvements dans une base **Firebase Realtime Database**.
- Afficher le stock, les alertes d'expiration et l'historique en temps réel.
- Appliquer la règle **FEFO** (*First Expired, First Out*) : sortir en premier le lot qui expire le plus tôt.

## Fonctionnement

```
Étiquette RFID ──> Lecteur RC522 ──> ESP32 ──(Wi-Fi)──> Firebase ──> Page web / Simulation 3D
```

1. Le produit passe devant le lecteur RC522.
2. L'ESP32 lit l'identifiant (UID) de l'étiquette et retrouve le nom du produit.
3. Il demande à Firebase si l'étiquette est déjà en stock : absente, c'est une **entrée** ; présente, c'est une **sortie**.
4. Il met à jour le stock, les compteurs et l'historique en une seule requête.
5. La page web se met à jour instantanément.

## Matériel utilisé

| Élément | Rôle |
|---|---|
| ESP32 (DevKit) | Microcontrôleur avec Wi-Fi |
| Module RFID RC522 (13,56 MHz) | Lecture des étiquettes |
| Étiquettes / cartes RFID | Une par produit |
| Condensateur 100 à 470 µF (conseillé) | Stabilise le 3,3 V quand le Wi-Fi émet |
| Câbles Dupont, alimentation USB | Branchements |
| Carton, colle | Maquette du magasin (voir `docs/`) |

## Câblage ESP32 / RC522

| RC522 | ESP32 |
|---|---|
| SDA (SS) | GPIO 5 |
| SCK | GPIO 18 |
| MOSI | GPIO 23 |
| MISO | GPIO 19 |
| RST | GPIO 21 |
| GND | GND |
| 3.3V | **3V3** (jamais 5V) |
| IRQ | non connecté |

## Structure du dépôt

```
smartstock/
├── README.md
├── REPARTITION.md          # qui fait quoi
├── firmware-esp32/         # programme de l'ESP32 (dossier Arduino)
│   └── inventaire_rfid_firebase/
├── web/                    # tableau de bord (index.html, app.js, style.css)
├── simulation-3d/          # simulation 3D du dépôt (Three.js)
└── docs/                   # schémas, maquette, règles Firebase
```

## Installation

### 1. Firebase

1. Créer un projet sur [console.firebase.google.com](https://console.firebase.google.com).
2. Créer une **Realtime Database** (mode verrouillé).
3. **Authentication** : activer *E-mail/Mot de passe* et créer deux utilisateurs : un pour l'ESP32 et un pour la page web. Noter leurs **UID**.
4. **Realtime Database → Règles** (remplacer `UID_ESP32` et `UID_WEB`) :

```json
{
  "rules": {
    ".read": "auth.uid === 'UID_ESP32' || auth.uid === 'UID_WEB'",
    ".write": "auth.uid === 'UID_ESP32' || auth.uid === 'UID_WEB'",
    "mouvements": { ".indexOn": ["date"] },
    "produits": {
      "$tag": {
        "stock": { ".validate": "newData.isNumber() && newData.val() >= 0" }
      }
    }
  }
}
```

La règle sur `stock` refuse une sortie quand le stock est déjà à 0.

### 2. Programme de l'ESP32

1. Installer l'**IDE Arduino** et le support de la carte ESP32.
2. Installer les bibliothèques **MFRC522** et **ArduinoJson** (version 7).
3. Ouvrir `firmware-esp32/inventaire_rfid_firebase/inventaire_rfid_firebase.ino`. Copier `secrets.example.h` en **`secrets.h`** (même dossier) et le remplir : Wi-Fi (2,4 GHz), clé API Web, URL de la base, e-mail et mot de passe du compte ESP32.
4. Renseigner le tableau `PRODUITS` avec l'UID et le nom de chaque étiquette (l'UID s'affiche dans le moniteur série à la première lecture).
5. Téléverser, puis ouvrir le moniteur série à **115200 bauds**.

Sortie attendue :

```
[TEST RFID] Version : 0x92 -> OK, module detecte
[WIFI] Connexion... OK
[FIREBASE] Authentification : OK (code 200)
Produit detecte : Yaourt (UID 82080202)
ENTREE enregistree : Yaourt
```

Commandes du moniteur série : `E` force l'entrée, `S` force la sortie, `A` revient au mode automatique.

> ⚠️ `secrets.h` contient vos mots de passe : il est listé dans `.gitignore` et ne doit **jamais** être publié sur GitHub.

### 3. Page web

1. Dans `web/app.js`, renseigner l'objet `firebaseConfig` (clé API, domaine, URL de la base, identifiant du projet).
2. Ouvrir le dossier dans **VS Code** et lancer `index.html` avec l'extension **Live Server** (un double-clic ne fonctionne pas, car `app.js` est un module).
3. Se connecter avec le compte de la page web.

## Structure des données Firebase

```
produits/<UID>/    nom, stock, entrees, sorties, enStock, zone, expiration, derniereMaj
mouvements/<id>/   uid, nom, type (ENTREE / SORTIE), date, zone, quantite
inventaire/        stockTotal, totalEntrees, totalSorties
robot/             statut, zone, ordreZone
```

## Fonctionnalités de la page web

- **Tableau de bord** : références, unités en stock, produits proches de l'expiration, quantités par zone, état du robot.
- **Produits** : recherche par nom ou RFID, filtre par zone, statut (OK, expire bientôt, expiré, épuisé).
- **Réception RFID** : enregistrement d'un lot avec zone et date d'expiration.
- **Prélèvement FEFO** : répartition automatique sur les lots qui expirent en premier.
- **Robot** : envoi d'un ordre de déplacement vers une zone.
- **Historique** : tous les mouvements, du plus récent au plus ancien.

## Simulation 3D

`simulation-3d/` contient une visualisation du dépôt (camion, portique RFID, robot, rayonnages) qui rejoue les mouvements enregistrés dans Firebase. Elle fonctionne aussi en mode démonstration, sans connexion.

## Maquette

Une maquette en carton (base 60 × 40 cm) représente le magasin : portique avec le RC522, boîtier de l'ESP32, quatre rayonnages A, B, C et D, mini-produits étiquetés et support d'écran. Le plan est dans `docs/`.

## Limites et améliorations possibles

- Une étiquette correspond à un article : la gestion par lot passe par la page web.
- La connexion HTTPS de l'ESP32 ne vérifie pas le certificat (prototype).
- Les mouvements ne sont pas mémorisés si le Wi-Fi est coupé.
- À venir : alertes de stock bas, graphiques d'entrées et sorties, application mobile, robot de transport autonome.

## Équipe

| Membre | Rôle |
|---|---|
| Iheb | Programmation ESP32 et RFID |
| Adem | Base Firebase et page web |
| Aahed | Maquette et documentation |

Le détail des tâches est dans [`REPARTITION.md`](REPARTITION.md).

## Licence

Projet pédagogique : [MIT / usage libre à des fins éducatives].
