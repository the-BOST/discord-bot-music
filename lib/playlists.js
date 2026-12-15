const crypto = require('crypto');
const music = require('./music');
const external = require('./external');

const MAX_TRACKS = 500;
const MAX_PLAYLISTS = 3;

function findPlaylist(db, userId, value) {
    return db.prepare('SELECT * FROM playlists WHERE ownerId = ? AND (id = ? OR lower(name) = lower(?))')
        .get(userId, value, value.trim());
}

function findPlaylistByName(db, userId, name) {
    return db.prepare('SELECT * FROM playlists WHERE ownerId = ? AND lower(name) = lower(?)').get(userId, name.trim());
}

function getPlaylistById(db, id) {
    return db.prepare('SELECT * FROM playlists WHERE id = ?').get(id);
}

function createPlaylist(db, userId, name, visibility = 'private') {
    let id;
    do {
        id = crypto.randomBytes(4).toString('hex').toUpperCase();
    } while (db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(id));

    const createdAt = Date.now();
    db.prepare('INSERT INTO playlists (id, name, ownerId, createdAt, visibility) VALUES (?, ?, ?, ?, ?)').run(id, name.trim(), userId, createdAt, visibility);
    return { id, name: name.trim(), ownerId: userId, createdAt, visibility };
}

function renamePlaylist(db, id, name) {
    db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(name.trim(), id);
}

function deletePlaylist(db, id) {
    db.transaction(() => {
        db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(id);
        db.prepare('DELETE FROM playlist_shares WHERE playlist_id = ?').run(id);
        db.prepare('DELETE FROM playlists WHERE id = ?').run(id);
    })();
}

function countPlaylists(db, userId) {
    return db.prepare("SELECT COUNT(*) AS c FROM playlists WHERE ownerId = ? AND COALESCE(visibility, 'private') != 'public'").get(userId).c;
}

function listPlaylists(db, userId = null, { includeShared = false } = {}) {
    if (!userId) {
        return db.prepare(`
            SELECT p.id, p.name, p.ownerId, p.createdAt, p.visibility,
                   COUNT(t.id) AS count, COALESCE(SUM(t.duration), 0) AS total
            FROM playlists p LEFT JOIN playlist_tracks t ON t.playlist_id = p.id
            GROUP BY p.id ORDER BY p.createdAt
        `).all();
    }
    if (!includeShared) {
        return db.prepare(`
            SELECT p.id, p.name, p.ownerId, p.createdAt, p.visibility,
                   COUNT(t.id) AS count, COALESCE(SUM(t.duration), 0) AS total
            FROM playlists p LEFT JOIN playlist_tracks t ON t.playlist_id = p.id
            WHERE p.ownerId = ?
            GROUP BY p.id ORDER BY p.createdAt
        `).all(userId);
    }
    return db.prepare(`
        SELECT p.id, p.name, p.ownerId, p.createdAt, p.visibility,
               COUNT(t.id) AS count, COALESCE(SUM(t.duration), 0) AS total
        FROM playlists p LEFT JOIN playlist_tracks t ON t.playlist_id = p.id
        WHERE p.ownerId = ?
           OR p.id IN (SELECT playlist_id FROM playlist_shares WHERE userId = ?)
           OR p.visibility = 'public'
        GROUP BY p.id ORDER BY p.createdAt
    `).all(userId, userId);
}

function getTracks(db, playlistId) {
    return db.prepare('SELECT * FROM playlist_tracks WHERE playlist_id = ? ORDER BY id').all(playlistId);
}

function countTracks(db, playlistId) {
    return db.prepare('SELECT COUNT(*) AS c FROM playlist_tracks WHERE playlist_id = ?').get(playlistId).c;
}

function deleteTrack(db, playlistId, trackId) {
    return db.prepare('DELETE FROM playlist_tracks WHERE id = ? AND playlist_id = ?').run(trackId, playlistId).changes > 0;
}

function trackExists(db, playlistId, info) {
    if (db.prepare('SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND (trackUrl = ? OR (trackKey IS NOT NULL AND trackKey = ?))')
        .get(playlistId, info.url, info.key ?? null)) return true;
    return !!(info.external && db.prepare('SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND trackTitle = ? AND trackAuthor = ?')
        .get(playlistId, info.title, info.author));
}

