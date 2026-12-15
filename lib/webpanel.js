// ============================================================
// 🌐 PANEL WEB DES PLAYLISTS (réservé à l'owner du bot)
// Pas de login : l'accès se fait par une URL secrète (/<token>/)
// donnée uniquement par la commande /adminpanel.
// ============================================================
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const music = require('./music');
const playlists = require('./playlists');
const external = require('./external');
const webplayer = require('./webplayer');

const DEFAULT_PORT = 3080;
const MAX_BODY = 64 * 1024;
const PAGE_PATH = path.join(__dirname, 'webpanel.html');

// ─── Token secret (stocké dans la DB, table settings) ────────────────────────
function ensureSettingsTable(db) {
    db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
}

function getToken(db, regenerate = false) {
    ensureSettingsTable(db);
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('webPanelToken');
    if (row && !regenerate) return row.value;

    const token = crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('webPanelToken', token);
    return token;
}

function getPort(client) {
    return client.config.webPanel?.port || DEFAULT_PORT;
}

// ─── Adresses HTTP du panel (réseau local, Tailscale, ou URL forcée dans config.json) ─
function getPanelUrls(client) {
    const token = getToken(client.db);
    const port = getPort(client);

    if (client.config.webPanel?.publicUrl) {
        return [{ label: 'Adresse', url: `${client.config.webPanel.publicUrl.replace(/\/$/, '')}/${token}/` }];
    }

    const urls = [];
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
        for (const a of addrs || []) {
            if (a.family !== 'IPv4' || a.internal) continue;
            const label = name.startsWith('tailscale') ? 'Tailscale' : `Réseau local (${name})`;
            urls.push({ label, url: `http://${a.address}:${port}/${token}/` });
        }
    }
    if (urls.length === 0) urls.push({ label: 'Local', url: `http://127.0.0.1:${port}/${token}/` });
    return urls;
}

