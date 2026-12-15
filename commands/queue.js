const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('queue')
        .setDescription('Affiche la liste des musiques à venir')
        .addIntegerOption(option =>
            option.setName('page')
                .setDescription('Numéro de page (10 musiques par page)')
                .setMinValue(1)
                .setRequired(false),
        ),

    async execute(interaction) {
        await interaction.deferReply();

        try {
            const player = interaction.client.kazagumo.players.get(interaction.guildId);

            if (!player) {
                return interaction.editReply('❌ Aucune session musicale active.');
            }

            const queue = player.queue;
            const currentTrack = queue.current;

            if (!currentTrack && queue.size === 0) {
                return interaction.editReply('\u{1F4ED} La file d\'attente est vide.');
            }

            const page = interaction.options.getInteger('page') || 1;
            const tracksPerPage = 10;
            const totalPages = Math.ceil(queue.size / tracksPerPage) || 1;
            const validPage = Math.min(Math.max(1, page), totalPages);

            const startIndex = (validPage - 1) * tracksPerPage;
            const endIndex = startIndex + tracksPerPage;
            const tracks = queue.slice(startIndex, endIndex);

            let totalDuration = currentTrack ? currentTrack.length : 0;
            queue.forEach(track => { totalDuration += track.length || 0; });

            let description = '';

            if (currentTrack) {
                description += `**\u{1F3B5} En cours :**\n`;
                description += `[${currentTrack.title}](${currentTrack.uri})\n`;
                description += `\`${formatDuration(currentTrack.length)}\` • ${currentTrack.author || 'Inconnu'}\n\n`;
            }

            if (queue.size > 0) {
                description += `**\u{1F4CB} À venir (${queue.size} musique${queue.size > 1 ? 's' : ''}) :**\n`;
                tracks.forEach((track, index) => {
                    const position = startIndex + index + 1;
                    const title = track.title.length > 40 ? track.title.substring(0, 37) + '...' : track.title;
                    description += `\`${position}.\` [${title}](${track.uri}) • \`${formatDuration(track.length)}\`\n`;
                });
            } else {
                description += `\n*Aucune musique en attente.*`;
            }

            let loopStatus = '❌ Désactivé';
            if (player.loop === 'track') loopStatus = '\u{1F502} Musique';
            else if (player.loop === 'queue') loopStatus = '\u{1F501} File';

            const embed = new EmbedBuilder()
                .setColor('#0099FF')
                .setTitle('\u{1F3B6} File d\'attente')
                .setDescription(description)
                .addFields(
                    { name: '⏱️ Durée totale', value: `\`${formatDuration(totalDuration)}\``, inline: true },
                    { name: '\u{1F504} Boucle', value: loopStatus, inline: true },
                    { name: '\u{1F50A} Volume', value: `\`${player.volume}%\``, inline: true },
                )
                .setFooter({ text: `Page ${validPage}/${totalPages} • ${queue.size + (currentTrack ? 1 : 0)} musique(s) au total` })
                .setTimestamp();

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[Queue Error]', error);
            await interaction.editReply('❌ Erreur lors de l\'affichage de la file.');
        }
    },
};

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
