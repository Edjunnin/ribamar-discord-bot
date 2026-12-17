import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  PermissionFlagsBits,
} from 'discord.js';
import { assertRequiredEnv, config } from './config.js';
import { ConversationMemory } from './memory.js';
import { PersistentMemory } from './persistent-memory.js';
import { askGemini, GeminiError } from './gemini.js';
import { SAFE_MENTIONS, splitMessage, UserRateLimiter } from './utils.js';
import { VoiceManager } from './voice.js';

assertRequiredEnv(['DISCORD_TOKEN', 'GEMINI_API_KEY']);

let activeModel = config.geminiModel;

const memory = new ConversationMemory({
  maxMessages: config.maxHistoryMessages,
  ttlMs: config.historyTtlMs,
});

const persistentMemory = new PersistentMemory({ dataDir: config.dataDir });

function getTextSystemPrompt() {
  return persistentMemory.getMode() === 'obediente' ? config.systemPromptObediente : config.systemPrompt;
}

function maybeRememberFact(guildId, authorLabel, text) {
  const m = (text || '').match(/\b(?:lembra|lembre|anota|anote|guarda|guarde)\s+(?:que\s+)?(.{3,220})$/i);
  if (!m) return null;
  const fact = m[1].trim().replace(/[.?!]+$/, '');
  if (!fact) return null;
  return persistentMemory.addFact({ text: `${authorLabel}: ${fact}`, author: authorLabel, guildId });
}

const rateLimiter = new UserRateLimiter(config.cooldownMs);

const pruneInterval = setInterval(() => {
  memory.pruneExpired();
}, 5 * 60 * 1000);
pruneInterval.unref();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel],
});

const voiceManager = new VoiceManager({ config, persistentMemory });

client.once(Events.ClientReady, (readyClient) => {
  console.log(
    `Bot online como ${readyClient.user.tag} | Chat: ${activeModel} | Call Live: ${config.geminiLiveModel} (${config.geminiLiveVoice})`
  );
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  voiceManager.handleVoiceStateUpdate(oldState, newState);
});

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

async function extractMessageImages(message) {
  const attachments = [...message.attachments.values()]
    .filter((att) => {
      const ct = att.contentType?.split(';')[0]?.trim().toLowerCase();
      return ct && ALLOWED_IMAGE_TYPES.has(ct) && att.size <= MAX_IMAGE_BYTES;
    })
    .slice(0, 2);

  if (attachments.length === 0) return [];

  const images = [];
  for (const att of attachments) {
    try {
      const res = await fetch(att.url, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_IMAGE_BYTES) continue;
      images.push({
        mimeType: att.contentType.split(';')[0].trim().toLowerCase(),
        base64: buf.toString('base64'),
      });
    } catch {
      // ignora anexo que falhar
    }
  }
  return images;
}

