import { activity } from "./pgStore.js";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags
} from "discord.js";
import { ids, ticketTypes } from "./config.js";
import { hasStaffRole, hasQualityRole, replySafe } from "./permissions.js";
import { updateQueueList } from "./queue.js";


const CLAIM_MARKER_REGEX = /\s*\[CLAIMED_BY:(\d+)\]\s*$/i;
const NUMBERED_CHANNEL_REGEX = /^(.+?)-(\d+)(?:-(.+))?$/i;
const ticketQuestions = {
  livery: ["Lore or IRL based?", "Department Names for Product", "Quantity", "Details"],
  eup: ["Lore or IRL based?", "Department Names for Product", "What Items", "Details"],
  media: ["How Long for the Video", "What type of video"]
};

function sanitizeChannelPart(value = "") {
  return String(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "") || "artist";
}

function getTicketTypeFromCategory(channel) {
  return Object.entries(ticketTypes).find(([, config]) => config.categoryId === channel?.parentId)?.[0] || null;
}

function getCompletedTicketType(channel) {
  if (channel?.parentId !== ids.completedTicketCategory) return null;

  const match = channel.name?.match(/^done-([a-z0-9_-]+)-(\d+)(?:-.+)?$/i);
  const type = match?.[1]?.toLowerCase();
  return type && ticketTypes[type] ? type : null;
}

function getTicketType(channel) {
  return getTicketTypeFromCategory(channel) || getCompletedTicketType(channel);
}

function getClaimSuffix(channelName) {
  return channelName?.match(NUMBERED_CHANNEL_REGEX)?.[3] || null;
}

function removeClaimSuffix(channelName) {
  const match = channelName?.match(NUMBERED_CHANNEL_REGEX);
  return match ? `${match[1]}-${match[2]}` : channelName;
}

function formatSequenceNumber(number, existingWidths = []) {
  const width = Math.max(2, ...existingWidths, String(number).length);
  return String(number).padStart(width, "0");
}

function getClaimedUserId(channel) {
  return channel?.topic?.match(CLAIM_MARKER_REGEX)?.[1] || null;
}

function canManageTickets(interaction) {
  return hasStaffRole(interaction.member) || interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages);
}

export async function claimTicket(interaction) {
  const channel = interaction.channel;
  if (!isTicketChannel(channel)) {
    return replySafe(interaction, { content: "This command can only be used inside a ticket channel.", ephemeral: true });
  }

  if (!canManageTickets(interaction)) {
    return replySafe(interaction, { content: "Only staff or moderators can claim tickets.", ephemeral: true });
  }

  const claimedUserId = getClaimedUserId(channel);
  if (claimedUserId) {
    if (claimedUserId === interaction.user.id) {
      return replySafe(interaction, { content: "You have already claimed this ticket.", ephemeral: true });
    }

    return replySafe(interaction, {
      content: `This ticket has already been claimed by <@${claimedUserId}>.`,
      ephemeral: true
    });
  }

  await interaction.deferReply();

  const baseTopic = (channel.topic || "Ticket").replace(CLAIM_MARKER_REGEX, "").trim();
  const artistName = sanitizeChannelPart(interaction.user.username);
  const unclaimedName = removeClaimSuffix(channel.name);
  const claimedName = `${unclaimedName}-${artistName}`.slice(0, 100);

  await channel.setTopic(`${baseTopic} [CLAIMED_BY:${interaction.user.id}]`, `Ticket claimed by ${interaction.user.tag}`);
  activity(interaction, "claim");
  if (channel.name !== claimedName) {
    await channel.setName(claimedName, `Ticket claimed by ${interaction.user.tag}`);
  }

  const embed = new EmbedBuilder()
    .setColor(0x57F287)
    .setTitle("Ticket Claimed")
    .setDescription(`${interaction.user} has claimed this ticket and will assist you.`)
    .setTimestamp();

  return replySafe(interaction, { embeds: [embed] });
}

