const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('last')
        .setDescription('Rejoue la musique précédente'),

    async execute(interaction) {
        if (!interaction.member.voice.channel) {
            return interaction.reply({ content: '❌ Tu dois être dans un salon vocal !', ephemeral: true });
        }

        await interaction.deferReply();

        try {
            const kazagumo = interaction.client.kazagumo;
            const player = kazagumo.players.get(interaction.guildId);

            if (!player) {
                return interaction.editReply('❌ Aucune session musicale active.');
            }

            const history = player.data.get('history') || [];
            if (history.length === 0) {
                return interaction.editReply('❌ Aucune musique précédente dans l\'historique.');
            }

            const lastTrack = history.pop();
            player.data.set('history', history);

            const result = await kazagumo.search(lastTrack.uri || lastTrack.title, {
                requester: interaction.user,
            });

            if (!result.tracks.length) {
                return interaction.editReply('❌ Impossible de retrouver la musique précédente.');
            }

            const track = result.tracks[0];
            player.queue.unshift(track);

            if (player.playing) {
                player.skip();
            } else {
                player.play();
            }

            const embed = new EmbedBuilder()
                .setColor('#3498DB')
                .setTitle('⏮️ Musique précédente')
                .setDescription(`**[${track.title}](${track.uri})** va être rejouée.`)
                .setThumbnail(track.thumbnail || null)
                .setFooter({ text: `Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[Last Error]', error);
            await interaction.editReply('❌ Erreur lors de la lecture de la musique précédente.');
        }
    },
};
