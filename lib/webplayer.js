// ============================================================
// 🎧 LECTEUR DU PANEL WEB
// Contrôle de la musique, uniquement dans le salon vocal configuré
// (options.webPanel.voiceChannelId ou WEBPANEL_VOICE_CHANNEL_ID dans .env)
// ============================================================
const crypto = require('crypto');
const music = require('./music');
const playlists = require('./playlists');

const DEFAULT_VOICE_CHANNEL = null;
const MAX_HISTORY = 30;

// Chargement d'une playlist lancée depuis le web (affiché dans le panel)
let loading = null;

// Erreur renvoyée telle quelle au navigateur
function fail(status, message) {
    return Object.assign(new Error(message), { status });
}

function getVoiceChannelId(client) {
    return client.config.webPanel?.voiceChannelId || DEFAULT_VOICE_CHANNEL;
}

async function getVoiceChannel(client) {
    const id = getVoiceChannelId(client);
    return client.channels.cache.get(id) || await client.channels.fetch(id).catch(() => null);
}

// Player du salon surveillé. Si le bot joue dans un AUTRE salon du serveur, on n'y touche pas.
async function getPlayer(client) {
    const channel = await getVoiceChannel(client);
    if (!channel) return { channel: null, player: null, otherVoiceId: null };
    const player = client.kazagumo?.players.get(channel.guild.id) || null;
    if (player && player.voiceId !== channel.id) return { channel, player: null, otherVoiceId: player.voiceId };
    return { channel, player, otherVoiceId: null };
}

async function requirePlayer(client) {
    const { player } = await getPlayer(client);
    if (!player) throw fail(409, 'Le bot n\'est pas dans le salon vocal.');
    return player;
}

// Récupère le player du salon, ou fait rejoindre le bot
async function ensurePlayer(client) {
    const { channel, player, otherVoiceId } = await getPlayer(client);
    if (!channel) throw fail(404, `Salon vocal ${getVoiceChannelId(client)} introuvable.`);
    if (otherVoiceId) {
        const other = client.channels.cache.get(otherVoiceId);
        throw fail(409, `Le bot est déjà dans un autre salon (${other ? other.name : otherVoiceId}) sur ce serveur.`);
    }
    if (player) return player;
    try {
        return await music.getOrCreatePlayer(client, { guildId: channel.guild.id, textId: channel.id, voiceId: channel.id });
    }
    catch (e) {
        throw fail(503, e instanceof music.TrackSkipError ? e.message.replace(/\*\*/g, '') : 'Impossible de rejoindre le salon vocal.');
    }
}

async function getOwnerUser(client) {
    return client.users.cache.get(client.config.ownerId) || client.users.fetch(client.config.ownerId).catch(() => null);
}

// ─── Position de lecture ──────────────────────────────────────────────────────
// Lavalink n'envoie la position que toutes les ~5s : on l'extrapole avec l'horloge
function setPosition(player, position) {
    player.data.set('posAt', { position, time: Date.now() });
}

function trackLength(track) {
    if (!track) return null;
    if (track.length && !track.isStream) return track.length;
    return track.sourceDuration ? track.sourceDuration * 1000 : null;
}

function estimatePosition(player) {
    const p = player.data.get('posAt') || { position: player.position || 0, time: Date.now() };
    let pos = p.position;
    if (player.playing && !player.paused) pos += Date.now() - p.time;
    const len = trackLength(player.queue.current);
    return Math.max(0, len ? Math.min(pos, len) : pos);
}

// ─── Sérialisation pour le navigateur ─────────────────────────────────────────
function ensureWebId(track) {
    if (!track.webId) track.webId = crypto.randomUUID();
    return track.webId;
}

function serializeTrack(track) {
    if (!track) return null;
    return {
        id: ensureWebId(track),
        title: track.title,
        author: track.author,
        duration: trackLength(track),
        url: track.sourceUrl || null,
        seekable: !!track.isSeekable && !track.isStream,
        requester: track.requester?.globalName || track.requester?.username || null,
    };
}

async function getState(client) {
    const { channel, player, otherVoiceId } = await getPlayer(client);

    const state = {
        channel: channel ? {
            id: channel.id,
            name: channel.name,
            guild: channel.guild.name,
            members: [...channel.members.values()]
                .filter(m => !m.user.bot)
                .map(m => ({ id: m.id, name: m.displayName, avatar: m.displayAvatarURL({ size: 64 }) })),
        } : null,
        connected: !!player,
        otherChannel: otherVoiceId ? (client.channels.cache.get(otherVoiceId)?.name || otherVoiceId) : null,
        loading,
        current: null,
        queue: [],
        history: [],
    };
    if (!player) return state;

    return {
        ...state,
        current: serializeTrack(player.queue.current),
        position: player.queue.current ? estimatePosition(player) : 0,
        paused: !!player.paused,
        playing: !!player.playing,
        loop: player.loop || 'none',
        volume: player.volume,
        queue: [...player.queue].map(serializeTrack),
        history: (player.queue.previous || []).slice(0, MAX_HISTORY).map(serializeTrack),
    };
}

