const { EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const music = require('../lib/music');
const playlists = require('../lib/playlists');

module.exports = function registerPanelInteractions(client) {
    client.on('interactionCreate', async (interaction) => {
        if (!interaction.customId) return;
        if (!interaction.customId.startsWith('panel_') && !interaction.customId.startsWith('modal_') && !interaction.customId.startsWith('select_')) return;
        if (interaction.isCommand()) return;

        const { guild, member } = interaction;
        const kazagumo = client.kazagumo;
        const player = kazagumo.players.get(guild.id);
        const db = client.db;

        const noVoiceNeeded = ['panel_grab', 'panel_queue', 'panel_refresh'];
        const noPlayerNeeded = ['panel_find', 'panel_play_menu', 'panel_refresh'];

        try {
            if (interaction.isButton()) {
                if (!noVoiceNeeded.includes(interaction.customId) && !member.voice.channel) {
                    return interaction.reply({ content: '❌ Tu dois être dans un salon vocal.', ephemeral: true });
                }
                if (!noPlayerNeeded.includes(interaction.customId) && !player) {
                    return interaction.reply({ content: '❌ Aucune session musicale active.', ephemeral: true });
                }

                switch (interaction.customId) {
                    case 'panel_pause':
                        if (player.paused) {
                            player.pause(false);
                            await interaction.reply({ content: '▶️ Lecture reprise.', ephemeral: true });
                        } else {
                            player.pause(true);
                            await interaction.reply({ content: '⏸️ Musique en pause.', ephemeral: true });
                        }
                        break;

                    case 'panel_skip':
                        if (!player.queue.current) return interaction.reply({ content: '❌ Rien à passer.', ephemeral: true });
                        player.skip();
                        await interaction.reply({ content: '⏭️ Musique passée.', ephemeral: true });
                        break;

                    case 'panel_stop':
                        player.destroy();
                        await interaction.reply({ content: '⏹️ Lecture arrêtée.', ephemeral: true });
                        break;

                    case 'panel_last': {
                        const history = player.data.get('history') || [];
                        if (history.length === 0) return interaction.reply({ content: '❌ Aucune musique précédente.', ephemeral: true });
                        const lastTrack = history.pop();
                        player.data.set('history', history);
                        const result = await kazagumo.search(lastTrack.uri || lastTrack.title, { requester: interaction.user });
                        if (result?.tracks?.length) {
                            player.queue.unshift(result.tracks[0]);
                            if (player.playing) player.skip();
                            else player.play();
                            await interaction.reply({ content: `⏮️ Reprise : **${result.tracks[0].title}**`, ephemeral: true });
                        } else {
                            await interaction.reply({ content: '❌ Impossible de retrouver la musique précédente.', ephemeral: true });
                        }
                        break;
                    }

                    case 'panel_shuffle':
                        if (player.queue.size < 2) return interaction.reply({ content: '❌ Pas assez de musiques.', ephemeral: true });
                        player.queue.shuffle();
                        await interaction.reply({ content: '\u{1F500} File mélangée.', ephemeral: true });
                        break;

                    case 'panel_loop_track':
                        player.setLoop(player.loop === 'track' ? 'none' : 'track');
                        await interaction.reply({ content: player.loop === 'track' ? '\u{1F502} Boucle : **Musique**' : '❌ Boucle désactivée.', ephemeral: true });
                        break;

                    case 'panel_loop_queue':
                        player.setLoop(player.loop === 'queue' ? 'none' : 'queue');
                        await interaction.reply({ content: player.loop === 'queue' ? '\u{1F501} Boucle : **File**' : '❌ Boucle désactivée.', ephemeral: true });
                        break;

                    case 'panel_clear':
                        if (player.queue.size === 0) return interaction.reply({ content: '❌ Déjà vide.', ephemeral: true });
                        player.queue.clear();
                        await interaction.reply({ content: '\u{1F5D1}️ File vidée.', ephemeral: true });
                        break;

                    case 'panel_vol_down': {
                        const vol = Math.max(0, player.volume - 10);
                        player.setVolume(vol);
                        await interaction.reply({ content: `\u{1F509} Volume : ${vol}%`, ephemeral: true });
                        break;
                    }

                    case 'panel_vol_up': {
                        const vol = Math.min(150, player.volume + 10);
                        player.setVolume(vol);
                        await interaction.reply({ content: `\u{1F50A} Volume : ${vol}%`, ephemeral: true });
                        break;
                    }

                    case 'panel_vol_mute':
                        if (player.volume === 0) {
                            player.setVolume(80);
                            await interaction.reply({ content: '\u{1F50A} Volume rétabli à 80%.', ephemeral: true });
                        } else {
                            player.data.set('prevVolume', player.volume);
                            player.setVolume(0);
                            await interaction.reply({ content: '\u{1F507} Muet.', ephemeral: true });
                        }
                        break;

                    case 'panel_queue': {
                        if (!player?.queue?.current) return interaction.reply({ content: '❌ Rien en lecture.', ephemeral: true });
                        const q = player.queue;
                        let desc = `**En cours :** ${q.current.title}\n`;
                        if (q.size > 0) {
                            const list = Array.from({ length: Math.min(q.size, 20) }, (_, i) => q[i])
                                .map((t, i) => `**${i + 1}.** ${(t.title || '???').substring(0, 60)}`).join('\n');
                            desc += `\n**File (${q.size}) :**\n${list}`;
                            if (q.size > 20) desc += `\n… et ${q.size - 20} autre(s)`;
                        } else {
                            desc += '\n*Aucune musique en attente.*';
                        }
                        const embed = new EmbedBuilder().setColor('#0099ff').setTitle('\u{1F4CB} File d\'attente').setDescription(desc.substring(0, 4000));
                        await interaction.reply({ embeds: [embed], ephemeral: true });
                        break;
                    }

                    case 'panel_grab': {
                        const t = player?.queue?.current;
                        if (!t) return interaction.reply({ content: '❌ Rien ne joue.', ephemeral: true });
                        await interaction.reply({
                            content: `\u{1F4BE} **${t.title}**\n\u{1F3A4} ${t.author || 'Inconnu'}\n\u{1F517} ${t.sourceUrl || t.uri || 'N/A'}`,
                            ephemeral: true,
                        });
                        break;
                    }

                    case 'panel_find': {
                        const modal = new ModalBuilder().setCustomId('modal_global_find').setTitle('Rechercher une musique');
                        modal.addComponents(new ActionRowBuilder().addComponents(
                            new TextInputBuilder().setCustomId('input_find_query').setLabel('Titre ou artiste').setStyle(TextInputStyle.Short).setRequired(true),
                        ));
                        await interaction.showModal(modal);
                        break;
                    }

                    case 'panel_play_menu': {
                        const myPlaylists = db.prepare('SELECT id, name FROM playlists WHERE ownerId = ?').all(interaction.user.id);
                        const menu = new StringSelectMenuBuilder()
                            .setCustomId('select_playlist_to_play')
                            .setPlaceholder('Choisir une source...')
                            .addOptions([
                                { label: 'Lien URL', value: 'url_mode', emoji: '\u{1F517}', description: 'Lien direct YouTube / Deezer / Spotify' },
                                ...myPlaylists.map(p => ({ label: p.name, value: p.id, emoji: '\u{1F4BF}' })),
                            ]);
                        await interaction.reply({ content: 'Menu de lecture :', components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
                        break;
                    }

                    case 'panel_add_to_pl': {
                        if (!player?.queue?.current) return interaction.reply({ content: '❌ Rien ne joue.', ephemeral: true });
                        const myPls = db.prepare('SELECT id, name FROM playlists WHERE ownerId = ?').all(interaction.user.id);
                        if (myPls.length === 0) return interaction.reply({ content: '❌ Aucune playlist. Crée-en une avec `/pl create`.', ephemeral: true });
                        const menuS = new StringSelectMenuBuilder()
                            .setCustomId('select_save_song')
                            .setPlaceholder('Sauvegarder...')
                            .addOptions(myPls.map(p => ({ label: p.name, value: p.id, emoji: '\u{1F4BE}' })));
                        await interaction.reply({ content: `Sauvegarder **${player.queue.current.title}** ?`, components: [new ActionRowBuilder().addComponents(menuS)], ephemeral: true });
                        break;
                    }

                    case 'panel_disconnect':
                        player.destroy();
                        await interaction.reply({ content: '\u{1F6AA} Déconnecté.', ephemeral: true });
                        break;

                    case 'panel_refresh':
                        await interaction.reply({ content: '\u{1F504} Rafraîchi.', ephemeral: true });
                        break;
                }
            }

            if (interaction.isModalSubmit()) {
                if (interaction.customId === 'modal_global_find') {
                    const query = interaction.fields.getTextInputValue('input_find_query');
                    if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ ephemeral: true });

                    const results = await music.searchTracks(query, 5);
                    if (results.length === 0) return interaction.editReply('❌ Aucun résultat trouvé.');

                    const selectMenu = new StringSelectMenuBuilder()
                        .setCustomId('select_panel_find_result')
                        .setPlaceholder('Choisissez une musique...')
                        .addOptions(results.map(t => ({
                            label: (t.title || '???').substring(0, 80),
                            description: `${(t.author || 'Inconnu').substring(0, 40)} • ${music.formatDuration(t.duration)}`.substring(0, 100),
                            value: t.url,
                        })));

                    await interaction.editReply({
                        content: `\u{1F50E} **${results.length} résultats pour :** \`${query}\``,
                        components: [new ActionRowBuilder().addComponents(selectMenu)],
                    });
                }

                if (interaction.customId === 'modal_play_url') {
                    const url = interaction.fields.getTextInputValue('input_sc_url');
                    if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ ephemeral: true });

                    if (!member.voice.channel) return interaction.editReply('❌ Rejoins un salon vocal !');

                    const info = await music.getTrackInfo(url);
                    if (!info) return interaction.editReply('❌ Aucun résultat.');

                    const reason = music.checkTrack(info);
                    if (reason) return interaction.editReply(reason);

                    const p = await music.getOrCreatePlayer(client, { guildId: guild.id, textId: interaction.channelId, voiceId: member.voice.channelId });
                    await music.ensureDownloaded(info);
                    await music.enqueueTrack(client, p, info, interaction.user);
                    music.cleanCache();

                    await interaction.editReply(`✅ **${info.title}** ajoutée à la file !`);
                }
            }

            if (interaction.isStringSelectMenu()) {
                if (interaction.customId === 'select_panel_find_result') {
                    const url = interaction.values[0];
                    await interaction.deferUpdate();

                    if (!member.voice.channel) return interaction.editReply({ content: '❌ Rejoins un salon vocal !', components: [] });

                    const info = await music.getTrackInfo(url);
                    if (!info) return interaction.editReply({ content: '❌ Erreur lors de la recherche.', components: [] });

                    const reason = music.checkTrack(info);
                    if (reason) return interaction.editReply({ content: reason, components: [] });

                    const p = await music.getOrCreatePlayer(client, { guildId: guild.id, textId: interaction.channelId, voiceId: member.voice.channelId });
                    await music.ensureDownloaded(info);
                    await music.enqueueTrack(client, p, info, interaction.user);
                    music.cleanCache();

                    await interaction.editReply({ content: `✅ **${info.title}** ajoutée à la file !`, components: [] });
                }

                if (interaction.customId === 'select_save_song') {
                    const currentPlayer = kazagumo.players.get(guild.id);
                    const current = currentPlayer?.queue?.current;
                    if (!current) return interaction.update({ content: '❌ Rien ne joue.', components: [] });

                    const key = decodeURIComponent((current.uri || '').split('/').pop() || '').replace(/\.opus$/, '') || null;
                    const trackInfo = {
                        url: current.sourceUrl || current.uri,
                        key,
                        title: current.title,
                        author: current.author,
                        duration: current.sourceDuration ?? (current.length ? Math.round(current.length / 1000) : null),
                    };

                    if (playlists.trackExists(db, interaction.values[0], trackInfo)) {
                        return interaction.update({ content: `♻️ Déjà dans cette playlist.`, components: [] });
                    }
                    playlists.insertTrack(db, interaction.values[0], trackInfo);
                    await interaction.update({ content: `✅ **${current.title}** sauvegardée !`, components: [] });
                }

                if (interaction.customId === 'select_playlist_to_play') {
                    const value = interaction.values[0];

                    if (value === 'url_mode') {
                        const modal = new ModalBuilder().setCustomId('modal_play_url').setTitle('Lien');
                        modal.addComponents(new ActionRowBuilder().addComponents(
                            new TextInputBuilder().setCustomId('input_sc_url').setLabel('URL').setStyle(TextInputStyle.Short).setRequired(true),
                        ));
                        await interaction.showModal(modal);
                    } else {
                        if (!member.voice.channel) return interaction.reply({ content: '❌ Rejoins un salon vocal !', ephemeral: true });

                        const rows = playlists.getTracks(db, value);
                        if (rows.length === 0) return interaction.reply({ content: 'Playlist vide.', ephemeral: true });

                        playlists.shuffle(rows);
                        await interaction.reply({ content: `⏱️ Chargement de **${rows.length}** titres...`, ephemeral: true });

                        let p;
                        try {
                            p = await music.getOrCreatePlayer(client, { guildId: guild.id, textId: interaction.channelId, voiceId: member.voice.channelId });
                        } catch (e) {
                            return interaction.editReply(e instanceof music.TrackSkipError ? e.message : '❌ Impossible de rejoindre le salon.');
                        }

                        let ok = 0;
                        for (const row of rows) {
                            try {
                                const info = await playlists.resolveRow(db, row);
                                if (!info) continue;
                                await music.ensureDownloaded(info);
                                await music.enqueueTrack(client, p, info, interaction.user);
                                ok++;
                            } catch (e) {
                                if (!(e instanceof music.TrackSkipError)) console.error('[Panel PL]', e.message?.substring(0, 200));
                            }
                        }
                        music.cleanCache();
                        await interaction.editReply(`✅ Playlist lancée (**${ok}** titres) !`);
                    }
                }
            }
        } catch (error) {
            console.error('[Panel Interaction Error]', error);
            if (!interaction.replied && !interaction.deferred) {
                try { await interaction.reply({ content: '❌ Erreur interne.', ephemeral: true }); } catch {}
            }
        }
    });
};
