
const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    EmbedBuilder,
    Events
} = require('discord.js');

const fs = require('node:fs');
const path = require('node:path');

// Configuration Storage
const file = path.join(__dirname, 'PGScamCatcher-data.json');

let settings = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : {};

const save = () => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(settings, null, 2));
    fs.renameSync(file + '.tmp', file);
};

// Embed Branding
const brand = () => new EmbedBuilder()
    .setColor(0x2563EB)
    .setFooter({ text: 'PGraphix Studio, LLC' })
    .setTimestamp();

function buildWarning(cfg) {
    return brand()
        .setColor(0xED4245)
        .setDescription(
            'This channel is a security trap designed to detect spam and malicious accounts.\n\n' +
            '**Do not send any messages in this channel.** Sending a message will result in an automatic softban. You will be removed from the server, your recent messages will be deleted, and you will be allowed to rejoin.\n\n' +
            'If you need assistance, contact our staff team elsewhere.'
        )
        .addFields({ name: 'Total Scams Stopped', value: String(cfg.totalScamsStopped ?? 0) });
}

// Serialize warning edits per guild so simultaneous detections cannot overwrite newer counts.
const warningUpdates = new Map();
function updateWarning(guild, cfg) {
    const previous = warningUpdates.get(guild.id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
        if (!cfg.warningMessageId || !cfg.channel) return;
        const channel = await guild.channels.fetch(cfg.channel);
        const warning = await channel.messages.fetch(cfg.warningMessageId);
        await warning.edit({ embeds: [buildWarning(cfg)] });
    }).catch(e => console.error('[PGScamCatcher] Warning update failed:', e.message));
    warningUpdates.set(guild.id, next);
    return next.finally(() => {
        if (warningUpdates.get(guild.id) === next) warningUpdates.delete(guild.id);
    });
}

// Slash Commands
const data = new SlashCommandBuilder()
    .setName('scamcatcher')
    .setDescription('Manage PGScamCatcher')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)

    .addSubcommand(s => s
        .setName('setup')
        .setDescription('Set trap channel and post warning')
        .addChannelOption(o => o
            .setName('channel')
            .setDescription('Trap channel')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
    )

    .addSubcommand(s => s
        .setName('logs')
        .setDescription('Set logging channel')
        .addChannelOption(o => o
            .setName('channel')
            .setDescription('Moderation logs')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
    )

    .addSubcommand(s => s
        .setName('disable')
        .setDescription('Disable the trap')
    )

    .addSubcommand(s => s
        .setName('status')
        .setDescription('Show configuration')
    );

// Slash Command Handler
async function execute(i) {
    if (
        !i.inGuild() ||
        !i.memberPermissions?.has(PermissionFlagsBits.Administrator)
    ) {
        return i.reply({
            content: 'Administrator permission required.',
            ephemeral: true
        });
    }

    await i.deferReply({ ephemeral: true });

    const cfg = settings[i.guildId] ??= {};
    const sub = i.options.getSubcommand();
    const channel = i.options.getChannel('channel');

    const me = i.guild.members.me
        ?? await i.guild.members.fetchMe();

    if (
        channel &&
        !channel.permissionsFor(me)?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks
        ])
    ) {
        return i.editReply(
            'I need View Channel, Send Messages and Embed Links in that channel.'
        );
    }

    // Setup Command
    if (sub === 'setup') {
        if (channel.id === cfg.logs) {
            return i.editReply(
                'The trap and logs must be separate channels.'
            );
        }

        if (
            !me.permissions.has(PermissionFlagsBits.BanMembers) ||
            !channel.permissionsFor(me)?.has(
                PermissionFlagsBits.ManageMessages
            )
        ) {
            return i.editReply(
                'I need Ban Members and Manage Messages permissions.'
            );
        }

        const warning = await channel.send({ embeds: [buildWarning(cfg)] });
        cfg.warningMessageId = warning.id;
        cfg.channel = channel.id;
        cfg.enabled = true;

        save();
    }

    // Logging Command
    else if (sub === 'logs') {
        if (channel.id === cfg.channel) {
            return i.editReply(
                'Choose a channel separate from the trap.'
            );
        }

        cfg.logs = channel.id;
        save();
    }

    // Disable Command
    else if (sub === 'disable') {
        cfg.enabled = false;
        save();
    }

    // Configuration Embed
    return i.editReply({
        embeds: [
            brand()
                .setTitle('PGScamCatcher Configuration')
                .addFields(
                    {
                        name: 'Status',
                        value: cfg.enabled
                            ? 'Enabled'
                            : 'Disabled'
                    },
                    {
                        name: 'Trap channel',
                        value: cfg.channel
                            ? `<#${cfg.channel}>`
                            : 'Not set'
                    },
                    {
                        name: 'Total Scams Stopped',
                        value: String(cfg.totalScamsStopped ?? 0)
                    },
                    {
                        name: 'Logs',
                        value: cfg.logs
                            ? `<#${cfg.logs}>`
                            : 'Not set'
                    }
                )
        ]
    });
}

