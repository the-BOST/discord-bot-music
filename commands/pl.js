const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const music = require('../lib/music');
const playlists = require('../lib/playlists');

const { MAX_TRACKS, MAX_PLAYLISTS, findPlaylist, findPlaylistByName, createPlaylist, countPlaylists, getTracks, trackExists, insertTrack, shuffle, busyGuilds, busyPlaylists } = playlists;
const PAGE_SIZE = 15;

const playlistOption = (option) => option
    .setName('playlist')
    .setDescription('Nom de la playlist')
    .setRequired(true)
    .setAutocomplete(true);

module.exports = {
    data: new SlashCommandBuilder()
        .setName('pl')
        .setDescription('Gestion de tes playlists (sauvegardées dans la base du bot)')
        .addSubcommand(sub => sub
            .setName('create')
            .setDescription('Crée une nouvelle playlist vide')
            .addStringOption(o => o.setName('nom').setDescription('Nom de la playlist').setRequired(true).setMaxLength(50)))
        .addSubcommand(sub => sub
            .setName('import')
            .setDescription('Convertit une playlist YouTube, SoundCloud, Deezer ou Spotify en playlist du bot')
            .addStringOption(o => o.setName('url').setDescription('Lien de la playlist ou de l\'album (YouTube, SoundCloud, Deezer, Spotify)').setRequired(true))
            .addStringOption(o => o.setName('nom').setDescription('Nom de la playlist du bot (défaut : titre d\'origine). Si elle existe, les titres sont ajoutés.').setMaxLength(50)))
        .addSubcommand(sub => sub
            .setName('list')
            .setDescription('Affiche toutes tes playlists'))
        .addSubcommand(sub => sub
            .setName('show')
            .setDescription('Affiche le contenu d\'une playlist')
            .addStringOption(playlistOption)
            .addIntegerOption(o => o.setName('page').setDescription('Numéro de page').setMinValue(1)))
        .addSubcommand(sub => sub
            .setName('add')
            .setDescription('Ajoute une musique (nom ou URL) à une playlist')
            .addStringOption(playlistOption)
            .addStringOption(o => o.setName('musique').setDescription('Nom ou URL de la musique').setRequired(true)))
        .addSubcommand(sub => sub
            .setName('save')
            .setDescription('Ajoute la musique en cours de lecture à une playlist')
            .addStringOption(playlistOption))
        .addSubcommand(sub => sub
            .setName('remove')
            .setDescription('Retire une musique d\'une playlist')
            .addStringOption(playlistOption)
            .addIntegerOption(o => o.setName('position').setDescription('Numéro de la musique (voir /pl show)').setRequired(true).setMinValue(1)))
        .addSubcommand(sub => sub
            .setName('play')
            .setDescription('Joue une playlist dans ton salon vocal (toujours en aléatoire)')
            .addStringOption(playlistOption))
        .addSubcommand(sub => sub
            .setName('download')
            .setDescription('Pré-télécharge toutes les musiques d\'une playlist dans le cache')
            .addStringOption(playlistOption))
        .addSubcommand(sub => sub
            .setName('rename')
            .setDescription('Renomme une playlist')
            .addStringOption(playlistOption)
            .addStringOption(o => o.setName('nom').setDescription('Nouveau nom').setRequired(true).setMaxLength(50)))
        .addSubcommand(sub => sub
            .setName('delete')
            .setDescription('Supprime une playlist et tout son contenu')
            .addStringOption(playlistOption)),

    async autocomplete(interaction) {
        const focused = interaction.options.getFocused(true);
        if (focused.name !== 'playlist') return interaction.respond([]);

        const rows = interaction.client.db.prepare(`
            SELECT p.id, p.name, COUNT(t.id) AS count
            FROM playlists p LEFT JOIN playlist_tracks t ON t.playlist_id = p.id
            WHERE p.ownerId = ? AND instr(lower(p.name), lower(?)) > 0
            GROUP BY p.id ORDER BY p.name LIMIT 25
        `).all(interaction.user.id, focused.value || '');

        await interaction.respond(rows.map(r => ({
            name: `${r.name} (${r.count} titres)`.substring(0, 100),
            value: r.id,
        })));
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const handlers = {
            create: handleCreate,
            import: handleImport,
            list: handleList,
            show: handleShow,
            add: handleAdd,
            save: handleSave,
            remove: handleRemove,
            play: handlePlay,
            download: handleDownload,
            rename: handleRename,
            delete: handleDelete,
        };
        return handlers[sub](interaction, interaction.client.db);
    },
};

