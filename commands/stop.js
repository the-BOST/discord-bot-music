const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('stop')
        .setDescription('Arrête la musique et vide la file d\'attente'),

    async execute(interaction) {
        if (!interaction.member.voice.channel) {
            return interaction.reply({ content: '❌ Tu dois être dans un salon vocal !', ephemeral: true });
        }

        await interaction.deferReply();

        try {
            const player = interaction.client.kazagumo.players.get(interaction.guildId);
            if (!player) {
                return interaction.editReply('❌ Aucune session musicale active.');
            }

            const queueSize = player.queue.size;
            player.destroy();

            const embed = new EmbedBuilder()
                .setColor('#E74C3C')
                .setTitle('⏹️ Musique arrêtée')
                .setDescription(`La lecture a été arrêtée et ${queueSize} musique(s) ont été retirées de la file.`)
                .setFooter({ text: `Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[Stop Error]', error);
            await interaction.editReply('❌ Erreur lors de l\'arrêt.');
        }
    },
};