export async function unclaimTicket(interaction) {
  const channel = interaction.channel;
  if (!isTicketChannel(channel)) {
    return replySafe(interaction, { content: "This command can only be used inside a ticket channel.", ephemeral: true });
  }

  if (!canManageTickets(interaction)) {
    return replySafe(interaction, { content: "Only staff or moderators can unclaim tickets.", ephemeral: true });
  }

  const claimedUserId = getClaimedUserId(channel);
  if (!claimedUserId) {
    return replySafe(interaction, { content: "This ticket is not currently claimed.", ephemeral: true });
  }

  await interaction.deferReply();

  const baseTopic = (channel.topic || "Ticket").replace(CLAIM_MARKER_REGEX, "").trim();
  await channel.setTopic(baseTopic || null, `Ticket unclaimed by ${interaction.user.tag}`);

  const unclaimedName = removeClaimSuffix(channel.name);
  if (channel.name !== unclaimedName) {
    await channel.setName(unclaimedName, `Ticket unclaimed by ${interaction.user.tag}`);
  }

  const embed = new EmbedBuilder()
    .setColor(0xFEE75C)
    .setTitle("Ticket Unclaimed")
    .setDescription(`${interaction.user} released this ticket. It is available for another staff member.`)
    .setTimestamp();

  return replySafe(interaction, { embeds: [embed] });
}

export function ticketMenuRow() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("ticket_select")
      .setPlaceholder("Please select from the following")
      .addOptions(Object.entries(ticketTypes).map(([value, data]) => ({ label: data.label, value, emoji: data.emoji })))
  );
}

export function closeTicketRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("ticket_close").setLabel("Close Ticket").setEmoji("🔒").setStyle(ButtonStyle.Danger)
  );
}

export function isTicketChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildText) return false;
  return channel.parentId === ids.completedTicketCategory || Object.values(ticketTypes).some(type => type.categoryId === channel.parentId);
}

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function getNextNumberedChannel(guild, parentId, prefix, suffix = null, excludeChannelId = null) {
  // Force a fresh guild channel fetch so the sequence is based on the names
  // that currently exist in this exact ticket category.
  const channels = await guild.channels.fetch();
  const matches = [];
  const widths = [];
  const pattern = new RegExp(`^${escapeRegex(prefix)}-(\\d+)(?:-.+)?$`, "i");

  for (const channel of channels.values()) {
    if (!channel || channel.id === excludeChannelId || channel.parentId !== parentId) continue;

    const match = channel.name?.match(pattern);
    if (!match) continue;

    const number = Number.parseInt(match[1], 10);
    if (!Number.isSafeInteger(number)) continue;

    matches.push({ channel, number });
    widths.push(match[1].length);
  }

  const highest = matches.reduce(
    (currentHighest, entry) => (!currentHighest || entry.number > currentHighest.number ? entry : currentHighest),
    null
  );
  const next = (highest?.number ?? 0) + 1;
  const baseName = `${prefix}-${formatSequenceNumber(next, widths)}`;

  return {
    name: suffix ? `${baseName}-${suffix}`.slice(0, 100) : baseName,
    highestChannel: highest?.channel || null
  };
}

async function nextNumberedName(guild, parentId, prefix, suffix = null) {
  return (await getNextNumberedChannel(guild, parentId, prefix, suffix)).name;
}

async function nextTicketName(guild, type, parentId) {
  return nextNumberedName(guild, parentId, type);
}

