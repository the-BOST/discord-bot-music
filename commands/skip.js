const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('skip')
        .setDescription('Passe à la musique suivante'),

    async execute(interaction) {
        if (!interaction.member.voice.channel) {
            return interaction.reply({ content: '❌ Tu dois être dans un salon vocal !', ephemeral: true });
        }

        await interaction.deferReply();

        try {
            const player = interaction.client.kazagumo.players.get(interaction.guildId);
            if (!player || !player.queue.current) {
                return interaction.editReply('❌ Aucune musique en cours de lecture.');
            }

            const currentTrack = player.queue.current;
            player.skip();

            const embed = new EmbedBuilder()
                .setColor('#FF6B6B')
                .setTitle('⏭️ Musique passée')
                .setDescription(`**${currentTrack.title}** a été passée.`)
                .setFooter({ text: `Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[Skip Error]', error);
            await interaction.editReply('❌ Erreur lors du skip.');
        }
    },
};
