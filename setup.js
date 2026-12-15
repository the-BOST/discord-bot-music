const fs = require('fs');
const { PlayerManager } = require('./lib/player');
const music = require('./lib/music');
const webpanel = require('./lib/webpanel');
const registerPanelInteractions = require('./handlers/panel-interactions');

/**
 * Initialise le système musical sur un client Discord.js existant.
 *
 * @param {import('discord.js').Client} client  Le client Discord.js (déjà construit, PAS encore login)
 * @param {object} options
 * @param {import('better-sqlite3').Database} options.db  Base SQLite (better-sqlite3)
 * @param {string} options.ownerId  ID Discord du propriétaire du bot
 * @param {object} [options.webPanel]  Options du panel web
 * @param {number} [options.webPanel.port=3080]  Port du serveur web
 * @param {string} [options.webPanel.voiceChannelId]  ID du salon vocal pour le panel web
 * @param {string} [options.webPanel.publicUrl]  URL publique (si reverse proxy)
 */
function setup(client, options = {}) {
    const {
        db,
        ownerId,
        webPanel = {},
    } = options;

    if (!db) throw new Error('[discord-bot-music] options.db (better-sqlite3 database) est requis.');
    if (!ownerId) throw new Error('[discord-bot-music] options.ownerId est requis.');

    client.db = db;
    client.config = client.config || {};
    client.config.ownerId = ownerId;
    client.config.webPanel = {
        port: webPanel.port || parseInt(process.env.WEBPANEL_PORT) || 3080,
        voiceChannelId: webPanel.voiceChannelId || process.env.WEBPANEL_VOICE_CHANNEL_ID || null,
        publicUrl: webPanel.publicUrl || process.env.WEBPANEL_PUBLIC_URL || null,
    };

    initDatabase(db);

    const playerManager = new PlayerManager(client);
    client.player = playerManager;

    playerManager.on('playerStart', (player, track) => {
        console.log(`[Music] Lecture: ${track.title} [${player.guildId}]`);
    });

    playerManager.on('playerEmpty', (player) => {
        console.log(`[Music] File vide. [${player.guildId}]`);
    });

    playerManager.on('playerError', (player, error) => {
        console.error(`[Music] Erreur player [${player.guildId}]:`, error.message?.substring(0, 200));
    });

    client.on('voiceStateUpdate', (oldState, newState) => {
        if (newState.id !== client.user.id) return;
        if (oldState.channelId && !newState.channelId) {
            const player = playerManager.players.get(newState.guild.id);
            if (player) {
                console.log(`[Music] Bot éjecté du vocal. [${newState.guild.id}]`);
                player.destroy();
            }
        }
    });

    registerPanelInteractions(client);

    if (!fs.existsSync(music.MUSIC_DIR)) fs.mkdirSync(music.MUSIC_DIR, { recursive: true });

    client.once('ready', () => {
        webpanel.start(client);
        console.log('[Music] Système musical initialisé.');
    });

    music.cleanCache();
    setInterval(() => music.cleanCache(), 6 * 60 * 60 * 1000);

    return { player: playerManager };
}

function initDatabase(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS playlists (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            ownerId TEXT NOT NULL,
            createdAt INTEGER
        );
        CREATE TABLE IF NOT EXISTS playlist_tracks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            playlist_id TEXT NOT NULL REFERENCES playlists(id),
            trackUrl TEXT NOT NULL,
            trackTitle TEXT,
            trackKey TEXT,
            trackAuthor TEXT,
            duration INTEGER,
            addedAt INTEGER
        );
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT
        );
        CREATE TABLE IF NOT EXISTS playlist_shares (
            playlist_id TEXT NOT NULL REFERENCES playlists(id),
            userId TEXT NOT NULL,
            level TEXT NOT NULL,
            PRIMARY KEY (playlist_id, userId)
        );
    `);

    try { db.exec('ALTER TABLE playlist_tracks ADD COLUMN trackKey TEXT'); } catch {}
    try { db.exec('ALTER TABLE playlist_tracks ADD COLUMN trackAuthor TEXT'); } catch {}
    try { db.exec('ALTER TABLE playlist_tracks ADD COLUMN duration INTEGER'); } catch {}
    try { db.exec('ALTER TABLE playlists ADD COLUMN visibility TEXT DEFAULT \'private\''); } catch {}
}

module.exports = { setup };
