const crypto = require('crypto');
const music = require('./music');
const playlists = require('./playlists');

const DEFAULT_VOICE_CHANNEL = null;
const MAX_HISTORY = 30;

let loading = null;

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

async function getPlayer(client) {
    const channel = await getVoiceChannel(client);
    if (!channel) return { channel: null, player: null, otherVoiceId: null };
    const player = client.player?.players.get(channel.guild.id) || null;
    if (player && player.voiceId !== channel.id) return { channel, player: null, otherVoiceId: player.voiceId };
    return { channel, player, otherVoiceId: null };
}

async function requirePlayer(client) {
    const { player } = await getPlayer(client);
    if (!player) throw fail(409, 'Le bot n\'est pas dans le salon vocal.');
    return player;
}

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

function trackLength(track) {
    if (!track) return null;
    if (track.length && !track.isStream) return track.length;
    return track.sourceDuration ? track.sourceDuration * 1000 : null;
}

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
        position: player.queue.current ? player.position : 0,
        paused: !!player.paused,
        playing: !!player.playing,
        loop: player.loop || 'none',
        volume: player.volume,
        queue: [...player.queue].map(serializeTrack),
        history: (player.queue.previous || []).slice(0, MAX_HISTORY).map(serializeTrack),
    };
}

async function setPaused(client, paused) {
    const player = await requirePlayer(client);
    if (!player.queue.current) throw fail(409, 'Rien en cours de lecture.');
    player.pause(!!paused);
}

async function next(client) {
    const player = await requirePlayer(client);
    if (!player.queue.current) throw fail(409, 'Rien à passer.');
    player.skip();
}

async function previous(client) {
    const player = await requirePlayer(client);
    const current = player.queue.current;
    if (current && player.position > 5000) {
        player.seek(0);
        return;
    }
    const history = player.queue.previous;
    if (history.length === 0) throw fail(409, 'Aucune musique précédente.');
    const prev = history.shift();
    player.play(prev);
}

async function seek(client, position) {
    const player = await requirePlayer(client);
    const current = player.queue.current;
    if (!current) throw fail(409, 'Rien en cours de lecture.');
    if (!current.isSeekable || current.isStream) throw fail(400, 'Impossible de se déplacer dans cette piste.');
    const pos = Math.max(0, Math.round(Number(position) || 0));
    player.seek(pos);
}

async function setLoop(client, mode) {
    if (!['none', 'track', 'queue'].includes(mode)) throw fail(400, 'Mode de boucle invalide.');
    const player = await requirePlayer(client);
    player.setLoop(mode);
    player.data.delete('loopCount');
    player.data.delete('currentLoopCount');
}

async function setVolume(client, volume) {
    const player = await requirePlayer(client);
    const v = Math.max(0, Math.min(150, Math.round(Number(volume))));
    if (isNaN(v)) throw fail(400, 'Volume invalide.');
    player.setVolume(v);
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
    const current = player.queue.current;
    if (current) player.queue.previous = [current, ...(player.queue.previous || [])];
    player.play(track, { replaceCurrent: true });
}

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
        music.enqueueTrack(client, player, info, requester, { next: mode !== 'end' });
        if (mode === 'now' && playingSomething) player.skip();
    };

    if (row) {
        const result = await playlists.processRows(client.db, [row], { onReady: enqueue });
        return { added: result.ok, skipped: result.skipped.map(s => s.replace(/\*\*/g, '')) };
    }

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

    playlists.shuffle(rows);
    player.queue.clear();
    let first = true;

    loading = { playlistId: playlist.id, name: playlist.name, done: 0, total: rows.length, ok: 0, skipped: [], finished: false };
    playlists.busyGuilds.add(guildId);
    playlists.busyPlaylists.add(playlist.id);

    playlists.processRows(client.db, rows, {
        shouldStop: () => client.player.players.get(guildId) !== player,
        onReady: async (info) => {
            const playingSomething = !!player.queue.current;
            music.enqueueTrack(client, player, info, requester, { next: first });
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
            setTimeout(() => { if (loading === done) loading = null; }, 20000);
        });

    return { started: true, total: rows.length };
}

function attach() {}

module.exports = {
    fail,
    attach,
    getState,
    getPlayer,
    ensurePlayer,
    getOwnerUser,
    getVoiceChannelId,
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
