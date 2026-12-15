const http = require('http');
const fs = require('fs');
const path = require('path');
const { Kazagumo } = require('kazagumo');
const { Connectors } = require('shoukaku');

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
 * @param {string} [options.lavalinkHost='localhost']  Hôte Lavalink
 * @param {number} [options.lavalinkPort=2333]  Port Lavalink
 * @param {string} [options.lavalinkPassword='youshallnotpass']  Mot de passe Lavalink
 * @param {boolean} [options.lavalinkSecure=false]  Connexion sécurisée (TLS)
 * @param {number} [options.musicPort=8765]  Port du serveur HTTP pour les fichiers audio
 * @param {object} [options.webPanel]  Options du panel web
 * @param {number} [options.webPanel.port=3080]  Port du serveur web
 * @param {string} [options.webPanel.voiceChannelId]  ID du salon vocal pour le panel web
 * @param {string} [options.webPanel.publicUrl]  URL publique (si reverse proxy)
 */
function setup(client, options = {}) {
    const {
        db,
        ownerId,
        lavalinkHost = process.env.LAVALINK_HOST || 'localhost',
        lavalinkPort = parseInt(process.env.LAVALINK_PORT) || 2333,
        lavalinkPassword = process.env.LAVALINK_PASSWORD || 'youshallnotpass',
        lavalinkSecure = process.env.LAVALINK_SECURE === 'true',
        musicPort = parseInt(process.env.MUSIC_PORT) || 8765,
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

    const kazagumo = new Kazagumo({
        defaultSearchEngine: 'youtube',
        send: (id, payload) => {
            const guild = client.guilds.cache.get(id);
            if (guild) guild.shard.send(payload);
        },
        plugins: [],
    }, new Connectors.DiscordJS(client), [{
        name: 'main',
        url: `${lavalinkHost}:${lavalinkPort}`,
        auth: lavalinkPassword,
        secure: lavalinkSecure,
    }]);

    client.kazagumo = kazagumo;

    kazagumo.shoukaku.on('ready', (name) => console.log(`[Lavalink] Node "${name}" connecté.`));
    kazagumo.shoukaku.on('error', (name, error) => console.error(`[Lavalink] Node "${name}" erreur:`, error.message));
    kazagumo.shoukaku.on('close', (name, code, reason) => console.warn(`[Lavalink] Node "${name}" fermé (${code}): ${reason || 'aucune raison'}`));
    kazagumo.shoukaku.on('disconnect', (name) => console.warn(`[Lavalink] Node "${name}" déconnecté.`));

    kazagumo.on('playerStart', (player, track) => {
        console.log(`[Music] Lecture: ${track.title} [${player.guildId}]`);

        const history = player.data.get('history') || [];
        if (history.length > 0 && history[history.length - 1]?.uri === track.uri) { /* doublon */ }
        else {
            history.push({ title: track.title, uri: track.uri, author: track.author });
            if (history.length > 30) history.shift();
            player.data.set('history', history);
        }

        const loopCount = player.data.get('loopCount');
        if (loopCount && player.loop === 'track') {
            const current = (player.data.get('currentLoopCount') || 0) + 1;
            if (current >= loopCount) {
                player.setLoop('none');
                player.data.delete('loopCount');
                player.data.delete('currentLoopCount');
            } else {
                player.data.set('currentLoopCount', current);
            }
        }
    });

    kazagumo.on('playerEmpty', (player) => {
        console.log(`[Music] File vide. [${player.guildId}]`);
    });

    kazagumo.on('playerError', (player, error) => {
        console.error(`[Music] Erreur player [${player.guildId}]:`, error.message?.substring(0, 200));
    });

    client.on('voiceStateUpdate', (oldState, newState) => {
        if (newState.id !== client.user.id) return;
        if (oldState.channelId && !newState.channelId) {
            const player = kazagumo.players.get(newState.guild.id);
            if (player) {
                console.log(`[Music] Bot éjecté du vocal. [${newState.guild.id}]`);
                player.destroy();
            }
        }
    });

    registerPanelInteractions(client);

    startMusicServer(musicPort);

    client.once('ready', () => {
        webpanel.start(client);
        console.log('[Music] Système musical initialisé.');
    });

    music.cleanCache();
    setInterval(() => music.cleanCache(), 6 * 60 * 60 * 1000);

    return { kazagumo };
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
    `);

    try { db.exec('ALTER TABLE playlist_tracks ADD COLUMN trackKey TEXT'); } catch {}
    try { db.exec('ALTER TABLE playlist_tracks ADD COLUMN trackAuthor TEXT'); } catch {}
    try { db.exec('ALTER TABLE playlist_tracks ADD COLUMN duration INTEGER'); } catch {}
}

function startMusicServer(port) {
    const musicDir = music.MUSIC_DIR;
    if (!fs.existsSync(musicDir)) fs.mkdirSync(musicDir, { recursive: true });

    const server = http.createServer((req, res) => {
        const fileName = decodeURIComponent(req.url.replace(/^\//, '').replace(/\.\./g, ''));
        const filePath = path.join(musicDir, fileName);

        if (!filePath.startsWith(musicDir)) {
            res.writeHead(403);
            return res.end('Forbidden');
        }

        if (!fs.existsSync(filePath)) {
            res.writeHead(404);
            return res.end('Not found');
        }

        const stat = fs.statSync(filePath);
        res.writeHead(200, {
            'Content-Type': 'audio/ogg',
            'Content-Length': stat.size,
            'Accept-Ranges': 'bytes',
        });
        fs.createReadStream(filePath).pipe(res);
    });

    server.listen(port, '127.0.0.1', () => {
        console.log(`[Music] Serveur HTTP sur 127.0.0.1:${port}`);
    });
}

module.exports = { setup };