function insertTrack(db, playlistId, info) {
    return db.prepare(`INSERT INTO playlist_tracks (playlist_id, trackUrl, trackTitle, trackKey, trackAuthor, duration, addedAt)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(playlistId, info.url, info.title, info.key ?? null, info.author ?? null, info.duration ?? null, Date.now());
}

function importEntries(db, playlistId, entries) {
    let room = MAX_TRACKS - countTracks(db, playlistId);
    const result = { imported: 0, duplicates: 0, overflow: 0, skipped: [] };

    db.transaction(() => {
        for (const entry of entries) {
            entry.title = entry.title || entry.url;
            if (entry.unavailable) {
                result.skipped.push(`\u{1F512} **${entry.title}** : vidéo privée ou supprimée.`);
                continue;
            }
            const reason = music.checkTrack(entry);
            if (reason) {
                result.skipped.push(reason);
                continue;
            }
            if (trackExists(db, playlistId, entry)) {
                result.duplicates++;
                continue;
            }
            if (room <= 0) {
                result.overflow++;
                continue;
            }
            insertTrack(db, playlistId, entry);
            result.imported++;
            room--;
        }
    })();

    return result;
}

const busyGuilds = new Set();
const busyPlaylists = new Set();

function shuffle(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

function truncate(text, max) {
    if (!text) return '';
    return text.length > max ? text.substring(0, max - 1) + '…' : text;
}

async function resolveRow(db, row) {
    if (row.trackKey && row.duration !== null) {
        return {
            key: row.trackKey,
            title: row.trackTitle || row.trackUrl,
            author: row.trackAuthor || 'Inconnu',
            duration: row.duration,
            isLive: false,
            url: row.trackUrl,
        };
    }

    if (external.isExternalUrl(row.trackUrl)) {
        const found = await music.findOnYoutube({ title: row.trackTitle, author: row.trackAuthor, duration: row.duration });
        if (!found) return null;
        db.prepare('UPDATE playlist_tracks SET trackUrl = ?, trackKey = ?, duration = COALESCE(?, duration) WHERE id = ?')
            .run(found.url, found.key, found.duration, row.id);
        return { ...found, title: row.trackTitle || found.title, author: row.trackAuthor || found.author };
    }

    const info = await music.getTrackInfo(row.trackUrl.startsWith('http') ? row.trackUrl : row.trackTitle);
    if (!info) return null;

    db.prepare('UPDATE playlist_tracks SET trackKey = ?, trackAuthor = ?, duration = ?, trackTitle = COALESCE(trackTitle, ?) WHERE id = ?')
        .run(info.key, info.author, info.duration, info.title, row.id);
    if (row.trackTitle) info.title = row.trackTitle;
    return info;
}

async function processRows(db, rows, { onReady, shouldStop, onProgress }) {
    const state = { done: 0, total: rows.length, ok: 0, skipped: [], aborted: false };

    for (const row of rows) {
        if (shouldStop && shouldStop()) {
            state.aborted = true;
            break;
        }

        const label = row.trackTitle || row.trackUrl;
        try {
            const info = await resolveRow(db, row);
            if (!info) throw new music.TrackSkipError(`❌ **${truncate(label, 80)}** : introuvable.`);

            await music.ensureDownloaded(info);
            if (shouldStop && shouldStop()) {
                state.aborted = true;
                break;
            }
            await onReady(info);
            state.ok++;
        }
        catch (e) {
            if (e instanceof music.TrackSkipError) {
                state.skipped.push(e.message);
            }
            else {
                console.error('[PL Track Error]', label, e.message?.substring(0, 200));
                state.skipped.push(`❌ **${truncate(label, 80)}** : erreur de téléchargement.`);
            }
        }
        state.done++;
        if (onProgress) await onProgress(state);
    }

    music.cleanCache();
    return state;
}

function findAccessiblePlaylist(db, userId, value, minLevel = 'view') {
    const own = db.prepare('SELECT * FROM playlists WHERE ownerId = ? AND (id = ? OR lower(name) = lower(?))')
        .get(userId, value, value.trim());
    if (own) return own;
    if (minLevel === 'owner') return null;

    const levelOrder = { view: 1, play: 2, edit: 3 };
    const minNum = levelOrder[minLevel] || 1;
    const allowed = Object.entries(levelOrder).filter(([, v]) => v >= minNum).map(([k]) => k);

    const shared = db.prepare(`
        SELECT p.* FROM playlists p
        JOIN playlist_shares s ON s.playlist_id = p.id
        WHERE s.userId = ? AND s.level IN (${allowed.map(() => '?').join(',')})
        AND (p.id = ? OR lower(p.name) = lower(?))
    `).get(userId, ...allowed, value, value.trim());
    if (shared) return shared;

    if (minNum <= levelOrder.play) {
        return db.prepare("SELECT * FROM playlists WHERE visibility = 'public' AND ownerId != ? AND (id = ? OR lower(name) = lower(?))")
            .get(userId, value, value.trim()) || null;
    }
    return null;
}

function sharePlaylist(db, playlistId, userId, level) {
    db.prepare('INSERT INTO playlist_shares (playlist_id, userId, level) VALUES (?, ?, ?) ON CONFLICT(playlist_id, userId) DO UPDATE SET level = excluded.level')
        .run(playlistId, userId, level);
}

function unsharePlaylist(db, playlistId, userId) {
    db.prepare('DELETE FROM playlist_shares WHERE playlist_id = ? AND userId = ?').run(playlistId, userId);
}

function setVisibility(db, playlistId, visibility) {
    db.prepare('UPDATE playlists SET visibility = ? WHERE id = ?').run(visibility, playlistId);
}

function getAccessLevel(db, playlistId, userId) {
    const pl = getPlaylistById(db, playlistId);
    if (!pl) return null;
    if (pl.ownerId === userId) return 'owner';
    const share = db.prepare('SELECT level FROM playlist_shares WHERE playlist_id = ? AND userId = ?').get(playlistId, userId);
    if (share) return share.level;
    if (pl.visibility === 'public') return 'play';
    return null;
}

function listShares(db, playlistId) {
    return db.prepare('SELECT userId, level FROM playlist_shares WHERE playlist_id = ?').all(playlistId);
}

module.exports = {
    busyGuilds,
    busyPlaylists,
    shuffle,
    resolveRow,
    processRows,
    MAX_TRACKS,
    MAX_PLAYLISTS,
    findPlaylist,
    findPlaylistByName,
    findAccessiblePlaylist,
    getPlaylistById,
    createPlaylist,
    renamePlaylist,
    deletePlaylist,
    countPlaylists,
    listPlaylists,
    getTracks,
    countTracks,
    deleteTrack,
    trackExists,
    insertTrack,
    importEntries,
    sharePlaylist,
    unsharePlaylist,
    setVisibility,
    getAccessLevel,
    listShares,
};
