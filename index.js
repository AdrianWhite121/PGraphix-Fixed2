import { startBusiness } from "./pgBusiness.js";

import "dotenv/config";
import { ensureQualityPanel } from "./qualityControl.js";
import { ActivityType, Client, GatewayIntentBits, Partials } from "discord.js";
import { TOKEN, intervals } from "./config.js";
import { registerCommands } from "./registerCommands.js";
import { registerInteractionHandler } from "./interactions.js";
import { registerWelcome } from "./welcome.js";
import { registerQueueEvents, updateQueueList } from "./queue.js";
import { registerServerLogs } from "./serverLogs.js";
import scamcatcher from "./PGScamCatcher.cjs";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration
  ],
  partials: [
    Partials.Channel,
    Partials.Message,
    Partials.GuildMember,
    Partials.User
  ]
});

registerWelcome(client);
registerQueueEvents(client);
registerInteractionHandler(client);
registerServerLogs(client);

// PGScamCatcher
scamcatcher.install(client);

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName !== "scamcatcher") return;

  try {
    await scamcatcher.execute(interaction);
  } catch (error) {
    console.error("[PGScamCatcher] Interaction error:", error);

    const response = {
      content: "An error occurred while executing ScamCatcher.",
      ephemeral: true
    };

    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({
          content: response.content
        });
      } else {
        await interaction.reply(response);
      }
    } catch (replyError) {
      console.error("[PGScamCatcher] Reply error:", replyError);
    }
  }
});

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`Received ${signal}; shutting down Discord client cleanly.`);

  try {
    client.destroy();
  } finally {
    process.exit(0);
  }
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

client.once("ready", async () => {
  console.log(`Logged in as ${client.user.tag}`);

  await registerCommands(client).catch(error =>
    console.error("Failed to register slash commands:", error.message)
  );

  client.user.setPresence({
    status: "online",
    activities: [
      {
        name: "PGraphix Studio",
        type: ActivityType.Watching
      }
    ]
  });

  await ensureQualityPanel(client).catch(error =>
    console.error("Failed to post quality control panel:", error)
  );

  startBusiness(client);
  await updateQueueList(client);

  setInterval(
    () => updateQueueList(client),
    intervals.queueUpdateMs
  );
});

if (!TOKEN) {
  console.error(
    "Missing Discord token. Set DISCORD_TOKEN or TOKEN in your environment variables."
  );

  process.exit(1);
}

client.login(TOKEN);
