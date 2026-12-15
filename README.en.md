# discord-bot-music

Full-featured music system for Discord.js — downloads tracks with yt-dlp, caches them locally, and plays them through Lavalink (Kazagumo/Shoukaku).

> [Version française](README.md)

## Features

- **YouTube playback** — search by name or URL, automatic download to `.opus`
- **Local cache** — 10 GB max, auto-cleanup of files older than 2 months
- **Playlists** — create, import (YouTube/SoundCloud/Deezer/Spotify), save, play
- **Discord panel** — interactive embed with control buttons (play/pause/skip/stop/loop/shuffle/volume/search)
- **Web panel** — full SPA to manage playlists and control playback from a browser
- **Deezer & Spotify** — links are automatically resolved to YouTube
- **Loop** — track or queue, with optional repeat count
- **History** — `/last` to go back to the previous track

## Prerequisites

| Tool | Version |
|------|---------|
| Node.js | >= 18 |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | latest |
| [Lavalink](https://github.com/lavalink-devs/Lavalink) | v4+ |
| ffmpeg | installed and in PATH |

## Installation

### 1. Copy the folder

Copy the `discord-bot-music/` folder to your project root:

```
my-bot/
├── bot.js
├── discord-bot-music/
│   ├── setup.js
│   ├── commands/
│   ├── handlers/
│   └── lib/
└── package.json
```

### 2. Install dependencies

```bash
npm install kazagumo shoukaku @discordjs/voice better-sqlite3
```

### 3. Configure

Copy `.env.example` to `.env` and fill in the values. Make sure your bot loads environment variables (with `dotenv` or similar) **before** calling `setup()`:

```env
LAVALINK_HOST=localhost
LAVALINK_PORT=2333
LAVALINK_PASSWORD=youshallnotpass
MUSIC_PORT=8765
WEBPANEL_PORT=3080
OWNER_ID=your_discord_id
```

### 4. Integrate into your bot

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

// Initialize the music system
setup(client, {
    db,
    ownerId: process.env.OWNER_ID,
    // Optional:
    // lavalinkHost: 'localhost',
    // lavalinkPort: 2333,
    // lavalinkPassword: 'youshallnotpass',
    // musicPort: 8765,
    // webPanel: { port: 3080, voiceChannelId: '123...' },
});

// Load music commands in your existing command loader
// Files are in discord-bot-music/commands/
```

### 5. Load commands

Slash commands are in `discord-bot-music/commands/`. Integrate them into your existing command loading system. Each file exports `data` (SlashCommandBuilder) and `execute(interaction)`.

Minimal example:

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

## Commands

| Command | Description |
|---------|-------------|
| `/play <query>` | Play a track (name, YouTube/Deezer/Spotify URL) |
| `/skip` | Skip to the next track |
| `/stop` | Stop playback and clear the queue |
| `/loop <mode> [count]` | Loop: track / queue / off (+ optional repeat count) |
| `/last` | Replay the previous track |
| `/queue [page]` | Show the current queue |
| `/panel` | Show the interactive control panel |
| `/pl create/import/list/show/add/save/remove/play/download/rename/delete` | Playlist management |
| `/adminpanel` | Get the secret web panel link (owner only) |

## Architecture

```
discord-bot-music/
├── setup.js                    # Entry point — initializes everything
├── commands/
│   ├── play.js                 # /play
│   ├── skip.js                 # /skip
│   ├── stop.js                 # /stop
│   ├── loop.js                 # /loop
│   ├── last.js                 # /last
│   ├── queue.js                # /queue
│   ├── panel.js                # /panel (embed + buttons)
│   ├── pl.js                   # /pl (playlist management)
│   └── adminpanel.js           # /adminpanel (web panel link)
├── handlers/
│   └── panel-interactions.js   # Button/modal/menu handler for the panel
├── lib/
│   ├── music.js                # Download, cache, playback via Lavalink
│   ├── playlists.js            # Playlist CRUD (SQLite)
│   ├── external.js             # Deezer & Spotify support
│   ├── webpanel.js             # Web panel HTTP server
│   ├── webplayer.js            # Web player controls
│   └── webpanel.html           # Web panel SPA
├── .env.example
├── .gitignore
└── package.json
```

## Audio pipeline

```
User → /play "query"
    ↓
yt-dlp search + download → music/<key>.opus (local cache)
    ↓
HTTP server (127.0.0.1:8765) serves the file
    ↓
Lavalink (via Kazagumo) plays from the HTTP URL
    ↓
Discord bot → Voice channel
```

## Web panel

The web panel is a SPA accessible via a secret URL (no login required). Use `/adminpanel` to get the link.

Features:
- Full playlist management (create, import, rename, delete)
- Playback controls (play/pause/skip/prev/seek/volume/loop/shuffle)
- Queue with drag-and-drop reordering
- Music search
- Light/dark theme
- Responsive (mobile + desktop)

## License

MIT
