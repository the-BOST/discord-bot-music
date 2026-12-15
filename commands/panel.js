const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('panel')
        .setDescription('Affiche le panel de contrôle musical complet'),

    async execute(interaction) {
        await interaction.deferReply();

        try {
            const player = interaction.client.kazagumo.players.get(interaction.guildId);

            const embed = buildPanelEmbed(player);

            const row1 = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('panel_last').setEmoji('⏮️').setStyle(ButtonStyle.Secondary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_pause').setEmoji(player?.paused ? '▶️' : '⏸️').setStyle(player?.paused ? ButtonStyle.Success : ButtonStyle.Primary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_stop').setEmoji('⏹️').setStyle(ButtonStyle.Danger).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_skip').setEmoji('⏭️').setStyle(ButtonStyle.Secondary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_refresh').setEmoji('\u{1F504}').setStyle(ButtonStyle.Secondary),
            );

            const row2 = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('panel_shuffle').setEmoji('\u{1F500}').setLabel('Mélanger').setStyle(ButtonStyle.Secondary).setDisabled(!player || player?.queue?.size < 2),
                new ButtonBuilder().setCustomId('panel_loop_track').setEmoji('\u{1F502}').setLabel('Boucle').setStyle(player?.loop === 'track' ? ButtonStyle.Success : ButtonStyle.Secondary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_loop_queue').setEmoji('\u{1F501}').setLabel('Boucle File').setStyle(player?.loop === 'queue' ? ButtonStyle.Success : ButtonStyle.Secondary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_clear').setEmoji('\u{1F5D1}️').setLabel('Vider').setStyle(ButtonStyle.Danger).setDisabled(!player || player?.queue?.size === 0),
            );

            const row3 = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('panel_vol_down').setEmoji('\u{1F509}').setStyle(ButtonStyle.Secondary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_vol_mute').setEmoji('\u{1F507}').setStyle(ButtonStyle.Secondary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_vol_up').setEmoji('\u{1F50A}').setStyle(ButtonStyle.Secondary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_queue').setEmoji('\u{1F4CB}').setLabel('File').setStyle(ButtonStyle.Primary).setDisabled(!player),
                new ButtonBuilder().setCustomId('panel_grab').setEmoji('\u{1F4BE}').setLabel('Sauver').setStyle(ButtonStyle.Success).setDisabled(!player?.queue?.current),
            );

            const row4 = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('panel_find').setEmoji('\u{1F50D}').setLabel('Rechercher').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId('panel_play_menu').setEmoji('▶️').setLabel('Jouer URL/Playlist').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId('panel_add_to_pl').setEmoji('➕').setLabel('Ajouter à Playlist').setStyle(ButtonStyle.Secondary).setDisabled(!player?.queue?.current),
                new ButtonBuilder().setCustomId('panel_disconnect').setEmoji('\u{1F6AA}').setLabel('Déconnecter').setStyle(ButtonStyle.Danger).setDisabled(!player),
            );

            await interaction.editReply({ embeds: [embed], components: [row1, row2, row3, row4] });
        } catch (error) {
            console.error('[Panel Error]', error);
            await interaction.editReply('❌ Erreur lors de l\'affichage du panel.');
        }
    },
};

function buildPanelEmbed(player) {
    const embed = new EmbedBuilder()
        .setColor('#0099FF')
        .setTitle('\u{1F39B}️ Panel de Contrôle Musical')
        .setTimestamp();

    if (!player || !player.queue.current) {
        embed.setDescription('*Aucune musique en cours de lecture.*\n\nUtilisez \u{1F50D} **Rechercher** ou ▶️ **Jouer URL** pour commencer !');
        embed.addFields(
            { name: '\u{1F4CA} Statut', value: '```\n⏹️ Arrêté\n```', inline: true },
            { name: '\u{1F50A} Volume', value: '```\n---%\n```', inline: true },
            { name: '\u{1F4CB} File', value: '```\n0 musique(s)\n```', inline: true },
        );
    } else {
        const track = player.queue.current;
        const queueSize = player.queue.size;

        let status = '▶️ Lecture';
        if (player.paused) status = '⏸️ Pause';

        let loopMode = '❌ Désactivé';
        if (player.loop === 'track') loopMode = '\u{1F502} Musique';
        else if (player.loop === 'queue') loopMode = '\u{1F501} File';

        embed.setDescription(`**\u{1F3B5} En cours :**\n[${track.title}](${track.uri})`);
        embed.setThumbnail(track.thumbnail || null);

        embed.addFields(
            { name: '\u{1F464} Artiste', value: `\`${track.author || 'Inconnu'}\``, inline: true },
            { name: '⏱️ Durée', value: `\`${formatDuration(track.length)}\``, inline: true },
            { name: '\u{1F50A} Volume', value: `\`${player.volume}%\``, inline: true },
            { name: '\u{1F4CA} Statut', value: status, inline: true },
            { name: '\u{1F504} Boucle', value: loopMode, inline: true },
            { name: '\u{1F4CB} File', value: `\`${queueSize} musique(s)\``, inline: true },
        );

        if (queueSize > 0) {
            const nextTrack = player.queue[0];
            const nextTitle = nextTrack.title.length > 50 ? nextTrack.title.substring(0, 47) + '...' : nextTrack.title;
            embed.addFields({ name: '⏭️ Suivante', value: `${nextTitle}`, inline: false });
        }

        embed.setFooter({
            text: `Demandé par ${track.requester?.tag || 'Inconnu'}`,
            iconURL: track.requester?.displayAvatarURL?.() || null,
        });
    }

    return embed;
}

function formatDuration(ms) {
    if (!ms) return '??:??';
    const seconds = Math.floor((ms / 1000) % 60);
    const minutes = Math.floor((ms / (1000 * 60)) % 60);
    const hours = Math.floor(ms / (1000 * 60 * 60));
    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}