export async function changeTicketStatus(interaction, status) {
  const channel = interaction.channel;
  if (!isTicketChannel(channel)) {
    return replySafe(interaction, { content: "This command can only be used inside a ticket channel.", ephemeral: true });
  }

  if (!canManageTickets(interaction)) {
    return replySafe(interaction, { content: "Only staff or moderators can change ticket status.", ephemeral: true });
  }

  const ticketType = getTicketType(channel);
  if (!ticketType) {
    return replySafe(interaction, { content: "I could not determine this ticket's type.", ephemeral: true });
  }

  const isCompleted = channel.parentId === ids.completedTicketCategory && channel.name.toLowerCase().startsWith(`done-${ticketType}-`);
  if (status === "done" && isCompleted) {
    return replySafe(interaction, { content: "This ticket is already marked complete.", ephemeral: true });
  }

  const currentPrefix = channel.name.match(NUMBERED_CHANNEL_REGEX)?.[1]?.toLowerCase();
  if (status !== "done" && channel.parentId !== ids.completedTicketCategory) {
    const prefix = status === "active" ? ticketType : status;
    if (currentPrefix === prefix.toLowerCase()) {
      return replySafe(interaction, { content: `This ticket is already marked ${status}.`, ephemeral: true });
    }
  }

  await interaction.deferReply();

  let destinationParentId = channel.parentId;
  let prefix = status === "active" ? ticketType : status;
  let suffix = getClaimSuffix(channel.name);

  if (status === "done") {
    destinationParentId = ids.completedTicketCategory;
    prefix = `done-${ticketType}`;
    suffix = null;

    const completedCategory = await interaction.guild.channels.fetch(destinationParentId).catch(() => null);
    if (!completedCategory || completedCategory.type !== ChannelType.GuildCategory) {
      return replySafe(interaction, {
        content: `The completed ticket category (${destinationParentId}) could not be found.`,
        ephemeral: true
      });
    }
  } else if (channel.parentId === ids.completedTicketCategory) {
    destinationParentId = ticketTypes[ticketType].categoryId;
    prefix = status === "active" ? ticketType : status;
    suffix = null;
  }

  const destination = await getNextNumberedChannel(
    interaction.guild,
    destinationParentId,
    prefix,
    suffix,
    channel.id
  );

  await channel.setName(destination.name, `Ticket marked ${status} by ${interaction.user.tag}`);

  if (channel.parentId !== destinationParentId) {
    await channel.setParent(destinationParentId, {
      lockPermissions: false,
      reason: `Ticket marked ${status} by ${interaction.user.tag}`
    });
  }

  if (destination.highestChannel) {
    await channel.setPosition(destination.highestChannel.position + 1, {
      reason: `Ticket moved into ${status} sequence by ${interaction.user.tag}`
    });
  }

  if (status === "done") activity(interaction, "done");
  const labels = { active: "Active", hold: "On Hold", done: "Complete" };
  const colors = { active: 0x5865F2, hold: 0xFEE75C, done: 0x57F287 };
  const embed = new EmbedBuilder()
    .setColor(colors[status])
    .setTitle(`Ticket Marked ${labels[status]}`)
    .setDescription(`${interaction.user} changed this ticket to **${labels[status]}**.${status === "done" ? ` It was moved to <#${destinationParentId}> as **${destination.name}**.` : ""}`)
    .setTimestamp();

  return replySafe(interaction, { embeds: [embed] });
}

export async function renameChannel(interaction) {
  const channel = interaction.channel;
  if (!channel || channel.type !== ChannelType.GuildText) {
    return replySafe(interaction, { content: "This channel cannot be renamed.", ephemeral: true });
  }

  if (!canManageTickets(interaction)) {
    return replySafe(interaction, { content: "Only staff or moderators can rename channels.", ephemeral: true });
  }

  const requestedName = interaction.options.getString("name", true);
  const newName = sanitizeChannelPart(requestedName).slice(0, 100);

  if (channel.name === newName) {
    return replySafe(interaction, { content: `This channel is already named **${newName}**.`, ephemeral: true });
  }

  await interaction.deferReply();

  const oldName = channel.name;
  await channel.setName(newName, `Channel renamed by ${interaction.user.tag}`);
  return replySafe(interaction, { content: `Renamed **#${oldName}** to **#${newName}**.` });
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function fetchAllMessages(channel) {
  const messages = [];
  let before;

  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    messages.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }

  return messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

async function createTranscript(channel) {
  const messages = await fetchAllMessages(channel);
  const rows = messages.map(message => {
    const attachments = [...message.attachments.values()]
      .map(file => `<div class="attachment"><a href="${escapeHtml(file.url)}">${escapeHtml(file.name || "Attachment")}</a></div>`)
      .join("");
    const embeds = message.embeds.length
      ? `<pre>${escapeHtml(JSON.stringify(message.embeds.map(embed => embed.toJSON()), null, 2))}</pre>`
      : "";

    return `<article class="message">
      <img class="avatar" src="${escapeHtml(message.author.displayAvatarURL({ extension: "png", size: 64 }))}" alt="">
      <div class="body">
        <div><strong>${escapeHtml(message.member?.displayName || message.author.username)}</strong> <span class="tag">${escapeHtml(message.author.tag)}</span> <time>${escapeHtml(message.createdAt.toISOString())}</time></div>
        <div class="content">${escapeHtml(message.content).replaceAll("\n", "<br>") || "<em>No text content</em>"}</div>
        ${attachments}${embeds}
      </div>
    </article>`;
  }).join("\n");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(channel.name)} Transcript</title>
<style>
body{margin:0;background:#313338;color:#dbdee1;font-family:Arial,sans-serif}.header{padding:24px;background:#2b2d31;border-bottom:1px solid #1e1f22}.wrap{max-width:1000px;margin:auto}.message{display:flex;gap:14px;padding:16px 24px}.message:hover{background:#2e3035}.avatar{width:40px;height:40px;border-radius:50%}.body{min-width:0;flex:1}.tag,time{color:#949ba4;font-size:12px}.content{margin-top:6px;line-height:1.45;word-break:break-word}.attachment a{color:#00a8fc}pre{white-space:pre-wrap;background:#1e1f22;padding:10px;border-radius:6px;overflow-wrap:anywhere}
</style></head><body><div class="header"><div class="wrap"><h1>#${escapeHtml(channel.name)}</h1><div>${messages.length} messages • Generated ${escapeHtml(new Date().toISOString())}</div><div>${escapeHtml(channel.topic || "No ticket topic")}</div></div></div><main class="wrap">${rows || "<p>No messages found.</p>"}</main></body></html>`;

  return new AttachmentBuilder(Buffer.from(html, "utf8"), { name: `${channel.name}-transcript.html` });
}

export async function closeTicket(interaction, client) {
  const channel = interaction.channel;
  const isQuality = channel?.parentId === ids.qualityCategory && channel?.topic?.startsWith("[QC:");
  if (!isTicketChannel(channel) && !isQuality) {
    return replySafe(interaction, { content: "This command can only be used inside a ticket channel.", ephemeral: true });
  }

  if (isQuality && !hasQualityRole(interaction.member)) {
    return replySafe(interaction, { content: "Only Quality Control Management can close this ticket.", ephemeral: true });
  }

  const isOwner = channel.topic?.includes(`(${interaction.user.id})`);
  if (!isQuality && !hasStaffRole(interaction.member) && !isOwner) {
    return replySafe(interaction, { content: "Only staff or the ticket opener can close this ticket.", ephemeral: true });
  }

  await replySafe(interaction, { content: "Creating the transcript and closing this ticket..." });

  const transcriptChannel = await interaction.guild.channels.fetch(ids.ticketTranscriptChannel).catch(() => null);
  if (!transcriptChannel?.isTextBased()) {
    await interaction.followUp({ content: "The transcript channel could not be found, so this ticket was not deleted.", ephemeral: true }).catch(() => {});
    return;
  }

  try {
    const transcript = await createTranscript(channel);
    const embed = new EmbedBuilder()
      .setColor(0x2B2D31)
      .setTitle(`Ticket Closed: ${channel.name}`)
      .addFields(
        { name: "Closed By", value: `${interaction.user} (${interaction.user.tag})`, inline: true },
        { name: "Channel", value: `#${channel.name}`, inline: true },
        { name: "Ticket Topic", value: channel.topic || "None" }
      )
      .setTimestamp();

    await transcriptChannel.send({ embeds: [embed], files: [transcript] });
    await channel.delete(`Ticket closed by ${interaction.user.tag}`);
    await updateQueueList(client).catch(() => {});
  } catch (error) {
    console.error("Failed to close ticket:", error);
    await interaction.followUp({ content: `Could not close the ticket: ${error.message}`, ephemeral: true }).catch(() => {});
  }
}

export async function addUserToTicket(interaction) {
  const channel = interaction.channel;
  if (!isTicketChannel(channel)) {
    return interaction.reply({ content: "This command can only be used inside a ticket channel.", ephemeral: true });
  }

  if (!hasStaffRole(interaction.member)) {
    return interaction.reply({ content: "Only staff can add users to tickets.", ephemeral: true });
  }

  const user = interaction.options.getUser("user", true);
  await channel.permissionOverwrites.edit(user.id, {
    ViewChannel: true,
    SendMessages: true,
    ReadMessageHistory: true,
    AttachFiles: true,
    EmbedLinks: true
  }, { reason: `Added to ticket by ${interaction.user.tag}` });

  await interaction.reply({ content: `${user} has been added to this ticket.` });
}

export async function postTicketMenu(interaction) {
  const embed = new EmbedBuilder()
    .setColor(0x0049fd)
    .setTitle("PGraphix Studio | Ticket Center")
    .setDescription("If you wish to order a commission, order a product, or need support, this is the place to go! Select the desired ticket type from the dropdown menu!")
    .setFooter({ text: "PG Studios" })
    .setImage("attachment://logo.png");

  await interaction.channel.send({ embeds: [embed], components: [ticketMenuRow()] });
  await interaction.reply({ content: "Ticket menu posted.", ephemeral: true });
}

export async function createTicket(interaction) {
  const type = interaction.values[0];
  const config = ticketTypes[type];
  if (!Object.hasOwn(ticketTypes, type)) return replySafe(interaction, { content: "Unknown ticket type.", ephemeral: true });

  const modal = new ModalBuilder().setCustomId(`ticket_questions:${type}`).setTitle(`${config.label} Questions`);
  for (const [index, question] of (ticketQuestions[type] ?? []).entries()) {
    modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId(`answer_${index}`)
      .setLabel(question)
      .setStyle(question === "Details" ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setMaxLength(1024)
      .setRequired(true)));
  }
  modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
    .setCustomId("contact_email")
    .setLabel("Email address")
    .setPlaceholder("you@example.com")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(254)
    .setRequired(true)));
  return interaction.showModal(modal);
}

