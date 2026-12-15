const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const webpanel = require('../lib/webpanel');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('adminpanel')
        .setDescription('Donne le lien secret du panel web de gestion des playlists (owner uniquement)')
        .addBooleanOption(option =>
            option.setName('nouveau_lien')
                .setDescription('Génère un nouveau lien secret (l\'ancien ne marchera plus)')
                .setRequired(false),
        ),

    async execute(interaction) {
        if (interaction.user.id !== interaction.client.config.ownerId) {
            return interaction.reply({ content: '⛔ Cette commande est réservée au propriétaire du bot.', flags: MessageFlags.Ephemeral });
        }

        const regenerate = interaction.options.getBoolean('nouveau_lien') ?? false;
        if (regenerate) webpanel.getToken(interaction.client.db, true);

        const urls = webpanel.getPanelUrls(interaction.client);

        const embed = new EmbedBuilder()
            .setColor('#A238FF')
            .setTitle('\u{1F39B}️ Panel web des playlists')
            .setDescription([
                regenerate ? '\u{1F504} **Nouveau lien généré**, l\'ancien est désactivé.\n' : '',
                ...urls.map(u => `**${u.label}**\n${u.url}`),
                '',
                '⚠️ Pas de mot de passe : **ce lien est la clé**, ne le partage pas.',
                'S\'il fuite : `/adminpanel nouveau_lien:True`.',
            ].join('\n'))
            .setFooter({ text: 'Visible uniquement par toi' });

        await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    },
};