function truncate(text, max) {
    if (!text) return '';
    return text.length > max ? text.substring(0, max - 1) + '…' : text;
}

function notFound(interaction) {
    const content = '❌ Playlist introuvable. Utilise `/pl list` pour voir tes playlists.';
    if (interaction.deferred || interaction.replied) return interaction.editReply(content);
    return interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

function formatSkipped(skipped, max = 10) {
    if (skipped.length === 0) return null;
    let text = skipped.slice(0, max).map(s => `• ${s}`).join('\n');
    if (skipped.length > max) text += `\n… et ${skipped.length - max} autre(s).`;
    return truncate(text, 1024);
}

async function handleCreate(interaction, db) {
    const name = interaction.options.getString('nom').trim();
    if (!name) return interaction.reply({ content: '❌ Nom invalide.', flags: MessageFlags.Ephemeral });

    if (findPlaylistByName(db, interaction.user.id, name)) {
        return interaction.reply({ content: `❌ Tu as déjà une playlist nommée **${name}**.`, flags: MessageFlags.Ephemeral });
    }
    if (countPlaylists(db, interaction.user.id) >= MAX_PLAYLISTS) {
        return interaction.reply({ content: `❌ Limite de ${MAX_PLAYLISTS} playlists atteinte.`, flags: MessageFlags.Ephemeral });
    }

    createPlaylist(db, interaction.user.id, name);
    await interaction.reply(`✅ Playlist **${name}** créée ! Ajoute des musiques avec \`/pl add\` ou \`/pl save\`.`);
}

async function handleImport(interaction, db) {
    const url = interaction.options.getString('url').trim();
    const customName = interaction.options.getString('nom')?.trim();

    if (!/^https?:\/\//i.test(url)) {
        return interaction.reply({ content: '❌ Donne un lien de playlist valide (https://...).', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply();
    await interaction.editReply('\u{1F50D} Lecture de la playlist...');

    let data;
    try {
        data = await music.getPlaylistInfo(url, MAX_TRACKS);
    }
    catch (e) {
        console.error('[PL Import]', e.message?.substring(0, 300));
    }
    if (!data || data.entries.length === 0) {
        return interaction.editReply('❌ Impossible de lire cette playlist (lien invalide, privée ou vide).');
    }

    const name = truncate(customName || data.title, 50);
    let playlist = findPlaylistByName(db, interaction.user.id, name);
    const isNew = !playlist;
    if (isNew) {
        if (countPlaylists(db, interaction.user.id) >= MAX_PLAYLISTS) {
            return interaction.editReply(`❌ Limite de ${MAX_PLAYLISTS} playlists atteinte.`);
        }
        playlist = createPlaylist(db, interaction.user.id, name);
    }

    const { imported, duplicates, overflow, skipped } = playlists.importEntries(db, playlist.id, data.entries);

    const embed = new EmbedBuilder()
        .setColor(imported > 0 ? '#2ECC71' : '#E67E22')
        .setTitle(`\u{1F4E5} Import ${isNew ? 'dans une nouvelle playlist' : 'dans une playlist existante'}`)
        .setDescription(`**${playlist.name}** ← *${truncate(data.title, 100)}*`)
        .addFields(
            { name: '✅ Importées', value: String(imported), inline: true },
            { name: '♻️ Doublons', value: String(duplicates), inline: true },
            { name: '⚠️ Ignorées', value: String(skipped.length + overflow), inline: true },
        )
        .setFooter({ text: `Joue-la avec /pl play • Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

    const skippedText = formatSkipped(skipped);
    if (skippedText) embed.addFields({ name: '⚠️ Musiques ignorées', value: skippedText });
    if (overflow > 0) embed.addFields({ name: '\u{1F4E6} Limite atteinte', value: `${overflow} musique(s) non importée(s) : maximum ${MAX_TRACKS} titres par playlist.` });
    if (data.entries.some(e => e.external)) embed.addFields({ name: '\u{1F50E} Deezer / Spotify', value: 'Chaque titre est cherché sur YouTube à la première lecture (une mauvaise version est possible).' });
    if (data.note) embed.addFields({ name: 'ℹ️ Note', value: data.note });

    await interaction.editReply({ content: null, embeds: [embed] });
}

async function handleList(interaction, db) {
    const rows = playlists.listPlaylists(db, interaction.user.id);

    if (rows.length === 0) {
        return interaction.reply({ content: '\u{1F4ED} Tu n\'as aucune playlist. Crée-en une avec `/pl create` ou `/pl import`.', flags: MessageFlags.Ephemeral });
    }

    const description = rows
        .map((r, i) => `**${i + 1}.** \u{1F4BF} **${r.name}** — ${r.count} titre(s) • ${music.formatDuration(r.total)}`)
        .join('\n');

    const embed = new EmbedBuilder()
        .setColor('#9B59B6')
        .setTitle(`\u{1F3B6} Playlists de ${interaction.user.username}`)
        .setDescription(truncate(description, 4000))
        .setFooter({ text: `${rows.length}/${MAX_PLAYLISTS} playlists • /pl show pour voir le contenu` });

    await interaction.reply({ embeds: [embed] });
}

async function handleShow(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);

    const tracks = getTracks(db, playlist.id);
    if (tracks.length === 0) {
        return interaction.reply(`\u{1F4ED} La playlist **${playlist.name}** est vide.`);
    }

    const totalPages = Math.ceil(tracks.length / PAGE_SIZE);
    const page = Math.min(interaction.options.getInteger('page') || 1, totalPages);
    const start = (page - 1) * PAGE_SIZE;
    const totalDuration = tracks.reduce((s, t) => s + (t.duration || 0), 0);

    const description = tracks.slice(start, start + PAGE_SIZE).map((t, i) => {
        const title = truncate(t.trackTitle || t.trackUrl, 60).replace(/[[\]]/g, '');
        const label = t.trackUrl.length <= 120 ? `[${title}](${t.trackUrl})` : title;
        return `**${start + i + 1}.** ${label} — \`${music.formatDuration(t.duration)}\``;
    }).join('\n');

    const embed = new EmbedBuilder()
        .setColor('#3498DB')
        .setTitle(`\u{1F4BF} ${playlist.name}`)
        .setDescription(truncate(description, 4000))
        .setFooter({ text: `Page ${page}/${totalPages} • ${tracks.length} titre(s) • ${music.formatDuration(totalDuration)}` });

    await interaction.reply({ embeds: [embed] });
}

async function handleAdd(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);

    if (getTracks(db, playlist.id).length >= MAX_TRACKS) {
        return interaction.reply({ content: `❌ La playlist est pleine (${MAX_TRACKS} titres max).`, flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply();
    await interaction.editReply('\u{1F50D} Recherche en cours...');

    const info = await music.getTrackInfo(interaction.options.getString('musique'));
    if (!info) return interaction.editReply('❌ Aucun résultat trouvé.');

    const reason = music.checkTrack(info);
    if (reason) return interaction.editReply(`${reason}\nElle n'a pas été ajoutée à **${playlist.name}**.`);

    if (trackExists(db, playlist.id, info)) {
        return interaction.editReply(`♻️ **${info.title}** est déjà dans **${playlist.name}**.`);
    }

    insertTrack(db, playlist.id, info);
    await interaction.editReply(`✅ **${info.title}** (\`${music.formatDuration(info.duration)}\`) ajoutée à **${playlist.name}**.`);
}

async function handleSave(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);

    const player = interaction.client.kazagumo?.players.get(interaction.guildId);
    const current = player?.queue?.current;
    if (!current) {
        return interaction.reply({ content: '❌ Aucune musique en cours de lecture.', flags: MessageFlags.Ephemeral });
    }
    if (!current.sourceUrl) {
        return interaction.reply({ content: '❌ Impossible de retrouver le lien d\'origine de cette musique. Utilise `/pl add` avec son nom.', flags: MessageFlags.Ephemeral });
    }

    const key = decodeURIComponent((current.uri || '').split('/').pop() || '').replace(/\.opus$/, '') || null;
    const info = {
        url: current.sourceUrl,
        key,
        title: current.title,
        author: current.author,
        duration: current.sourceDuration ?? (current.length ? Math.round(current.length / 1000) : null),
    };

    if (trackExists(db, playlist.id, info)) {
        return interaction.reply({ content: `♻️ **${info.title}** est déjà dans **${playlist.name}**.`, flags: MessageFlags.Ephemeral });
    }
    if (getTracks(db, playlist.id).length >= MAX_TRACKS) {
        return interaction.reply({ content: `❌ La playlist est pleine (${MAX_TRACKS} titres max).`, flags: MessageFlags.Ephemeral });
    }

    insertTrack(db, playlist.id, info);
    await interaction.reply(`\u{1F4BE} **${info.title}** sauvegardée dans **${playlist.name}**.`);
}

async function handleRemove(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);

    const position = interaction.options.getInteger('position');
    const track = db.prepare('SELECT * FROM playlist_tracks WHERE playlist_id = ? ORDER BY id LIMIT 1 OFFSET ?')
        .get(playlist.id, position - 1);
    if (!track) {
        return interaction.reply({ content: `❌ Il n'y a pas de musique n°${position} dans **${playlist.name}**.`, flags: MessageFlags.Ephemeral });
    }

    db.prepare('DELETE FROM playlist_tracks WHERE id = ?').run(track.id);
    await interaction.reply(`\u{1F5D1}️ **${track.trackTitle || track.trackUrl}** retirée de **${playlist.name}**.`);
}

async function handleRename(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);

    const newName = interaction.options.getString('nom').trim();
    if (!newName) return interaction.reply({ content: '❌ Nom invalide.', flags: MessageFlags.Ephemeral });

    const existing = findPlaylistByName(db, interaction.user.id, newName);
    if (existing && existing.id !== playlist.id) {
        return interaction.reply({ content: `❌ Tu as déjà une playlist nommée **${newName}**.`, flags: MessageFlags.Ephemeral });
    }

    playlists.renamePlaylist(db, playlist.id, newName);
    await interaction.reply(`✏️ **${playlist.name}** renommée en **${newName}**.`);
}

async function handleDelete(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);
    if (busyPlaylists.has(playlist.id)) {
        return interaction.reply({ content: '⏳ Cette playlist est en cours de chargement, réessaie plus tard.', flags: MessageFlags.Ephemeral });
    }

    const count = getTracks(db, playlist.id).length;
    playlists.deletePlaylist(db, playlist.id);

    await interaction.reply(`\u{1F5D1}️ Playlist **${playlist.name}** supprimée (${count} titre(s)).`);
}

function buildProgressEmbed({ title, playlist, done, total, ok, skipped, finished, aborted, okLabel }) {
    let status = `⏳ ${done}/${total} traitée(s)...`;
    if (finished) status = aborted ? `⏹️ Arrêté après ${done}/${total} musique(s).` : '✅ Terminé !';

    const embed = new EmbedBuilder()
        .setColor(finished ? (aborted ? '#E74C3C' : '#2ECC71') : '#F1C40F')
        .setTitle(title)
        .setDescription(`\u{1F4BF} **${playlist.name}**\n${status}`)
        .addFields(
            { name: okLabel, value: String(ok), inline: true },
            { name: '⚠️ Ignorées', value: String(skipped.length), inline: true },
        );

    const skippedText = formatSkipped(skipped);
    if (skippedText) embed.addFields({ name: '⚠️ Erreurs', value: skippedText });
    return embed;
}

async function processTracks(interaction, db, playlist, rows, { title, okLabel, onReady, shouldStop }) {
    const state = { title, okLabel, playlist, done: 0, total: rows.length, ok: 0, skipped: [], finished: false, aborted: false };
    let lastEdit = 0;

    const refresh = async (force = false) => {
        if (!force && Date.now() - lastEdit < 3000) return;
        lastEdit = Date.now();
        try {
            await interaction.editReply({ content: null, embeds: [buildProgressEmbed(state)] });
        }
        catch { /* token expiré */ }
    };

    await refresh(true);

    const result = await playlists.processRows(db, rows, {
        onReady,
        shouldStop,
        onProgress: (progress) => {
            Object.assign(state, progress);
            return refresh();
        },
    });
    Object.assign(state, result);

    state.finished = true;

    try {
        await interaction.editReply({ content: null, embeds: [buildProgressEmbed(state)] });
    }
    catch {
        await interaction.channel?.send({ embeds: [buildProgressEmbed(state)] }).catch(() => null);
    }
    return state;
}

async function handlePlay(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);

    const voiceChannel = interaction.member?.voice?.channel;
    if (!voiceChannel) {
        return interaction.reply({ content: '❌ Rejoins un salon vocal d\'abord !', flags: MessageFlags.Ephemeral });
    }
    const perms = voiceChannel.permissionsFor(interaction.client.user);
    if (!perms?.has('Connect') || !perms?.has('Speak')) {
        return interaction.reply({ content: '❌ Je n\'ai pas les permissions pour rejoindre ce salon.', flags: MessageFlags.Ephemeral });
    }
    if (busyGuilds.has(interaction.guildId)) {
        return interaction.reply({ content: '⏳ Une playlist est déjà en cours de chargement sur ce serveur.', flags: MessageFlags.Ephemeral });
    }

    const rows = getTracks(db, playlist.id);
    if (rows.length === 0) {
        return interaction.reply({ content: `\u{1F4ED} La playlist **${playlist.name}** est vide.`, flags: MessageFlags.Ephemeral });
    }
    shuffle(rows);

    await interaction.deferReply();

    let player;
    try {
        player = await music.getOrCreatePlayer(interaction.client, {
            guildId: interaction.guildId,
            textId: interaction.channelId,
            voiceId: voiceChannel.id,
        });
    }
    catch (e) {
        return interaction.editReply(e instanceof music.TrackSkipError ? e.message : '❌ Impossible de rejoindre le salon vocal.');
    }

    busyGuilds.add(interaction.guildId);
    busyPlaylists.add(playlist.id);
    try {
        await processTracks(interaction, db, playlist, rows, {
            title: '\u{1F500} Lecture aléatoire de la playlist',
            okLabel: '\u{1F3B5} Ajoutées à la file',
            onReady: (info) => music.enqueueTrack(interaction.client, player, info, interaction.user),
            shouldStop: () => interaction.client.kazagumo.players.get(interaction.guildId) !== player,
        });
    }
    finally {
        busyGuilds.delete(interaction.guildId);
        busyPlaylists.delete(playlist.id);
    }
}

async function handleDownload(interaction, db) {
    const playlist = findPlaylist(db, interaction.user.id, interaction.options.getString('playlist'));
    if (!playlist) return notFound(interaction);
    if (busyPlaylists.has(playlist.id)) {
        return interaction.reply({ content: '⏳ Cette playlist est déjà en cours de chargement.', flags: MessageFlags.Ephemeral });
    }

    const rows = getTracks(db, playlist.id);
    if (rows.length === 0) {
        return interaction.reply({ content: `\u{1F4ED} La playlist **${playlist.name}** est vide.`, flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply();

    busyPlaylists.add(playlist.id);
    try {
        await processTracks(interaction, db, playlist, rows, {
            title: '⬇️ Téléchargement de la playlist',
            okLabel: '\u{1F4E5} En cache',
            onReady: () => Promise.resolve(),
        });
    }
    finally {
        busyPlaylists.delete(playlist.id);
    }
}
