const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const music = require('../lib/music');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('play')
        .setDescription('Joue une musique YouTube (téléchargement auto)')
        .addStringOption(option =>
            option.setName('query')
                .setDescription('Nom ou URL YouTube / Deezer / Spotify')
                .setRequired(true),
        ),

    async execute(interaction) {
        const query = interaction.options.getString('query');

        const voiceChannel = interaction.member?.voice?.channel;
        if (!voiceChannel) {
            return interaction.reply({ content: '❌ Rejoins un salon vocal d\'abord !', flags: MessageFlags.Ephemeral });
        }

        const perms = voiceChannel.permissionsFor(interaction.client.user);
        if (!perms?.has('Connect') || !perms?.has('Speak')) {
            return interaction.reply({ content: '❌ Je n\'ai pas les permissions pour rejoindre ce salon.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply();

        try {
            await interaction.editReply('\u{1F50D} Recherche en cours...');
            const info = await music.getTrackInfo(query);
            if (!info) return interaction.editReply('❌ Aucun résultat trouvé pour cette recherche.');

            const skipReason = music.checkTrack(info);
            if (skipReason) return interaction.editReply(skipReason);

            const playerOptions = {
                guildId: interaction.guildId,
                textId: interaction.channelId,
                voiceId: voiceChannel.id,
            };
            await music.getOrCreatePlayer(interaction.client, playerOptions);

            await interaction.editReply(`⬇️ Préparation de **${info.title}**...`);
            await music.ensureDownloaded(info);

            music.cleanCache();

            const player = await music.getOrCreatePlayer(interaction.client, playerOptions);
            await music.enqueueTrack(interaction.client, player, info, interaction.user);

            const embed = new EmbedBuilder()
                .setColor('#0099FF')
                .setTitle('\u{1F3B5} Musique ajoutée à la file')
                .setDescription(`**${info.title}**`)
                .addFields(
                    { name: '\u{1F3A4} Artiste', value: info.author || 'Inconnu', inline: true },
                    { name: '⏱ Durée', value: music.formatDuration(info.duration), inline: true },
                    { name: '\u{1F4E6} Source', value: '\u{1F4E5} Cache local', inline: true },
                )
                .setFooter({ text: `Demandé par ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() });

            await interaction.editReply({ content: null, embeds: [embed] });
        }
        catch (error) {
            if (error instanceof music.TrackSkipError) {
                return interaction.editReply(error.message);
            }
            console.error('[Play Error]', error);
            const msg = error.message?.substring(0, 200) || 'Erreur inconnue';
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply(`❌ Erreur : ${msg}`);
            }
        }
    },
};