// ─── Contrôles ────────────────────────────────────────────────────────────────
async function setPaused(client, paused) {
    const player = await requirePlayer(client);
    if (!player.queue.current) throw fail(409, 'Rien en cours de lecture.');
    const pos = estimatePosition(player);
    await player.pause(!!paused);
    setPosition(player, pos);
}

async function next(client) {
    const player = await requirePlayer(client);
    if (!player.queue.current) throw fail(409, 'Rien à passer.');
    player.skip();
}

// Précédent : revient au début si on a passé 5s, sinon rejoue la musique d'avant
async function previous(client) {
    const player = await requirePlayer(client);
    const current = player.queue.current;
    if (current && current.isSeekable && estimatePosition(player) > 5000) {
        await player.seek(0);
        setPosition(player, 0);
        return;
    }
    const history = player.queue.previous || [];
    if (history.length === 0) throw fail(409, 'Aucune musique précédente.');
    const prev = history.shift();
    // play() remet automatiquement la musique actuelle en tête de file
    await player.play(prev);
}

async function seek(client, position) {
    const player = await requirePlayer(client);
    const current = player.queue.current;
    if (!current) throw fail(409, 'Rien en cours de lecture.');
    if (!current.isSeekable || current.isStream) throw fail(400, 'Impossible de se déplacer dans cette piste.');
    const pos = Math.max(0, Math.round(Number(position) || 0));
    await player.seek(pos);
    setPosition(player, pos);
}

async function setLoop(client, mode) {
    if (!['none', 'track', 'queue'].includes(mode)) throw fail(400, 'Mode de boucle invalide.');
    const player = await requirePlayer(client);
    player.setLoop(mode);
    // Annule un éventuel "/loop nombre:X" en cours
    player.data.delete('loopCount');
    player.data.delete('currentLoopCount');
}

async function setVolume(client, volume) {
    const player = await requirePlayer(client);
    const v = Math.max(0, Math.min(150, Math.round(Number(volume))));
    if (isNaN(v)) throw fail(400, 'Volume invalide.');
    await player.setVolume(v);
}

async function shuffleQueue(client) {
    const player = await requirePlayer(client);
    player.queue.shuffle();
}

async function clearQueue(client) {
    const player = await requirePlayer(client);
    player.queue.clear();
}

function findQueueIndex(player, id) {
    const index = player.queue.findIndex(t => t.webId === id);
    if (index === -1) throw fail(404, 'Titre introuvable dans la file (elle a peut-être changé).');
    return index;
}

async function queueMove(client, id, to) {
    const player = await requirePlayer(client);
    const from = findQueueIndex(player, id);
    const [track] = player.queue.splice(from, 1);
    const target = Math.max(0, Math.min(player.queue.length, Math.round(Number(to) || 0)));
    player.queue.splice(target, 0, track);
}

async function queueRemove(client, id) {
    const player = await requirePlayer(client);
    player.queue.splice(findQueueIndex(player, id), 1);
}

// Joue tout de suite un titre (de la file ou de l'historique)
async function playNow(client, id) {
    const player = await requirePlayer(client);
    let track;
    const qIndex = player.queue.findIndex(t => t.webId === id);
    if (qIndex !== -1) {
        [track] = player.queue.splice(qIndex, 1);
    }
    else {
        const history = player.queue.previous || [];
        const hIndex = history.findIndex(t => t.webId === id);
        if (hIndex === -1) throw fail(404, 'Titre introuvable.');
        [track] = history.splice(hIndex, 1);
    }
    // La musique actuelle part dans l'historique
    const current = player.queue.current;
    if (current) player.queue.previous = [current, ...(player.queue.previous || [])];
    await player.play(track, { replaceCurrent: true });
}