export async function handleTicketModal(interaction, client) {
  const type = interaction.customId.slice("ticket_questions:".length);
  if (!Object.hasOwn(ticketTypes, type)) return replySafe(interaction, { content: "Unknown ticket type.", ephemeral: true });
  const email = interaction.fields.fields.get("contact_email")?.value?.trim() ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return replySafe(interaction, { content: "Please open the ticket form again and enter an email address, such as you@example.com.", ephemeral: true });
  }
  const answers = (ticketQuestions[type] ?? []).map((question, index) => ({
    name: question,
    value: interaction.fields.getTextInputValue(`answer_${index}`)
  }));
  return openTicket(interaction, client, type, answers, email);
}

async function openTicket(interaction, client, type, answers, email) {
  const config = ticketTypes[type];

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guild = interaction.guild;
  const category = await guild.channels.fetch(config.categoryId).catch(() => null);
  if (!category) return replySafe(interaction, { content: "That ticket category could not be found.", ephemeral: true });
  const pingRole = await guild.roles.fetch(ids.ticketPingRole).catch(() => null);
  if (!pingRole) {
    return replySafe(interaction, {
      content: `The ticket ping role (${ids.ticketPingRole}) could not be found in this server. Please check TICKET_PING_ROLE_ID before opening a ticket.`,
      ephemeral: true
    });
  }
  for (const roleId of config.accessRoleIds) {
    if (!await guild.roles.fetch(roleId).catch(() => null)) {
      return replySafe(interaction, {
        content: `A staff access role (${roleId}) for ${config.label} could not be found in this server. Please update the ticket configuration.`,
        ephemeral: true
      });
    }
  }

  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
    { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.MentionEveryone] }
  ];

  for (const roleId of new Set([...config.accessRoleIds, pingRole.id])) {
    overwrites.push({ id: roleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] });
  }

  const name = await nextTicketName(guild, type, config.categoryId);
  const channel = await guild.channels.create({
    name,
    type: ChannelType.GuildText,
    parent: config.categoryId,
    permissionOverwrites: overwrites,
    topic: `${config.label} opened by ${interaction.user.tag} (${interaction.user.id})`
  });

  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle(`${config.emoji} ${config.label}`)
    .setDescription(`${interaction.user}, thank you for opening a ticket. ${answers.length ? "Your answers are below; staff will assist you." : "Please explain what you need and staff will assist you."}`)
    .addFields({ name: "Opened By", value: `${interaction.user}`, inline: true }, { name: "Ticket Type", value: config.label, inline: true })
    .setTimestamp();

  if (answers.length) embed.addFields(answers);
  embed.addFields({ name: "Email address", value: email });
  const openingMessage = await channel.send({
    content: `${interaction.user} <@&${ids.ticketPingRole}>`,
    allowedMentions: { users: [interaction.user.id], roles: [ids.ticketPingRole] },
    embeds: [embed],
    components: [closeTicketRow()]
  });
  let pinError = null;
  try {
    await openingMessage.pin();
  } catch (error) {
    pinError = error;
    console.error(`Could not pin opening message in ${channel.id}:`, error);
  }
  await replySafe(interaction, {
    content: `Created your ticket: ${channel}${pinError ? ". I could not pin the opening message; please give the bot Manage Messages in this channel." : ""}`,
    ephemeral: true
  });
  await updateQueueList(client);
}
