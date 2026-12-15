const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const external = require('./external');

const execFileAsync = promisify(execFile);

const MUSIC_DIR = path.join(__dirname, '..', 'music');
const MUSIC_PORT = parseInt(process.env.MUSIC_PORT) || 8765;
const MAX_CACHE_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
const MAX_DURATION_SEC = 2 * 60 * 60;

const YTDLP_BASE_ARGS = ['--js-runtimes', 'node', '--remote-components', 'ejs:github'];

const downloads = new Map();

class TrackSkipError extends Error {
    constructor(message) {
        super(message);
        this.name = 'TrackSkipError';
    }
}

function formatDuration(sec) {
    if (sec === null || sec === undefined || isNaN(sec)) return '??:??';
    sec = Math.round(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function buildCacheKey(extractorKey, id) {
    const safeId = String(id).replace(/[^A-Za-z0-9_-]/g, '_');
    if (!extractorKey || extractorKey.toLowerCase() === 'youtube') return safeId;
    return `${extractorKey.toLowerCase().replace(/[^a-z0-9]/g, '')}-${safeId}`;
}

function checkTrack(info) {
    if (info.isLive) {
        return `\u{1F534} **${info.title}** est un live, impossible de le télécharger.`;
    }
    if (info.duration && info.duration > MAX_DURATION_SEC) {
        return `⏱️ **${info.title}** dure **${formatDuration(info.duration)}** (max ${formatDuration(MAX_DURATION_SEC)}), musique ignorée.`;
    }
    return null;
}

async function getTrackInfo(query) {
    if (external.isExternalUrl(query)) {
        try {
            const meta = await external.getTrack(query);
            return meta ? await findOnYoutube(meta) : null;
        }
        catch (e) {
            console.error('[External track]', e.message?.substring(0, 200));
            return null;
        }
    }

    const isUrl = /^https?:\/\//i.test(query);
    const target = isUrl ? query : `ytsearch1:${query}`;

    try {
        const { stdout } = await execFileAsync('yt-dlp', [
            ...YTDLP_BASE_ARGS,
            '--print', '%(.{id,title,uploader,duration,is_live,webpage_url,extractor_key})j',
            '--no-playlist',
            '--playlist-end', '1',
            '--no-warnings',
            target,
        ], { timeout: 30000, maxBuffer: 10 * 1024 * 1024 });

        const line = stdout.trim().split('\n').find(l => l.startsWith('{'));
        if (!line) return null;
        const d = JSON.parse(line);

        return {
            id:       d.id,
            key:      buildCacheKey(d.extractor_key, d.id),
            title:    d.title || 'Titre inconnu',
            author:   d.uploader || 'Inconnu',
            duration: typeof d.duration === 'number' ? Math.round(d.duration) : null,
            isLive:   d.is_live === true,
            url:      d.webpage_url || query,
        };
    }
    catch (e) {
        console.error('[yt-dlp info]', e.message?.substring(0, 200));
        return null;
    }
}

async function getPlaylistInfo(url, limit = 500) {
    if (external.isExternalUrl(url)) return external.getPlaylist(url, limit);

    const { stdout } = await execFileAsync('yt-dlp', [
        ...YTDLP_BASE_ARGS,
        '--flat-playlist',
        '--dump-single-json',
        '--playlist-end', String(limit),
        '--no-warnings',
        url,
    ], { timeout: 180000, maxBuffer: 100 * 1024 * 1024 });

    const data = JSON.parse(stdout);
    if (!Array.isArray(data.entries)) return null;

    const entries = data.entries
        .filter(e => e && (e.url || e.id))
        .map(e => {
            const isYoutube = (e.ie_key || '').toLowerCase() === 'youtube';
            return {
                id:       e.id || null,
                key:      e.id ? buildCacheKey(e.ie_key, e.id) : null,
                title:    e.title || null,
                author:   e.uploader || e.channel || null,
                duration: typeof e.duration === 'number' ? Math.round(e.duration) : null,
                isLive:   e.live_status === 'is_live',
                url:      isYoutube && e.id ? `https://www.youtube.com/watch?v=${e.id}` : (e.url || e.webpage_url),
                unavailable: ['[Private video]', '[Deleted video]'].includes(e.title),
            };
        });

    return { title: data.title || 'Playlist importée', entries };
}

async function searchTracks(query, limit = 12) {
    const data = await getPlaylistInfo(`ytsearch${limit}:${query}`, limit);
    return data ? data.entries : [];
}

async function findOnYoutube({ title, author, duration }) {
    const artist = (author || '').split(',')[0].trim();
    const query = artist ? `${artist} - ${title}` : title;
    const results = (await searchTracks(query, 5)).filter(r => !r.unavailable && !r.isLive);
    if (results.length === 0) return null;

    let best = results[0];
    if (duration) {
        const gap = r => (r.duration ? Math.abs(r.duration - duration) : Infinity);
        const closest = results.reduce((a, b) => (gap(b) < gap(a) ? b : a));
        if (gap(best) > 15 && gap(closest) < gap(best)) best = closest;
    }
    return best;
}

async function ensureDownloaded(info) {
    const reason = checkTrack(info);
    if (reason) throw new TrackSkipError(reason);

    const filePath = path.join(MUSIC_DIR, `${info.key}.opus`);
    if (fs.existsSync(filePath)) {
        console.log(`[Music] Cache hit: ${info.key}.opus`);
        return filePath;
    }

    if (!downloads.has(info.key)) {
        const job = downloadAudio(info).finally(() => downloads.delete(info.key));
        downloads.set(info.key, job);
    }
    await downloads.get(info.key);

    if (!fs.existsSync(filePath)) {
        throw new TrackSkipError(`❌ Échec du téléchargement de **${info.title}**.`);
    }
    return filePath;
}

async function downloadAudio(info) {
    if (!fs.existsSync(MUSIC_DIR)) fs.mkdirSync(MUSIC_DIR, { recursive: true });
    const template = path.join(MUSIC_DIR, `${info.key}.%(ext)s`);

    const { stdout } = await execFileAsync('yt-dlp', [
        ...YTDLP_BASE_ARGS,
        '-x',
        '--audio-format', 'opus',
        '--audio-quality', '0',
        '-o', template,
        '--no-playlist',
        '--match-filter', `!is_live & duration <=? ${MAX_DURATION_SEC}`,
        info.url,
    ], { timeout: 300000, maxBuffer: 10 * 1024 * 1024 });

    if (/does not pass filter/i.test(stdout)) {
        throw new TrackSkipError(`⏱️ **${info.title}** dépasse ${formatDuration(MAX_DURATION_SEC)} (ou est un live), musique ignorée.`);
    }
    console.log(`[yt-dlp] Téléchargé: ${info.key}.opus`);
}

async function getOrCreatePlayer(client, { guildId, textId, voiceId }) {
    const kazagumo = client.kazagumo;
    if (!kazagumo || !kazagumo.shoukaku.nodes.size) {
        throw new TrackSkipError('❌ Lavalink non disponible.');
    }

    let player = kazagumo.players.get(guildId);
    if (!player) {
        player = await kazagumo.createPlayer({
            guildId,
            textId,
            voiceId,
            volume: 80,
            deaf: true,
        });
        return player;
    }

    const currentId = client.guilds.cache.get(guildId)?.members.me?.voice?.channelId ?? player.voiceId;
    if (currentId !== voiceId) {
        if (player.playing || player.paused || player.queue.current || player.queue.length) {
            throw new TrackSkipError(`❌ Je joue déjà dans <#${currentId}>. Rejoins ce salon ou fais /stop.`);
        }
        player.setVoiceChannel(voiceId);
    }
    return player;
}

async function enqueueTrack(client, player, info, requester, options = {}) {
    const fileUrl = `http://127.0.0.1:${MUSIC_PORT}/${encodeURIComponent(info.key)}.opus`;
    const result = await client.kazagumo.search(fileUrl, { requester });

    if (!result?.tracks?.length) {
        throw new TrackSkipError(`❌ Lavalink n'a pas pu charger **${info.title}**.`);
    }

    const track = result.tracks[0];
    track.title = info.title;
    track.author = info.author;
    track.sourceUrl = info.url;
    track.sourceDuration = info.duration;
    track.webId = crypto.randomUUID();

    if (options.next) player.queue.unshift(track);
    else player.queue.add(track);
    if (!player.playing && !player.paused) await player.play();
    return track;
}

function cleanCache() {
    try {
        if (!fs.existsSync(MUSIC_DIR)) return;

        let files = fs.readdirSync(MUSIC_DIR)
            .filter(f => f.endsWith('.opus'))
            .map(f => {
                const fp = path.join(MUSIC_DIR, f);
                const stat = fs.statSync(fp);
                return { name: f, path: fp, size: stat.size, atime: stat.atimeMs };
            });

        const now = Date.now();

        for (const f of files) {
            if (now - f.atime > MAX_AGE_MS) {
                fs.unlinkSync(f.path);
                console.log(`[Cache] Supprimé (âge): ${f.name}`);
            }
        }

        files = files.filter(f => fs.existsSync(f.path));
        let totalSize = files.reduce((s, f) => s + f.size, 0);

        if (totalSize > MAX_CACHE_BYTES) {
            files.sort((a, b) => b.size - a.size);
            for (const f of files) {
                if (totalSize <= MAX_CACHE_BYTES * 0.85) break;
                if (fs.existsSync(f.path)) {
                    fs.unlinkSync(f.path);
                    totalSize -= f.size;
                    console.log(`[Cache] Supprimé (taille): ${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)`);
                }
            }
        }
    }
    catch (e) {
        console.error('[Cache Error]', e.message);
    }
}

module.exports = {
    MUSIC_DIR,
    MUSIC_PORT,
    MAX_DURATION_SEC,
    TrackSkipError,
    formatDuration,
    checkTrack,
    getTrackInfo,
    getPlaylistInfo,
    findOnYoutube,
    searchTracks,
    ensureDownloaded,
    getOrCreatePlayer,
    enqueueTrack,
    cleanCache,
};