// Prevent Duplicate Event Listeners
const installed = new WeakSet();

// ScamCatcher Detection System
function install(client) {
    if (installed.has(client)) return;

    installed.add(client);

    const pending = new Set();

    client.on(Events.MessageCreate, async m => {
        const cfg = settings[m.guildId];

        // Ignore Unconfigured Channels, Bots and Webhooks
        if (
            !m.guild ||
            !cfg?.enabled ||
            m.channelId !== cfg.channel ||
            m.author.bot ||
            m.webhookId
        ) {
            return;
        }

        const key = `${m.guildId}:${m.author.id}`;

        // Prevent Duplicate Punishments
        if (pending.has(key)) return;

        pending.add(key);

        try {
            const member = m.member
                ?? await m.guild.members.fetch(m.author.id);

            // Exempt Administrators
            if (
                member.permissions.has(
                    PermissionFlagsBits.Administrator
                )
            ) {
                return;
            }

            let result;
            let banned = false;

            // Ban User and Delete 24 Hours of Messages
            try {
                if (!member.bannable) {
                    throw new Error(
                        'Missing permission or role hierarchy'
                    );
                }

                await member.ban({
                    deleteMessageSeconds: 86400,
                    reason: 'Security trap: automatic softban'
                });

                banned = true;

            } catch (e) {
                result = `Softban failed (ban): ${e.message}`;
            }

            // Ensure Triggering Message Is Deleted
            try {
                await m.delete();

            } catch (e) {
                if (e.code !== 10008) {
                    console.error(
                        '[PGScamCatcher] Delete failed:',
                        e.message
                    );
                }
            }

            // Immediately Unban User
            if (banned) {
                let lastError;

                // Retry Failed Unban Requests
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        await m.guild.members.unban(
                            m.author.id,
                            'Security trap: completing softban'
                        );

                        lastError = null;
                        break;

                    } catch (e) {
                        // User Is Already Unbanned
                        if (e.code === 10026) {
                            lastError = null;
                            break;
                        }

                        lastError = e;

                        if (attempt < 2) {
                            await new Promise(resolve =>
                                setTimeout(
                                    resolve,
                                    1000 * (attempt + 1)
                                )
                            );
                        }
                    }
                }

                result = lastError
                    ? `URGENT: Unban failed; manually unban ${m.author.id}: ${lastError.message}`
                    : 'Softbanned (24-hour message cleanup requested; user unbanned)';

                if (!lastError) {
                    cfg.totalScamsStopped = (cfg.totalScamsStopped ?? 0) + 1;
                    try {
                        save();
                    } catch (e) {
                        console.error('[PGScamCatcher] Counter save failed:', e.message);
                    }
                    await updateWarning(m.guild, cfg);
                }
            }

            // Moderation Log Embed
            const embed = brand()
                .setColor(0xED4245)
                .setTitle('Security Trap Triggered')
                .addFields(
                    {
                        name: 'Account',
                        value: `${m.author.tag} (${m.author.id})`
                    },
                    {
                        name: 'Channel',
                        value: `<#${m.channelId}>`
                    },
                    {
                        name: 'Action',
                        value: result.slice(0, 1024)
                    },
                    {
                        name: 'Account created',
                        value: `<t:${Math.floor(
                            m.author.createdTimestamp / 1000
                        )}:R>`
                    },
                    {
                        name: 'Message',
                        value: (
                            m.content ||
                            '[Unavailable or attachment only]'
                        ).slice(0, 1000)
                    }
                );

            // Send Moderation Log
            if (cfg.logs) {
                const log = await m.guild.channels.fetch(
                    cfg.logs
                );

                if (log?.isTextBased()) {
                    await log.send({
                        embeds: [embed],
                        allowedMentions: {
                            parse: []
                        }
                    });
                }
            }

            console.log(
                '[PGScamCatcher]',
                key,
                result
            );

        } catch (e) {
            console.error('[PGScamCatcher]', e);

        } finally {
            pending.delete(key);
        }
    });
}

// Module Exports
module.exports = {
    data,
    execute,
    install
};