// ─── Helpers HTTP ─────────────────────────────────────────────────────────────
const SECURITY_HEADERS = {
    // Le token est dans l'URL : il ne doit jamais fuiter (miniatures YouTube, liens...)
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function notFound(res) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > MAX_BODY) {
                reject(new HttpError(413, 'Requête trop grosse.'));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => {
            if (chunks.length === 0) return resolve({});
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            }
            catch {
                reject(new HttpError(400, 'JSON invalide.'));
            }
        });
        req.on('error', reject);
    });
}

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function safeEqual(a, b) {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Les messages d'erreur du bot sont en markdown Discord : on retire les **
const plain = (msg) => msg.replace(/\*\*/g, '');

function isPlaylistUrl(url) {
    try {
        const u = new URL(url);
        if (/(^|\.)youtube\.com$/.test(u.hostname) || u.hostname === 'music.youtube.com') {
            return u.pathname === '/playlist' || (u.searchParams.has('list') && !u.searchParams.has('v'));
        }
        if (u.hostname.endsWith('soundcloud.com')) return u.pathname.includes('/sets/');
        // Deezer / Spotify : playlist, album ou lien court de partage
        if (external.isExternalUrl(url)) return !/\/track\//.test(u.pathname);
    }
    catch {
        return false;
    }
    return false;
}

function cleanName(name) {
    const n = String(name || '').trim().substring(0, 50);
    if (!n) throw new HttpError(400, 'Nom de playlist invalide.');
    return n;
}

// ─── Noms Discord des propriétaires (avec cache) ─────────────────────────────
async function resolveOwnerNames(client, ownerIds) {
    const names = {};
    for (const id of new Set(ownerIds)) {
        let user = client.users.cache.get(id);
        if (!user) user = await client.users.fetch(id).catch(() => null);
        names[id] = user ? (user.globalName || user.username) : id;
    }
    return names;
}

// ─── Ajout d'URLs (vidéos ou playlists entières) dans une playlist ───────────
async function addUrls(db, playlistId, inputs) {
    const result = { added: 0, duplicates: 0, skipped: [] };

    for (const input of inputs) {
        const value = String(input || '').trim();
        if (!value) continue;

        if (isPlaylistUrl(value)) {
            let data = null;
            try {
                data = await music.getPlaylistInfo(value, playlists.MAX_TRACKS);
            }
            catch (e) {
                console.error('[WebPanel Import]', e.message?.substring(0, 200));
            }
            if (!data || data.entries.length === 0) {
                result.skipped.push(`Playlist illisible (privée, vide ou lien invalide) : ${value}`);
                continue;
            }
            const r = playlists.importEntries(db, playlistId, data.entries);
            result.added += r.imported;
            result.duplicates += r.duplicates;
            result.skipped.push(...r.skipped.map(plain));
            if (r.overflow) result.skipped.push(`${r.overflow} titre(s) non ajouté(s) : maximum ${playlists.MAX_TRACKS} par playlist.`);
            continue;
        }

        const info = await music.getTrackInfo(value);
        if (!info) {
            result.skipped.push(`Introuvable : ${value}`);
            continue;
        }
        // Musique > 2h ou live : refusée
        const reason = music.checkTrack(info);
        if (reason) {
            result.skipped.push(plain(reason));
            continue;
        }
        if (playlists.trackExists(db, playlistId, info)) {
            result.duplicates++;
            continue;
        }
        if (playlists.countTracks(db, playlistId) >= playlists.MAX_TRACKS) {
            result.skipped.push(`Playlist pleine (${playlists.MAX_TRACKS} titres max) : ${info.title}`);
            continue;
        }
        playlists.insertTrack(db, playlistId, info);
        result.added++;
    }
    return result;
}

// ─── Routeur de l'API ─────────────────────────────────────────────────────────
async function handleApi(client, req, res, parts, searchParams) {
    const db = client.db;
    const method = req.method;
    const [resource, id, sub, subId] = parts;

    if (resource === 'player') return handlePlayerApi(client, req, res, parts.slice(1));

    // GET /api/search?q=... : recherche de musiques sur YouTube
    if (resource === 'search' && method === 'GET') {
        const query = String(searchParams.get('q') || '').trim();
        if (query.length < 2) throw new HttpError(400, 'Tape au moins 2 caractères.');
        if (query.length > 200) throw new HttpError(400, 'Recherche trop longue.');
        const results = await music.searchTracks(query);
        return send(res, 200, {
            query,
            results: results.map(r => ({ ...r, blocked: r.unavailable ? 'Vidéo indisponible' : (music.checkTrack(r) ? plain(music.checkTrack(r)) : null) })),
        });
    }

    if (resource !== 'playlists') throw new HttpError(404, 'Route inconnue.');

    // GET /api/playlists
    if (!id && method === 'GET') {
        const rows = playlists.listPlaylists(db);
        const names = await resolveOwnerNames(client, rows.map(r => r.ownerId));
        const coverStmt = db.prepare('SELECT trackUrl FROM playlist_tracks WHERE playlist_id = ? ORDER BY id LIMIT 4');
        return send(res, 200, {
            ownerId: client.config.ownerId,
            playlists: rows.map(r => ({
                ...r,
                ownerName: names[r.ownerId],
                covers: coverStmt.all(r.id).map(t => t.trackUrl),
            })),
        });
    }

    // POST /api/playlists { name, url? }
    if (!id && method === 'POST') {
        const body = await readJson(req);
        const url = String(body.url || '').trim();
        let name = body.name ? cleanName(body.name) : null;
        let data = null;

        if (url) {
            if (!isPlaylistUrl(url)) throw new HttpError(400, 'Ce lien n\'est pas une playlist (YouTube, SoundCloud, Deezer ou Spotify).');
            try {
                data = await music.getPlaylistInfo(url, playlists.MAX_TRACKS);
            }
            catch (e) {
                console.error('[WebPanel Create]', e.message?.substring(0, 200));
            }
            if (!data || data.entries.length === 0) throw new HttpError(400, 'Playlist illisible (privée, vide ou lien invalide).');
            name = name || cleanName(data.title);
        }
        if (!name) throw new HttpError(400, 'Donne un nom ou un lien de playlist YouTube.');

        const ownerId = client.config.ownerId;
        if (playlists.findPlaylistByName(db, ownerId, name)) throw new HttpError(409, `Une playlist « ${name} » existe déjà.`);

        const playlist = playlists.createPlaylist(db, ownerId, name);
        let result = null;
        if (data) {
            const r = playlists.importEntries(db, playlist.id, data.entries);
            result = { added: r.imported, duplicates: r.duplicates, skipped: r.skipped.map(plain) };
        }
        return send(res, 201, { playlist, result });
    }

    const playlist = playlists.getPlaylistById(db, id);
    if (!playlist) throw new HttpError(404, 'Playlist introuvable.');

    if (!sub) {
        // GET /api/playlists/:id
        if (method === 'GET') {
            const shares = playlists.listShares(db, playlist.id);
            const allIds = [playlist.ownerId, ...shares.map(s => s.userId)];
            const names = await resolveOwnerNames(client, allIds);
            return send(res, 200, {
                ...playlist,
                ownerName: names[playlist.ownerId],
                tracks: playlists.getTracks(db, playlist.id),
                shares: shares.map(s => ({ ...s, userName: names[s.userId] })),
            });
        }
        // PATCH /api/playlists/:id { name?, visibility? }
        if (method === 'PATCH') {
            const body = await readJson(req);
            if (body.name) {
                const name = cleanName(body.name);
                const existing = playlists.findPlaylistByName(db, playlist.ownerId, name);
                if (existing && existing.id !== playlist.id) throw new HttpError(409, `Une playlist « ${name} » existe déjà.`);
                playlists.renamePlaylist(db, playlist.id, name);
            }
            if (body.visibility && ['public', 'private'].includes(body.visibility)) {
                playlists.setVisibility(db, playlist.id, body.visibility);
            }
            return send(res, 200, { ok: true });
        }
        // DELETE /api/playlists/:id
        if (method === 'DELETE') {
            playlists.deletePlaylist(db, playlist.id);
            return send(res, 200, { ok: true });
        }
    }

    if (sub === 'shares') {
        // GET /api/playlists/:id/shares
        if (!subId && method === 'GET') {
            const shares = playlists.listShares(db, playlist.id);
            const names = await resolveOwnerNames(client, shares.map(s => s.userId));
            return send(res, 200, shares.map(s => ({ ...s, userName: names[s.userId] })));
        }
        // POST /api/playlists/:id/shares { userId, level }
        if (!subId && method === 'POST') {
            const body = await readJson(req);
            if (!body.userId || !['view', 'play', 'edit'].includes(body.level)) throw new HttpError(400, 'userId et level (view/play/edit) requis.');
            playlists.sharePlaylist(db, playlist.id, body.userId, body.level);
            return send(res, 200, { ok: true });
        }
        // DELETE /api/playlists/:id/shares/:userId
        if (subId && method === 'DELETE') {
            playlists.unsharePlaylist(db, playlist.id, subId);
            return send(res, 200, { ok: true });
        }
    }

    if (sub === 'tracks') {
        // POST /api/playlists/:id/tracks { urls: [...] }
        if (!subId && method === 'POST') {
            const body = await readJson(req);
            const urls = Array.isArray(body.urls) ? body.urls : [body.url];
            if (urls.length === 0 || urls.length > 50) throw new HttpError(400, 'Entre 1 et 50 liens à la fois.');
            return send(res, 200, await addUrls(db, playlist.id, urls));
        }
        // DELETE /api/playlists/:id/tracks/:trackId
        if (subId && method === 'DELETE') {
            if (!playlists.deleteTrack(db, playlist.id, Number(subId))) throw new HttpError(404, 'Titre introuvable.');
            return send(res, 200, { ok: true });
        }
    }

    throw new HttpError(405, 'Méthode non autorisée.');
}

// ─── API du lecteur (salon vocal surveillé) ──────────────────────────────────
async function handlePlayerApi(client, req, res, parts) {
    const [action, id, sub] = parts;
    const method = req.method;
    const ok = () => send(res, 200, { ok: true });

    if (!action && method === 'GET') {
        return send(res, 200, await webplayer.getState(client));
    }
    if (method !== 'POST' && !(action === 'queue' && method === 'DELETE')) throw new HttpError(405, 'Méthode non autorisée.');
    const body = method === 'POST' ? await readJson(req) : {};

    switch (action) {
        case 'pause': await webplayer.setPaused(client, body.paused); return ok();
        case 'next': await webplayer.next(client); return ok();
        case 'previous': await webplayer.previous(client); return ok();
        case 'seek': await webplayer.seek(client, body.position); return ok();
        case 'loop': await webplayer.setLoop(client, body.mode); return ok();
        case 'volume': await webplayer.setVolume(client, body.volume); return ok();
        case 'shuffle': await webplayer.shuffleQueue(client); return ok();
        case 'clear': await webplayer.clearQueue(client); return ok();
        // Titre de la file ou de l'historique joué tout de suite
        case 'play': await webplayer.playNow(client, id); return ok();
        // { trackId } (titre d'une playlist) ou { url } (résultat de recherche)
        case 'add': return send(res, 200, await webplayer.addTrack(client, body, body.mode));
        case 'launch': return send(res, 200, await webplayer.launchPlaylist(client, body.playlistId));
        case 'queue':
            if (method === 'DELETE') await webplayer.queueRemove(client, id);
            else if (sub === 'move') await webplayer.queueMove(client, id, body.to);
            else throw new HttpError(404, 'Route inconnue.');
            return ok();
    }
    throw new HttpError(404, 'Route inconnue.');
}

// ─── Démarrage du serveur ─────────────────────────────────────────────────────
function start(client) {
    const port = getPort(client);
    getToken(client.db);

    const server = http.createServer(async (req, res) => {
        try {
            const { pathname, searchParams } = new URL(req.url, 'http://localhost');
            const [tokenPart, ...rest] = pathname.split('/').filter(Boolean);

            // Mauvais token (ou aucun) : 404 neutre, on ne révèle rien
            if (!tokenPart || !safeEqual(tokenPart, getToken(client.db))) return notFound(res);

            // /<token> -> /<token>/ (pour que les chemins relatifs de la page marchent)
            if (rest.length === 0) {
                if (!pathname.endsWith('/')) {
                    res.writeHead(301, { ...SECURITY_HEADERS, Location: `/${tokenPart}/` });
                    return res.end();
                }
                if (req.method !== 'GET') return notFound(res);
                return send(res, 200, fs.readFileSync(PAGE_PATH, 'utf8'), 'text/html; charset=utf-8');
            }

            if (rest[0] === 'api') return await handleApi(client, req, res, rest.slice(1).map(decodeURIComponent), searchParams);
            return notFound(res);
        }
        catch (e) {
            if (e instanceof HttpError || Number.isInteger(e.status)) return send(res, e.status, { error: e.message });
            console.error('[WebPanel Error]', e);
            if (!res.headersSent) send(res, 500, { error: e.message || 'Erreur interne du bot.' });
        }
    });

    // Les imports de grosses playlists YouTube peuvent prendre du temps
    server.requestTimeout = 300000;
    server.on('error', (e) => console.error(`[WebPanel] Impossible d'écouter sur le port ${port} :`, e.message));
    server.listen(port, '0.0.0.0', () => console.log(`[WebPanel] Panel playlists actif sur le port ${port}`));
    webplayer.attach(client);
    return server;
}

module.exports = { start, getToken, getPanelUrls };