async function runAiQuery({ channelId, guildId, userId, authorLabel, prompt, images = [], saveToHistory }) {
  const history = saveToHistory ? memory.getHistory(channelId) : [];
  const formattedPrompt = `${authorLabel}: ${prompt}`;

  maybeRememberFact(guildId, authorLabel, prompt);

  rateLimiter.start(userId);
  try {
    const reply = await askGemini({
      apiKey: config.geminiApiKey,
      model: activeModel,
      systemPrompt: getTextSystemPrompt(),
      memoryContext: persistentMemory.buildContext(guildId),
      history,
      userMessage: formattedPrompt,
      images,
      maxTokens: config.maxTokens,
      disableThinking: true,
    });

    if (saveToHistory) {
      memory.append(channelId, 'user', formattedPrompt);
      memory.append(channelId, 'assistant', reply);
      persistentMemory.appendLog({ guildId, channelId, author: authorLabel, role: 'user', content: prompt });
      persistentMemory.appendLog({ guildId, channelId, author: 'Ribamar', role: 'assistant', content: reply });
    }

    return reply;
  } finally {
    rateLimiter.finish(userId);
  }
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    await handleSlashCommand(interaction);
  } catch (err) {
    console.error(`Erro no comando /${interaction.commandName}:`, err);
    const errText = 'Ocorreu um erro inesperado ao executar esse comando.';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: errText }).catch(() => {});
    } else {
      await interaction.reply({ content: errText, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

async function handleSlashCommand(interaction) {
  if (interaction.commandName === 'limpar') {
    const cleared = memory.clear(interaction.channelId);
    await interaction.reply({
      content: cleared
        ? 'Histórico de conversa deste canal limpo.'
        : 'Não havia histórico ativo neste canal.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.commandName === 'modelo') {
    const newModel = interaction.options.getString('novo')?.trim();
    if (!newModel) {
      await interaction.reply({
        content: `Modelo ativo: \`${activeModel}\``,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
    if (!isAdmin) {
      await interaction.reply({
        content: 'Apenas administradores do servidor podem alterar o modelo.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    activeModel = newModel;
    await interaction.reply({
      content: `Modelo de texto alterado para \`${activeModel}\` (válido até reiniciar o bot).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.commandName === 'modelo-live') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const chosen = interaction.options.getString('modelo', true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await voiceManager.setLiveModel(interaction.guildId, chosen);
    await interaction.editReply({ content: result.message });
    return;
  }

  if (interaction.commandName === 'entrar') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await voiceManager.joinChannel(interaction);
    await interaction.editReply({ content: result.message });
    return;
  }

  if (interaction.commandName === 'sair') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const left = voiceManager.leaveGuild(interaction.guildId);
    await interaction.reply({
      content: left ? 'Saí da chamada de voz.' : 'Não estou em nenhuma call neste servidor.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.commandName === 'voz') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const style = interaction.options.getString('estilo', true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await voiceManager.setVoice(interaction.guildId, style);
    await interaction.editReply({ content: result.message });
    return;
  }

  if (interaction.commandName === 'modo') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando s? funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const tipo = interaction.options.getString('tipo', true);
    const result = await voiceManager.setMode(interaction.guildId, tipo);
    await interaction.reply({ content: result.message, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.commandName === 'tocar') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const query = interaction.options.getString('musica', true);
    await interaction.deferReply();
    if (!voiceManager.isInCall(interaction.guildId)) {
      const joined = await voiceManager.joinChannel(interaction);
      if (!joined.ok) {
        await interaction.editReply({ content: joined.message });
        return;
      }
    }
    const result = await voiceManager.playMusic(interaction.guildId, query);
    await interaction.editReply({ content: result.message, allowedMentions: SAFE_MENTIONS });
    return;
  }

  if (interaction.commandName === 'pular') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const result = voiceManager.skipMusic(interaction.guildId);
    await interaction.reply({ content: result.message, allowedMentions: SAFE_MENTIONS });
    return;
  }

  if (interaction.commandName === 'pausar') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const result = voiceManager.togglePauseMusic(interaction.guildId);
    await interaction.reply({ content: result.message, allowedMentions: SAFE_MENTIONS });
    return;
  }

  if (interaction.commandName === 'parar') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const result = voiceManager.stopMusic(interaction.guildId);
    await interaction.reply({ content: result.message, allowedMentions: SAFE_MENTIONS });
    return;
  }

  if (interaction.commandName === 'volume') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const nivel = interaction.options.getInteger('nivel', true);
    const result = voiceManager.setMusicVolume(interaction.guildId, nivel);
    await interaction.reply({ content: result.message, flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.commandName === 'fila') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const result = voiceManager.getMusicQueue(interaction.guildId);
    await interaction.reply({
      content: result.message,
      allowedMentions: SAFE_MENTIONS,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.commandName === 'status') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const result = voiceManager.getCallStatus(interaction.guildId);
    await interaction.reply({
      content: result.message,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.commandName === 'resetar-call') {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Esse comando só funciona em servidores.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await voiceManager.resetCallMemory(interaction.guildId);
    await interaction.editReply({ content: result.message });
    return;
  }

  if (interaction.commandName === 'perguntar') {
    const limitCheck = rateLimiter.check(interaction.user.id);
    if (!limitCheck.ok) {
      const msg =
        limitCheck.reason === 'in_flight'
          ? 'Aguarde sua pergunta anterior terminar antes de enviar outra.'
          : `Aguarde ${limitCheck.remainingSeconds}s antes de fazer outra pergunta.`;
      await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
      return;
    }

    const prompt = interaction.options.getString('pergunta', true).trim();
    const isPrivate = interaction.options.getBoolean('privado') ?? false;

    await interaction.deferReply(isPrivate ? { flags: MessageFlags.Ephemeral } : {});

    try {
      const answer = await runAiQuery({
        channelId: interaction.channelId,
        userId: interaction.user.id,
        authorLabel: interaction.user.displayName || interaction.user.username,
        prompt,
        saveToHistory: !isPrivate,
      });

      const chunks = splitMessage(answer);
      await interaction.editReply({
        content: chunks[0],
        allowedMentions: SAFE_MENTIONS,
      });

      for (let i = 1; i < chunks.length; i++) {
        await interaction.followUp({
          content: chunks[i],
          allowedMentions: SAFE_MENTIONS,
          ...(isPrivate ? { flags: MessageFlags.Ephemeral } : {}),
        });
      }
    } catch (err) {
      console.error('Erro em /perguntar:', err);
      const userMsg =
        err instanceof GeminiError
          ? err.userMessage
          : 'Erro inesperado ao processar sua pergunta.';
      await interaction.editReply({ content: userMsg, allowedMentions: SAFE_MENTIONS });
    }
  }
}

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !client.user) return;

  const isDm = !message.guildId;
  if (!isDm && config.allowedChannelIds && !config.allowedChannelIds.has(message.channelId)) {
    return;
  }

  if (!isDm) {
    const me = message.guild?.members?.me;
    const perms = me ? message.channel.permissionsFor?.(me) : null;
    const requiredPerm = message.channel.isThread?.()
      ? PermissionFlagsBits.SendMessagesInThreads
      : PermissionFlagsBits.SendMessages;
    if (perms && !perms.has(requiredPerm)) {
      return;
    }
  }

  const isMentioned = message.mentions.users.has(client.user.id);
  let isReplyToBot = false;

  if (!isMentioned && message.reference?.messageId) {
    try {
      const refMsg = await message.fetchReference();
      isReplyToBot = refMsg.author.id === client.user.id;
    } catch {
      isReplyToBot = false;
    }
  }

  if (!isDm && !isMentioned && !isReplyToBot) return;

  const mentionPattern = new RegExp(`<@!?${client.user.id}>`, 'g');
  const rawPrompt = message.content.replace(mentionPattern, '').trim();
  const hasImageAttachment = [...message.attachments.values()].some((att) =>
    ALLOWED_IMAGE_TYPES.has(att.contentType?.split(';')[0]?.trim().toLowerCase() || '')
  );

  if (!rawPrompt && !hasImageAttachment) {
    await message.reply({
      content: 'Envie uma pergunta ou imagem junto com a menção, ou use `/perguntar`.',
      allowedMentions: SAFE_MENTIONS,
    });
    return;
  }
  const prompt = rawPrompt || 'Descreva ou comente esta imagem.';

  const limitCheck = rateLimiter.check(message.author.id);
  if (!limitCheck.ok) {
    const msg =
      limitCheck.reason === 'in_flight'
        ? 'Aguarde sua pergunta anterior terminar.'
        : `Aguarde ${limitCheck.remainingSeconds}s antes de perguntar novamente.`;
    await message.reply({ content: msg, allowedMentions: SAFE_MENTIONS });
    return;
  }

  await message.channel.sendTyping().catch(() => {});
  const typingTimer = setInterval(() => {
    message.channel.sendTyping().catch(() => {});
  }, 8000);

  try {
    const images = await extractMessageImages(message);
    const answer = await runAiQuery({
      channelId: message.channelId,
      userId: message.author.id,
      authorLabel: message.member?.displayName || message.author.displayName || message.author.username,
      prompt,
      images,
      saveToHistory: true,
    });

    const chunks = splitMessage(answer);
    await message.reply({ content: chunks[0], allowedMentions: SAFE_MENTIONS });

    for (let i = 1; i < chunks.length; i++) {
      await message.channel.send({ content: chunks[i], allowedMentions: SAFE_MENTIONS });
    }
  } catch (err) {
    console.error('Erro em MessageCreate:', err);
    const userMsg =
      err instanceof GeminiError
        ? err.userMessage
        : 'Erro inesperado ao processar sua pergunta.';
    await message.reply({ content: userMsg, allowedMentions: SAFE_MENTIONS }).catch(() => {});
  } finally {
    clearInterval(typingTimer);
  }
});

function shutdown(signal) {
  console.log(`Encerrando bot (${signal})...`);
  clearInterval(pruneInterval);
  voiceManager.shutdown();
  client.destroy();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => {
  console.error('[UnhandledRejection]', err);
});
process.on('uncaughtException', (err) => {
  console.error('[UncaughtException]', err);
});

client.login(config.discordToken).catch((err) => {
  console.error('Falha ao conectar no Discord:', err);
  process.exit(1);
});