// ─── Ajout d'un titre dans la file ────────────────────────────────────────────
// source : { trackId } (titre d'une playlist de la base) ou { url } (résultat de recherche)
// mode : 'now' (joue tout de suite), 'next' (à suivre) ou 'end' (fin de file)
async function addTrack(client, { trackId, url }, mode) {
    if (!['now', 'next', 'end'].includes(mode)) throw fail(400, 'Mode d\'ajout invalide.');

    let row = null;
    if (trackId) {
        row = client.db.prepare('SELECT * FROM playlist_tracks WHERE id = ?').get(Number(trackId));
        if (!row) throw fail(404, 'Titre introuvable.');
    }
    else if (!/^https?:\/\//i.test(String(url || ''))) {
        throw fail(400, 'Lien de musique invalide.');
    }

    const player = await ensurePlayer(client);
    const requester = await getOwnerUser(client);
    const enqueue = async (info) => {
        const playingSomething = !!player.queue.current;
        await music.enqueueTrack(client, player, info, requester, { next: mode !== 'end' });
        if (mode === 'now' && playingSomething) player.skip();
    };

    if (row) {
        const result = await playlists.processRows(client.db, [row], { onReady: enqueue });
        return { added: result.ok, skipped: result.skipped.map(s => s.replace(/\*\*/g, '')) };
    }

    // Résultat de recherche : infos fraîches + limite de 2h, puis téléchargement
    const info = await music.getTrackInfo(url);
    if (!info) throw fail(404, 'Musique introuvable.');
    try {
        await music.ensureDownloaded(info);
    }
    catch (e) {
        if (e instanceof music.TrackSkipError) return { added: 0, skipped: [e.message.replace(/\*\*/g, '')] };
        console.error('[WebPlayer Add]', e.message?.substring(0, 200));
        return { added: 0, skipped: [`Erreur de téléchargement : ${info.title}`] };
    }
    await enqueue(info);
    music.cleanCache();
    return { added: 1, skipped: [], title: info.title };
}

// Lance une playlist entière en aléatoire (remplace la file actuelle), chargement en arrière-plan
async function launchPlaylist(client, playlistId) {
    const playlist = playlists.getPlaylistById(client.db, playlistId);
    if (!playlist) throw fail(404, 'Playlist introuvable.');
    const rows = playlists.getTracks(client.db, playlist.id);
    if (rows.length === 0) throw fail(400, 'Cette playlist est vide.');

    const channel = await getVoiceChannel(client);
    if (channel && playlists.busyGuilds.has(channel.guild.id)) throw fail(409, 'Une playlist est déjà en cours de chargement.');

    const player = await ensurePlayer(client);
    const requester = await getOwnerUser(client);
    const guildId = player.guildId;

    // Toujours en aléatoire
    playlists.shuffle(rows);
    player.queue.clear();
    let first = true;

    loading = { playlistId: playlist.id, name: playlist.name, done: 0, total: rows.length, ok: 0, skipped: [], finished: false };
    playlists.busyGuilds.add(guildId);
    playlists.busyPlaylists.add(playlist.id);

    playlists.processRows(client.db, rows, {
        shouldStop: () => client.kazagumo.players.get(guildId) !== player,
        onReady: async (info) => {
            const playingSomething = !!player.queue.current;
            await music.enqueueTrack(client, player, info, requester, { next: first });
            // Le premier titre prêt remplace la musique en cours
            if (first && playingSomething) player.skip();
            first = false;
        },
        onProgress: (s) => {
            loading = { ...loading, done: s.done, ok: s.ok, skipped: s.skipped.map(x => x.replace(/\*\*/g, '')) };
        },
    })
        .catch(e => console.error('[WebPlayer Launch]', e))
        .finally(() => {
            playlists.busyGuilds.delete(guildId);
            playlists.busyPlaylists.delete(playlist.id);
            if (loading) loading.finished = true;
            const done = loading;
            // Le résumé reste affiché 20s dans le panel
            setTimeout(() => { if (loading === done) loading = null; }, 20000);
        });

    return { started: true, total: rows.length };
}

// ─── Écoute des événements Lavalink (position de lecture) ────────────────────
function attach(client) {
    const kazagumo = client.kazagumo;
    kazagumo.on('playerUpdate', (player, data) => {
        if (typeof data?.state?.position === 'number') setPosition(player, data.state.position);
    });
    kazagumo.on('playerStart', (player, track) => {
        setPosition(player, 0);
        if (track) ensureWebId(track);
    });
}

module.exports = {
    fail,
    attach,
    getState,
    getPlayer,
    ensurePlayer,
    getOwnerUser,
    getVoiceChannelId,
    estimatePosition,
    setPosition,
    setPaused,
    next,
    previous,
    seek,
    setLoop,
    setVolume,
    shuffleQueue,
    clearQueue,
    queueMove,
    queueRemove,
    playNow,
    addTrack,
    launchPlaylist,
};
