# discord-bot-music

Système musical complet pour Discord.js — télécharge les musiques avec yt-dlp, les met en cache localement, et les joue via Lavalink (Kazagumo/Shoukaku).

> [English version](README.en.md)

## Fonctionnalités

- **Lecture YouTube** — recherche par nom ou URL, téléchargement automatique en `.opus`
- **Cache local** — 10 Go max, nettoyage auto des fichiers > 2 mois
- **Playlists** — créer, importer (YouTube/SoundCloud/Deezer/Spotify), sauvegarder, jouer
- **Panel Discord** — embed interactif avec boutons de contrôle (play/pause/skip/stop/loop/shuffle/volume/recherche)
- **Panel web** — SPA complète pour gérer playlists et contrôler la lecture depuis un navigateur
- **Deezer & Spotify** — les liens sont résolus automatiquement vers YouTube
- **Boucle** — musique ou file, avec nombre de répétitions optionnel
- **Historique** — `/last` pour revenir à la musique précédente

## Prérequis

| Outil | Version |
|-------|---------|
| Node.js | >= 18 |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | dernière version |
| [Lavalink](https://github.com/lavalink-devs/Lavalink) | v4+ |
| ffmpeg | installé et dans le PATH |

## Installation

### 1. Copier le dossier

Copie le dossier `discord-bot-music/` à la racine de ton projet :

```
mon-bot/
├── bot.js
├── discord-bot-music/
│   ├── setup.js
│   ├── commands/
│   ├── handlers/
│   └── lib/
└── package.json
```

### 2. Installer les dépendances

```bash
npm install kazagumo shoukaku @discordjs/voice better-sqlite3
```

### 3. Configurer

Copie `.env.example` vers `.env` et remplis les valeurs. Assure-toi que ton bot charge les variables d'environnement (avec `dotenv` ou équivalent) **avant** d'appeler `setup()` :

```env
LAVALINK_HOST=localhost
LAVALINK_PORT=2333
LAVALINK_PASSWORD=youshallnotpass
MUSIC_PORT=8765
WEBPANEL_PORT=3080
OWNER_ID=ton_id_discord
```

### 4. Intégrer dans ton bot

```js
const { Client, GatewayIntentBits } = require('discord.js');
const Database = require('better-sqlite3');
const { setup } = require('./discord-bot-music/setup');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
    ],
});

const db = new Database('bot.db');

// Initialise le système musical
setup(client, {
    db,
    ownerId: process.env.OWNER_ID,
    // Options optionnelles :
    // lavalinkHost: 'localhost',
    // lavalinkPort: 2333,
    // lavalinkPassword: 'youshallnotpass',
    // musicPort: 8765,
    // webPanel: { port: 3080, voiceChannelId: '123...' },
});

// Charge les commandes musicales dans ton loader existant
// Les fichiers sont dans discord-bot-music/commands/
```

### 5. Charger les commandes

Les commandes slash sont dans `discord-bot-music/commands/`. Intègre-les dans ton système de chargement de commandes existant. Chaque fichier exporte `data` (SlashCommandBuilder) et `execute(interaction)`.

Exemple minimal :

```js
const fs = require('fs');
const path = require('path');

const musicCommandsPath = path.join(__dirname, 'discord-bot-music', 'commands');
const commandFiles = fs.readdirSync(musicCommandsPath).filter(f => f.endsWith('.js'));

for (const file of commandFiles) {
    const command = require(path.join(musicCommandsPath, file));
    client.commands.set(command.data.name, command);
}
```

## Commandes

| Commande | Description |
|----------|-------------|
| `/play <query>` | Joue une musique (nom, URL YouTube/Deezer/Spotify) |
| `/skip` | Passe à la musique suivante |
| `/stop` | Arrête la lecture et vide la file |
| `/loop <mode> [nombre]` | Boucle : musique / file / off (+ répétitions optionnelles) |
| `/last` | Rejoue la musique précédente |
| `/queue [page]` | Affiche la file d'attente |
| `/panel` | Affiche le panel de contrôle interactif |
| `/pl create/import/list/show/add/save/remove/play/download/rename/delete` | Gestion des playlists |
| `/adminpanel` | Donne le lien secret du panel web (owner uniquement) |

## Architecture

```
discord-bot-music/
├── setup.js                    # Point d'entrée — initialise tout
├── commands/
│   ├── play.js                 # /play
│   ├── skip.js                 # /skip
│   ├── stop.js                 # /stop
│   ├── loop.js                 # /loop
│   ├── last.js                 # /last
│   ├── queue.js                # /queue
│   ├── panel.js                # /panel (embed + boutons)
│   ├── pl.js                   # /pl (gestion playlists)
│   └── adminpanel.js           # /adminpanel (lien web panel)
├── handlers/
│   └── panel-interactions.js   # Gestion des boutons/modals/menus du panel
├── lib/
│   ├── music.js                # Téléchargement, cache, lecture via Lavalink
│   ├── playlists.js            # CRUD playlists (SQLite)
│   ├── external.js             # Support Deezer & Spotify
│   ├── webpanel.js             # Serveur HTTP du panel web
│   ├── webplayer.js            # Contrôles du lecteur web
│   └── webpanel.html           # SPA du panel web
├── .env.example
├── .gitignore
└── package.json
```

## Pipeline audio

```
Utilisateur → /play "query"
    ↓
yt-dlp recherche + télécharge → music/<key>.opus (cache local)
    ↓
Serveur HTTP (127.0.0.1:8765) sert le fichier
    ↓
Lavalink (via Kazagumo) joue depuis l'URL HTTP
    ↓
Bot Discord → Salon vocal
```

## Panel web

Le panel web est une SPA accessible via une URL secrète (pas de login). Utilise `/adminpanel` pour obtenir le lien.

Fonctionnalités :
- Gestion complète des playlists (créer, importer, renommer, supprimer)
- Contrôles de lecture (play/pause/skip/prev/seek/volume/loop/shuffle)
- File d'attente avec drag-and-drop
- Recherche de musiques
- Thème clair/sombre
- Responsive (mobile + desktop)

## Licence

MIT
