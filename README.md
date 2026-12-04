# NeoVie

Jeu de vie **2D** néon, en vue semi-isométrique / faux 3D, jouable dans le navigateur.

Une seule page (`index.html`) regroupe le **solo**, le **multijoueur** et l’interface **tactile / responsive**.

## Fonctionnalités

- **Métropole** découpée en quartiers thématiques (résidentiel, travail, campus, commerces, parc, nightlife, port)
- **Personnage** déplaçable (ZQSD / flèches, ou joystick virtuel sur mobile)
- **Hubs** et **PNJ** : interactions à l’Espace (ou bouton Interagir), dialogues pré-écrits + option **LLM** (API compatible OpenAI)
- **Véhicules** : trafic décoratif + Lamborghini montables ; à la descente, la voiture reste **garée** sur place
- **Sauvegarde** automatique (mémoire locale + fichier `.txt` optionnel via File System Access)
- **Menu** : actions Solo / Multi, section **Profil** (nom, couleur), section **Paramètres** (options, sauvegarde, LLM, WS)
- **Multijoueur** : WebSocket, même map, avatars colorés, sync positions et Lambos
- **Mobile** : détection tactile, contrôles à l’écran, layout adaptatif
- **Live reload** : bandeau de notification quand les fichiers changent (sans forcer le refresh)

## Prérequis

- Python 3 (page HTTP + live reload)
- Node.js + npm (serveur multijoueur uniquement)

## Lancer en local

### 1. Page du jeu (port **8765**)

```bash
cd /chemin/vers/troisieme-jeu
python3 live-server.py
# écoute 0.0.0.0:8765 par défaut (accessible sur le Wi‑Fi)
```

Ouvre ensuite :

- http://127.0.0.1:8765/
- ou http://127.0.0.1:8765/index.html

### 2. Multijoueur (port **8766**)

Dans un second terminal :

```bash
npm install   # une fois
npm run multi
# → WebSocket sur 0.0.0.0:8766
# → health : http://127.0.0.1:8766/health
```

Dans le menu du jeu : renseigne un **nom** (Profil), puis **Rejoindre le multi**.  
« Nouvelle partie » reste en **solo** (pas la même session que le multi).

Les deux clients (PC + téléphone) doivent utiliser le même hôte pour le WebSocket (en pratique : le même hôte que la page HTTP, port **8766**, salle `neovie`).

## Se connecter depuis un autre appareil (Wi‑Fi)

1. Lance `live-server.py` (et `npm run multi` si tu veux le multi).
2. Sur le PC, note l’IP Wi‑Fi (ex. `10.150.1.183`).
3. Sur le téléphone (même Wi‑Fi), ouvre :

```text
http://<IP-du-PC>:8765/
```

Exemple : `http://10.150.1.183:8765/`

Pour le multi, le champ WebSocket doit pointer vers `ws://<IP-du-PC>:8766` (souvent rempli automatiquement avec l’hôte de la page).

## Clé API OpenAI (dialogues PNJ)

Dans le menu → **Paramètres** → section **Dialogues PNJ · LLM** :

1. Colle ta clé API (stockée **uniquement** dans le navigateur / `localStorage`, pas dans la sauvegarde `.txt` ni dans le dépôt)
2. URL de base par défaut : `https://api.openai.com/v1`
3. Modèle par défaut : `gpt-4o-mini`
4. **Enregistrer** / **Tester**

Sans clé, le jeu utilise les dialogues pré-écrits (repli).

## Structure utile

| Fichier / dossier | Rôle |
|---|---|
| `index.html` | Jeu unique (solo + multi + tactile) |
| `live-server.py` | HTTP + SSE live-reload (**8765**) |
| `multi-server.js` | Serveur WebSocket multi (**8766**) |
| `package.json` | Dépendance `ws`, script `npm run multi` |
| `archive/` | Anciennes pages (desktop / mobile / multi séparés) |

## Licence

Aucune licence n’est précisée pour l’instant (**tous droits réservés** / licence à définir).
