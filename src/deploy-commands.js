import { REST, Routes } from 'discord.js';
import { assertRequiredEnv, config } from './config.js';
import { commands } from './commands.js';

assertRequiredEnv(['DISCORD_TOKEN', 'DISCORD_CLIENT_ID']);

const rest = new REST({ version: '10' }).setToken(config.discordToken);
const body = commands.map((cmd) => cmd.toJSON());

try {
  if (config.discordGuildId) {
    await rest.put(
      Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId),
      { body }
    );
    console.log(
      `Slash commands registrados no servidor ${config.discordGuildId} (${body.length} comandos).`
    );
  } else {
    await rest.put(Routes.applicationCommands(config.discordClientId), { body });
    console.log(`Slash commands registrados globalmente (${body.length} comandos).`);
  }
} catch (err) {
  console.error('Falha ao registrar slash commands:', err);
  process.exit(1);
}
