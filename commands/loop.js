const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('loop')
        .setDescription('Active/désactive la boucle sur la musique ou la file')
        .addStringOption(option =>
            option.setName('mode')
                .setDescription('Type de boucle')
                .setRequired(true)
                .addChoices(
                    { name: '\u{1F502} Musique actuelle', value: 'track' },
                    { name: '\u{1F501} File entière', value: 'queue' },
                    { name: '❌ Désactiver', value: 'off' },
                ),
        )
        .addIntegerOption(option =>
            option.setName('nombre')
                .setDescription('Nombre de répétitions (optionnel, par défaut: infini)')
                .setMinValue(1)
                .setMaxValue(100)
                .setRequired(false),
        ),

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

            const mode = interaction.options.getString('mode');
            const repeatCount = interaction.options.getInteger('nombre');

            let emoji, text;

            switch (mode) {
                case 'track':
                    player.setLoop('track');
                    emoji = '\u{1F502}';
                    text = 'Boucle sur la **musique actuelle**';
                    break;
                case 'queue':
                    player.setLoop('queue');
                    emoji = '\u{1F501}';
                    text = 'Boucle sur la **file entière**';
                    break;
                case 'off':
                    player.setLoop('none');
                    emoji = '❌';
                    text = 'Boucle **désactivée**';
                    break;
            }

            if (repeatCount && mode !== 'off') {
                player.data.set('loopCount', repeatCount);
                player.data.set('currentLoopCount', 0);
                text += ` (${repeatCount} fois)`;
            } else if (mode !== 'off') {
                player.data.delete('loopCount');
                player.data.delete('currentLoopCount');
                text += ' (infini)';
            }

            const embed = new EmbedBuilder()
                .setColor('#9B59B6')
                .setTitle(`${emoji} Mode boucle`)
                .setDescription(text)
                .setFooter({ text: `Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

            await interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[Loop Error]', error);
            await interaction.editReply('❌ Erreur lors du changement de mode.');
        }
    },
};
