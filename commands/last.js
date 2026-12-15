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
            const player = interaction.client.player.players.get(interaction.guildId);

            if (!player) {
                return interaction.editReply('❌ Aucune session musicale active.');
            }

            const previous = player.queue.previous;
            if (previous.length === 0) {
                return interaction.editReply('❌ Aucune musique précédente dans l\'historique.');
            }

            const lastTrack = previous.shift();
            player.play(lastTrack);

            const embed = new EmbedBuilder()
                .setColor('#3498DB')
                .setTitle('⏮️ Musique précédente')
                .setDescription(`**${lastTrack.title}** va être rejouée.`)
                .setFooter({ text: `Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[Last Error]', error);
            await interaction.editReply('❌ Erreur lors de la lecture de la musique précédente.');
        }
    },
};
