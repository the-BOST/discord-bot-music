const FETCH_TIMEOUT_MS = 15000;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const SPOTIFY_EMBED_LIMIT = 100;

const SHORT_HOSTS = ['link.deezer.com', 'deezer.page.link', 'spotify.link', 'spotify.app.link'];

function hostOf(url) {
    try {
        return new URL(url).hostname.replace(/^www\./, '');
    }
    catch {
        return '';
    }
}

function isExternalUrl(url) {
    const host = hostOf(url);
    return host === 'deezer.com' || host === 'open.spotify.com' || SHORT_HOSTS.includes(host);
}

function parseUrl(url) {
    const host = hostOf(url);
    const service = host === 'deezer.com' ? 'deezer' : host === 'open.spotify.com' ? 'spotify' : null;
    if (!service) return null;

    const m = new URL(url).pathname.match(/\/(playlist|album|track)\/([A-Za-z0-9]+)/);
    return m ? { service, type: m[1], id: m[2] } : null;
}

async function request(url) {
    const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
    return res;
}

async function resolveLink(url) {
    if (parseUrl(url)) return parseUrl(url);
    if (!SHORT_HOSTS.includes(hostOf(url))) return null;

    const res = await request(url);
    const parsed = parseUrl(res.url);
    if (parsed) return parsed;

    const html = await res.text();
    const found = html.match(/https:\/\/(?:www\.deezer\.com|open\.spotify\.com)\/[^"'\s<>]+/);
    return found ? parseUrl(found[0]) : null;
}

async function deezerApi(path) {
    const data = await (await request(`https://api.deezer.com${path}`)).json();
    if (data.error) throw new Error(`Deezer : ${data.error.message || data.error.type}`);
    return data;
}

function deezerEntry(t) {
    return toEntry({
        title: t.title,
        author: t.artist?.name,
        duration: t.duration,
        url: `https://www.deezer.com/track/${t.id}`,
    });
}

async function getDeezerPlaylist({ type, id }, limit) {
    const info = await deezerApi(`/${type}/${id}`);
    const entries = [];
    let next = `/${type}/${id}/tracks?limit=100&index=0`;
    while (next && entries.length < limit) {
        const page = await deezerApi(next);
        entries.push(...page.data.map(deezerEntry));
        next = page.next ? page.next.replace('https://api.deezer.com', '') : null;
    }
    return { title: info.title || 'Playlist Deezer', entries: entries.slice(0, limit) };
}

async function spotifyEntity({ type, id }) {
    const html = await (await request(`https://open.spotify.com/embed/${type}/${id}`)).text();
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
    const entity = m && JSON.parse(m[1]).props?.pageProps?.state?.data?.entity;
    if (!entity) throw new Error('Spotify : contenu introuvable (privé ou supprimé ?)');
    return entity;
}

async function getSpotifyPlaylist(parsed, limit) {
    const entity = await spotifyEntity(parsed);
    const entries = (entity.trackList || []).filter(t => t.uri).map(t => toEntry({
        title: t.title,
        author: t.subtitle?.replace(/ /g, ' '),
        duration: t.duration / 1000,
        url: `https://open.spotify.com/track/${t.uri.split(':').pop()}`,
    }));
    return {
        title: entity.name || entity.title || 'Playlist Spotify',
        entries: entries.slice(0, limit),
        note: entries.length >= SPOTIFY_EMBED_LIMIT
            ? `Spotify ne donne que les ${SPOTIFY_EMBED_LIMIT} premiers titres d'une playlist sans compte : les suivants ne sont pas importés.`
            : null,
    };
}

function toEntry({ title, author, duration, url }) {
    return {
        id:       null,
        key:      null,
        title:    title || null,
        author:   author || null,
        duration: typeof duration === 'number' ? Math.round(duration) : null,
        isLive:   false,
        url,
        external: true,
    };
}

async function getPlaylist(url, limit) {
    const parsed = await resolveLink(url);
    if (!parsed || parsed.type === 'track') return null;
    return parsed.service === 'deezer' ? getDeezerPlaylist(parsed, limit) : getSpotifyPlaylist(parsed, limit);
}

async function getTrack(url) {
    const parsed = await resolveLink(url);
    if (!parsed || parsed.type !== 'track') return null;

    if (parsed.service === 'deezer') {
        const t = await deezerApi(`/track/${parsed.id}`);
        return { title: t.title, author: t.artist?.name, duration: t.duration };
    }
    const e = await spotifyEntity(parsed);
    return {
        title: e.name || e.title,
        author: (e.artists || []).map(a => a.name).join(', '),
        duration: Math.round(e.duration / 1000),
    };
}

module.exports = {
    isExternalUrl,
    getPlaylist,
    getTrack,
};
