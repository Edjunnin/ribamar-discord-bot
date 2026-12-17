import {
  createAudioPlayer,
  EndBehaviorType,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { PermissionFlagsBits } from 'discord.js';
import prism from 'prism-media';
import { GeminiLiveSession } from './live.js';
import { PcmAudioMixer } from './mixer.js';
import { MusicPlayer } from './music.js';

const SAMPLE_RATE_DISCORD = 48000;
const CHANNELS_DISCORD = 2;
const BYTES_PER_16K_BATCH = 3200; // 100ms of 16kHz 16-bit mono PCM
const PRE_ROLL_BATCHES = 2; // 200ms de pré-fala para nunca cortar a primeira sílaba
const FOLLOWUP_WINDOW_MS = 18_000;
const MAX_PENDING_AUDIO_CHUNKS = 80;
const MIN_VOICE_RMS = 240;
const SPEAKER_SWITCH_RATIO = 1.35; // novo falante precisa estar 35% mais forte para tomar a vez
const SPEAKER_HOLD_MS = 350; // histerese para não alternar freneticamente
const HPF_ALPHA = 0.967; // filtro passa-alta ~85Hz @ 16kHz (remove sopro/ventilador/DC)

const WAKE_WORD_REGEX =
  /(ribam|ri\s*ba\s*m|i\s*ba\s*m|hibam|hiba\s*ma|ohiba|oji[\s-]*bama|arriba\s*ma|oribam|vivamar|ivamar|rivamar|rebam|ubermach|brahma|va\s*mal|y\s*mama|y\s*bama|\bbama[rc]?h?\b|\briba\b|\bibama\b|いば\s*ま|ヒバマ|\b(oi|ei|o)\s+bot[ei]?\b)/i;
const STOP_PHRASE_REGEX =
  /(fica\s+quiet|fique\s+quiet|cala\s+a\s+boca|calado|silencio|nao\s+entr|sai\s+fora|fica\s+mudo|fique\s+mudo|para\s+de\s+falar|tchau\s+ribamar)/i;

function normalizeForMatch(text) {
  return (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function matchesWakeWord(text) {
  return WAKE_WORD_REGEX.test(text ?? '') || WAKE_WORD_REGEX.test(normalizeForMatch(text));
}

function sanitizeSpeakerName(rawName) {
  const cleaned = (rawName ?? '')
    .normalize('NFKD')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[^\p{L}\p{N}\s._-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'Usuário';
}

function computePcm16Rms(pcmBuffer) {
  const samples = Math.floor(pcmBuffer.length / 2);
  if (samples === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = pcmBuffer.readInt16LE(i * 2);
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples);
}

// Downsample 48kHz stereo -> 16kHz mono com filtro passa-baixa (média 3 frames) + passa-alta 85Hz
function processDiscordPcmTo16kMono(pcm48k, hpfState) {
  const stepBytes = 12; // 3 frames estéreo (4 bytes cada) -> 1 amostra 16kHz
  const outSamples = Math.floor(pcm48k.length / stepBytes);
  const out = Buffer.allocUnsafe(outSamples * 2);

  let prevIn = hpfState.prevIn;
  let prevOut = hpfState.prevOut;

  for (let i = 0; i < outSamples; i++) {
    const off = i * stepBytes;
    const sum =
      pcm48k.readInt16LE(off) +
      pcm48k.readInt16LE(off + 2) +
      pcm48k.readInt16LE(off + 4) +
      pcm48k.readInt16LE(off + 6) +
      pcm48k.readInt16LE(off + 8) +
      pcm48k.readInt16LE(off + 10);
    const x = sum / 6;

    // Filtro passa-alta de 1ª ordem (~85 Hz)
    const y = HPF_ALPHA * (prevOut + x - prevIn);
    prevIn = x;
    prevOut = y;

    const clamped = Math.max(-32768, Math.min(32767, Math.trunc(y)));
    out.writeInt16LE(clamped, i * 2);
  }

  hpfState.prevIn = prevIn;
  hpfState.prevOut = prevOut;

  return {
    pcm16k: out,
    consumedBytes: outSamples * stepBytes,
  };
}

function upsample24kMonoTo48kStereo(pcm24k) {
  const inSamples = Math.floor(pcm24k.length / 2);
  if (inSamples === 0) return Buffer.alloc(0);

  const out = Buffer.allocUnsafe(inSamples * 8);
  for (let i = 0; i < inSamples; i++) {
    const s0 = pcm24k.readInt16LE(i * 2);
    const s1 = i + 1 < inSamples ? pcm24k.readInt16LE((i + 1) * 2) : s0;
    const mid = (s0 + s1) >> 1;

    const outOff = i * 8;
    out.writeInt16LE(s0, outOff);
    out.writeInt16LE(s0, outOff + 2);
    out.writeInt16LE(mid, outOff + 4);
    out.writeInt16LE(mid, outOff + 6);
  }
  return out;
}

export class VoiceManager {
  constructor({ config, persistentMemory = null }) {
    this.config = config;
    this.persistentMemory = persistentMemory;
    this.sessions = new Map();
    this.joiningGuilds = new Set();
  }

  _getVoiceSystemPrompt(guildId = null) {
    const base = this.persistentMemory?.getMode() === 'obediente'
      ? this.config.voiceSystemPromptObediente
      : this.config.voiceSystemPrompt;
    const mem = this.persistentMemory?.buildContext(guildId) || '';
    return base + mem;
  }

  _getMode() {
    return this.persistentMemory?.getMode?.() || 'chamado';
  }

  async joinChannel(interaction) {
    const voiceChannel = interaction.member?.voice?.channel;
    if (!voiceChannel) {
      return { ok: false, message: 'Entre em um canal de voz primeiro antes de usar `/entrar`.' };
    }

    if (this.joiningGuilds.has(interaction.guildId)) {
      return { ok: false, message: 'Já estou conectando na call, aguarde um instante.' };
    }

    const existing = this.sessions.get(interaction.guildId);
    if (existing && existing.channelId === voiceChannel.id) {
      return { ok: true, message: `Já estou conectado em **${voiceChannel.name}** (Gemini Live API).` };
    }

    this.joiningGuilds.add(interaction.guildId);
    try {
      return await this._doJoinChannel(interaction, voiceChannel, existing);
    } finally {
      this.joiningGuilds.delete(interaction.guildId);
    }
  }

  async _doJoinChannel(interaction, voiceChannel, existing) {
    if (existing) {
      this.leaveGuild(interaction.guildId);
    }

    let sessionRef = null;
    const live = new GeminiLiveSession({
      apiKey: this.config.geminiApiKey,
      model: this.config.geminiLiveModel,
      voiceName: this.config.geminiLiveVoice,
      systemPrompt: this._getVoiceSystemPrompt(interaction.guildId),
      shouldAllowToolCall: () => {
        if (!sessionRef || sessionRef.destroyed || sessionRef.turnBlocked) return false;
        if (sessionRef.freeMode) return true;
        if (sessionRef.turnAllowed || Date.now() < sessionRef.conversationActiveUntil) return true;
        return matchesWakeWord(sessionRef.inTranscriptBuf);
      },
      onToolCall: async (name, args) => {
        if (!sessionRef || sessionRef.destroyed) return { ok: false, error: 'Sessão encerrada.' };
        if (name === 'tocar_musica') return sessionRef.music.play(args.busca);
        if (name === 'pular_musica') return sessionRef.music.skip();
        if (name === 'pausar_musica') {
          if (args.acao === 'pausar') return sessionRef.music.pause();
          if (args.acao === 'retomar') return sessionRef.music.resume();
          return sessionRef.music.togglePause();
        }
        if (name === 'parar_musica') return sessionRef.music.stop();
        if (name === 'volume_musica') return sessionRef.music.setVolume(args.porcentagem);
        if (name === 'fila_musica') return sessionRef.music.getStatus();
        return { ok: false, error: `Ferramenta desconhecida: ${name}` };
      },
    });

    try {
      await live.connect();
    } catch (err) {
      live.close();
      console.error('[LiveAPI connect error]', err);
      return { ok: false, message: `Falha ao conectar na Gemini Live API: ${err.message}` };
    }

    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: interaction.guildId,
      adapterCreator: interaction.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    } catch {
      live.close();
      connection.destroy();
      return { ok: false, message: 'Não consegui conectar ao canal de voz a tempo.' };
    }

    const player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });
    connection.subscribe(player);

    const mixer = new PcmAudioMixer(player, { musicVolume: 0.35 });
    const music = new MusicPlayer(mixer);

    const session = {
      guildId: interaction.guildId,
      channelId: voiceChannel.id,
      channelName: voiceChannel.name,
      connectedAt: Date.now(),
      guild: interaction.guild,
      connection,
      player,
      mixer,
      music,
      live,
      speakers: new Map(), // userId -> { cleanup, name }
      dominantSpeakerId: null,
      dominantRms: 0,
      dominantLastAudioAt: 0,
      lastNotifiedSpeaker: null,
      lastSpeakerContextId: null,
      emptyTimer: null,
      inTranscriptBuf: '',
      outTranscriptBuf: '',
      turnAudioBytes: 0,
      freeMode: this._getMode() === 'livre',
      conversationActiveUntil: 0,
      turnAllowed: false,
      turnBlocked: false,
      pendingAudioChunks: [],
      destroyed: false,
    };
    sessionRef = session;

    this.sessions.set(interaction.guildId, session);
    this._attachLiveListeners(session);
    this._attachDiscordListeners(interaction.guild, session);
    this._checkEmptyChannel(session);

    const warnings = [];
    const me = interaction.guild.members.me;
    const isServerMuted = Boolean(me?.voice?.serverMute);
    const canSpeak = Boolean(me && voiceChannel.permissionsFor(me)?.has(PermissionFlagsBits.Speak));
    console.log(
      `[Voice ${interaction.guildId}] Conectado em "${voiceChannel.name}" | serverMute=${isServerMuted} | canSpeak=${canSpeak}`
    );
    if (isServerMuted) {
      warnings.push(
        'Aviso: estou com **Silenciar no servidor** ativo — clique com botão direito em mim na call para desmutar.'
      );
    }
    if (me && !canSpeak) {
      warnings.push('Aviso: estou sem permissão **Falar** neste canal de voz.');
    }

    const extra = warnings.length > 0 ? `\n${warnings.join('\n')}` : '';
    return {
      ok: true,
      message: `Conectado em **${voiceChannel.name}** via **Gemini Live API** (\`${this.config.geminiLiveModel}\`, voz \`${this.config.geminiLiveVoice}\`). Pode chamar por **Ribamar** ou usar \`/tocar\`!${extra}`,
    };
  }

  handleVoiceStateUpdate(oldState, newState) {
    const guildId = newState.guild.id || oldState.guild.id;
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) return;

    // Se o próprio bot foi desconectado manualmente por um admin
    const botId = newState.client.user?.id;
    if (oldState.id === botId && oldState.channelId && !newState.channelId) {
      console.log(`[Voice ${guildId}] Bot desconectado da call externamente.`);
      this.leaveGuild(guildId);
      return;
    }

    // Se o bot foi movido de canal
    if (oldState.id === botId && newState.channelId && newState.channelId !== session.channelId) {
      session.channelId = newState.channelId;
    }

    this._checkEmptyChannel(session);
  }

  _checkEmptyChannel(session) {
    if (session.destroyed) return;
    const channel = session.guild.channels.cache.get(session.channelId);
    if (!channel?.members) return;

    const humanCount = channel.members.filter((m) => !m.user.bot).size;
    if (humanCount === 0) {
      if (!session.emptyTimer) {
        const timeoutMs = this.config.voiceEmptyTimeoutMs;
        console.log(
          `[Voice ${session.guildId}] Sala vazia. Auto-desconexão em ${Math.round(timeoutMs / 1000)}s.`
        );
        session.emptyTimer = setTimeout(() => {
          session.emptyTimer = null;
          if (session.destroyed) return;
          const ch = session.guild.channels.cache.get(session.channelId);
          const stillEmpty = !ch?.members || ch.members.filter((m) => !m.user.bot).size === 0;
          if (stillEmpty) {
            console.log(`[Voice ${session.guildId}] Desconectando automaticamente (sala vazia).`);
            this.leaveGuild(session.guildId);
          }
        }, timeoutMs);
        session.emptyTimer.unref();
      }
    } else if (session.emptyTimer) {
      clearTimeout(session.emptyTimer);
      session.emptyTimer = null;
    }
  }

  async setVoice(guildId, voiceName) {
    this.config.geminiLiveVoice = voiceName;
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return {
        ok: true,
        message: `Voz alterada para **${voiceName}** (será usada quando eu entrar na call).`,
      };
    }

    session.mixer.stopVoice();
    session.lastNotifiedSpeaker = null;
    session.lastSpeakerContextId = null;
    try {
      await session.live.setVoice(voiceName);
      return {
        ok: true,
        message: `Voz trocada para **${voiceName}** sem sair da call. Pode testar!`,
      };
    } catch (err) {
      console.error('[Voice setVoice error]', err);
      return { ok: false, message: `Erro ao trocar a voz: ${err.message}` };
    }
  }

  async setLiveModel(guildId, modelName) {
    this.config.geminiLiveModel = modelName;
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return {
        ok: true,
        message: `Modelo de call alterado para \`${modelName}\` (será usado quando eu entrar na call).`,
      };
    }

    session.mixer.stopVoice();
    session.lastNotifiedSpeaker = null;
    session.lastSpeakerContextId = null;
    try {
      await session.live.setModel(modelName);
      return {
        ok: true,
        message: `Modelo da call trocado para \`${modelName}\` sem desconectar. Pode testar!`,
      };
    } catch (err) {
      console.error('[Voice setLiveModel error]', err);
      return { ok: false, message: `Erro ao trocar o modelo da call: ${err.message}` };
    }
  }

  async setMode(guildId, mode) {
    if (this.persistentMemory) this.persistentMemory.setMode(mode);
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      const msg = mode === 'obediente'
        ? 'Modo **obediente** salvo: na próxima call (e no chat) vou só obedecer e responder seco.'
        : mode === 'livre'
          ? 'Modo **livre** salvo: na próxima call respondo sem precisar dizer "Ribamar".'
          : 'Modo **chamado** salvo: na próxima call só respondo quando chamarem por "Ribamar".';
      return { ok: true, message: msg };
    }
    session.freeMode = mode === 'livre';
    if (session.freeMode) {
      session.turnBlocked = false;
    } else {
      session.conversationActiveUntil = 0;
    }

    // aplica prompt do modo na call (obediente/normal)
    try {
      await session.live.setSystemPrompt(this._getVoiceSystemPrompt(guildId));
    } catch (err) {
      console.error('[Voice setMode prompt]', err.message);
    }

    const message = mode === 'obediente'
      ? 'Modo **obediente** ativado: vou só obedecer e responder curto ("Ok.").'
      : mode === 'livre'
        ? 'Modo **livre** ativado: agora respondo sem precisar dizer "Ribamar".'
        : 'Modo **chamado** ativado: agora só respondo quando chamarem por "Ribamar".';
    return { ok: true, message };
  }

  isInCall(guildId) {
    const session = this.sessions.get(guildId);
    return Boolean(session && !session.destroyed);
  }

  async playMusic(guildId, query) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora. Use `/entrar` primeiro.' };
    }
    const res = await session.music.play(query);
    if (!res.ok) return { ok: false, message: res.error };
    if (res.acao === 'na_fila') {
      return { ok: true, message: `Adicionada à fila (#${res.posicao}): **${res.titulo}**` };
    }
    return { ok: true, message: `Tocando agora: **${res.titulo}**` };
  }

  skipMusic(guildId) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora.' };
    }
    const res = session.music.skip();
    if (!res.ok) return { ok: false, message: res.error };
    if (res.tocandoAgora) {
      return { ok: true, message: `Pulei **${res.pulou}**. Tocando agora: **${res.tocandoAgora}**` };
    }
    return { ok: true, message: `Pulei **${res.pulou}**. A fila acabou.` };
  }

  togglePauseMusic(guildId) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora.' };
    }
    const res = session.music.togglePause();
    if (!res.ok) return { ok: false, message: res.error };
    return {
      ok: true,
      message: res.pausado ? `Música pausada: **${res.titulo}**` : `Música retomada: **${res.titulo}**`,
    };
  }

  stopMusic(guildId) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora.' };
    }
    const res = session.music.stop();
    if (!res.parou) return { ok: true, message: 'Não havia música tocando.' };
    return { ok: true, message: 'Música parada e fila limpa.' };
  }

  setMusicVolume(guildId, percent) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora.' };
    }
    const res = session.music.setVolume(percent);
    return { ok: true, message: `Volume da música ajustado para **${res.volume}%**.` };
  }

  getMusicQueue(guildId) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora.' };
    }
    const st = session.music.getStatus();
    if (!st.tocando) {
      return { ok: true, message: `Nenhuma música tocando (volume atual: ${st.volume}%).` };
    }
    const statusLabel = st.pausado ? ' (pausada)' : '';
    const queueBlock =
      st.fila.length > 0 ? `\n\n**Próximas na fila:**\n${st.fila.join('\n')}` : '\n\nFila vazia.';
    return {
      ok: true,
      message: `**Tocando agora${statusLabel}:** ${st.atual} (volume: ${st.volume}%)${queueBlock}`,
    };
  }

  getCallStatus(guildId) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return {
        ok: true,
        message: `Fora da call no momento.\n- **Modelo padrão:** \`${this.config.geminiLiveModel}\`\n- **Voz padrão:** \`${this.config.geminiLiveVoice}\``,
      };
    }

    const mins = Math.max(0, Math.floor((Date.now() - session.connectedAt) / 60_000));
    const music = session.music.getStatus();
    const musicLine = music.tocando
      ? `${music.atual}${music.pausado ? ' (pausada)' : ''} | Volume: ${music.volume}% | Na fila: ${music.fila.length}`
      : `Nenhuma (Volume: ${music.volume}%)`;

    return {
      ok: true,
      message: [
        `**Ribamar na call:** ${session.channelName} (${mins} min conectado)`,
        `- **Modelo Live:** \`${session.live.model.replace(/^models\//, '')}\``,
        `- **Voz:** \`${session.live.voiceName}\``,
        `- **Modo:** ${this._getMode() === 'obediente' ? 'Obediente (seco)' : session.freeMode ? 'Livre (sem wake word)' : 'Chamado ("Ribamar")'}`,
        `- **Música:** ${musicLine}`,
      ].join('\n'),
    };
  }

  async resetCallMemory(guildId) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora.' };
    }
    session.mixer.stopVoice();
    session.lastNotifiedSpeaker = null;
    session.lastSpeakerContextId = null;
    session.conversationActiveUntil = 0;
    try {
      await session.live.resetMemory();
      return { ok: true, message: 'Memória da conversa na call resetada sem desconectar.' };
    } catch (err) {
      return { ok: false, message: `Erro ao resetar sessão: ${err.message}` };
    }
  }

  leaveGuild(guildId) {
    const session = this.sessions.get(guildId);
    if (session) {
      session.destroyed = true;
      if (session.emptyTimer) {
        clearTimeout(session.emptyTimer);
        session.emptyTimer = null;
      }
      for (const sp of session.speakers.values()) {
        sp.cleanup();
      }
      session.speakers.clear();
      session.music.destroy();
      session.mixer.destroy();
      session.live.close();
      session.connection.destroy();
      this.sessions.delete(guildId);
      return true;
    }

    const orphan = getVoiceConnection(guildId);
    if (orphan) {
      orphan.destroy();
      return true;
    }

    return false;
  }

  _isBotSpeaking(session) {
    return session.mixer.isVoiceSpeaking();
  }

  _attachLiveListeners(session) {
    const { live, mixer } = session;

    const flushPendingAudio = () => {
      if (session.pendingAudioChunks.length === 0) return;
      for (const chunk of session.pendingAudioChunks) {
        mixer.pushVoice(chunk);
      }
      session.pendingAudioChunks = [];
    };

    session.player.on('stateChange', (oldState, newState) => {
      const extra =
        oldState.status === 'playing' && newState.status === 'idle'
          ? ` (${oldState.playbackDuration}ms, missed=${oldState.missedFrames})`
          : '';
      console.log(`[Player ${session.guildId}] ${oldState.status} -> ${newState.status}${extra}`);
    });

    session.player.on('error', (err) => {
      console.error('[Voice player error]', err.message);
      mixer.stopVoice();
    });

    live.on('reconnected', () => {
      if (session.destroyed) return;
      mixer.stopVoice();
      session.lastNotifiedSpeaker = null;
      session.lastSpeakerContextId = null;
      session.lastSpeakerContextId = null;
      session.inTranscriptBuf = '';
      session.outTranscriptBuf = '';
      session.turnAudioBytes = 0;
      session.pendingAudioChunks = [];
      session.turnAllowed = false;
      session.turnBlocked = false;
    });

    live.on('audio', (pcm24k) => {
      if (session.destroyed || session.turnBlocked) return;
      const pcm48kStereo = upsample24kMonoTo48kStereo(pcm24k);
      if (pcm48kStereo.length === 0) return;
      session.turnAudioBytes += pcm48kStereo.length;

      if (!session.turnAllowed) {
        if (
          session.freeMode ||
          Date.now() < session.conversationActiveUntil ||
          matchesWakeWord(session.inTranscriptBuf)
        ) {
          session.turnAllowed = true;
        }
      }

      if (session.turnAllowed) {
        flushPendingAudio();
        mixer.pushVoice(pcm48kStereo);
      } else if (session.pendingAudioChunks.length < MAX_PENDING_AUDIO_CHUNKS) {
        session.pendingAudioChunks.push(pcm48kStereo);
      }
    });

    live.on('interrupted', () => {
      if (session.destroyed) return;
      if (session.turnAllowed) {
        console.log(`[Live ${session.guildId}] Interrompido.`);
      }
      mixer.stopVoice();
      session.pendingAudioChunks = [];
      session.outTranscriptBuf = '';
      if (Date.now() >= session.conversationActiveUntil && !session.freeMode) {
        session.turnAllowed = false;
      }
      session.turnBlocked = false;
    });

    live.on('inputTranscription', (chunk) => {
      session.inTranscriptBuf += chunk;
      const normalized = normalizeForMatch(session.inTranscriptBuf);

      if (STOP_PHRASE_REGEX.test(normalized)) {
        session.conversationActiveUntil = 0;
        session.turnAllowed = false;
        session.turnBlocked = true;
        session.pendingAudioChunks = [];
        mixer.stopVoice();
        return;
      }

      if (session.freeMode || matchesWakeWord(session.inTranscriptBuf)) {
        session.turnBlocked = false;
        session.turnAllowed = true;
        session.conversationActiveUntil = Date.now() + FOLLOWUP_WINDOW_MS;
        flushPendingAudio();
      } else if (Date.now() < session.conversationActiveUntil && !session.turnBlocked) {
        session.turnAllowed = true;
        flushPendingAudio();
      }
    });

    live.on('outputTranscription', (chunk) => {
      session.outTranscriptBuf += chunk;
    });

    live.on('turnComplete', () => {
      if (session.destroyed) return;
      const userSaid = session.inTranscriptBuf.trim();
      const botSaid = session.outTranscriptBuf.trim();

      if (session.turnAllowed && !session.turnBlocked) {
        flushPendingAudio();
        mixer.endVoiceTurn();
        session.conversationActiveUntil = Date.now() + FOLLOWUP_WINDOW_MS;
        live.recordTurn(userSaid, botSaid);
        if (this.persistentMemory) {
          const speakerLabel = session.lastNotifiedSpeaker || 'Call';
          if (userSaid) {
            this.persistentMemory.extractFactFromText({
              text: userSaid,
              author: speakerLabel,
              guildId: session.guildId,
            });
            this.persistentMemory.appendLog({
              guildId: session.guildId,
              channelId: session.channelId,
              author: speakerLabel,
              role: 'user',
              content: userSaid,
            });
          }
          if (botSaid) {
            this.persistentMemory.appendLog({
              guildId: session.guildId,
              channelId: session.channelId,
              author: 'Ribamar',
              role: 'assistant',
              content: botSaid,
            });
          }
        }
        if (userSaid) console.log(`[Live ${session.guildId}] Call: ${userSaid}`);
        if (botSaid) {
          console.log(`[Live ${session.guildId}] Ribamar (${session.turnAudioBytes}B): ${botSaid}`);
        }
      } else {
        mixer.stopVoice();
        if (userSaid) console.log(`[Live ${session.guildId}] (ignorado) ${userSaid}`);
      }

      session.inTranscriptBuf = '';
      session.outTranscriptBuf = '';
      session.turnAudioBytes = 0;
      session.pendingAudioChunks = [];
      session.turnAllowed = false;
      session.turnBlocked = false;
    });
  }

  _tryAcquireFloor(session, userId, rms) {
    const now = Date.now();
    if (session.dominantSpeakerId === userId) {
      session.dominantRms = rms;
      session.dominantLastAudioAt = now;
      return true;
    }

    const currentStale =
      !session.dominantSpeakerId || now - session.dominantLastAudioAt > SPEAKER_HOLD_MS;
    const muchLouder = rms >= Math.max(MIN_VOICE_RMS, session.dominantRms * SPEAKER_SWITCH_RATIO);

    if (currentStale || muchLouder) {
      if (session.dominantSpeakerId && session.dominantSpeakerId !== userId) {
        console.log(`[Voice ${session.guildId}] Falante dominante: ${session.dominantSpeakerId} -> ${userId}`);
      }
      session.dominantSpeakerId = userId;
      session.dominantRms = rms;
      session.dominantLastAudioAt = now;
      return true;
    }

    return false;
  }

  _sendSpeakerContextIfNeeded(session, userId, speakerName) {
    const name = sanitizeSpeakerName(speakerName || '') || 'Usuário';
    // reenvia quando o falante dominante mudar (não só no primeiro burst)
    if (session.lastSpeakerContextId === userId && session.lastNotifiedSpeaker === name) return;
    session.lastSpeakerContextId = userId;
    session.lastNotifiedSpeaker = name;
    session.live.sendSpeakerContext(name);
  }

  _attachDiscordListeners(guild, session) {
    const connection = session.connection;
    const receiver = connection.receiver;

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        this.leaveGuild(session.guildId);
      }
    });

    connection.on(VoiceConnectionStatus.Destroyed, () => {
      session.destroyed = true;
      if (session.emptyTimer) {
        clearTimeout(session.emptyTimer);
        session.emptyTimer = null;
      }
      session.music.destroy();
      session.mixer.destroy();
      session.live.close();
      this.sessions.delete(session.guildId);
    });

    receiver.speaking.on('start', (userId) => {
      if (session.destroyed) return;
      if (session.speakers.has(userId)) return;

            const cached = guild.members.cache.get(userId);
      if (cached?.user?.bot) return;

      let speakerName = sanitizeSpeakerName(
        cached?.displayName || cached?.user?.displayName || cached?.user?.username || ''
      );

      if (!cached) {
        guild.members
          .fetch(userId)
          .then((m) => {
            if (m?.user?.bot) return;
            const name = sanitizeSpeakerName(m?.displayName || m?.user?.displayName || m?.user?.username || '');
            const sp = session.speakers.get(userId);
            if (sp && name) sp.name = name;
            // se esse usuário já está sendo encaminhado, atualiza o contexto
            if (session.dominantSpeakerId === userId && name) {
              session.lastSpeakerContextId = null;
              this._sendSpeakerContextIfNeeded(session, userId, name);
            }
          })
          .catch(() => {});
      }

      const opusStream = receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: this.config.voiceSilenceMs,
        },
      });

      const decoder = new prism.opus.Decoder({
        rate: SAMPLE_RATE_DISCORD,
        channels: CHANNELS_DISCORD,
        frameSize: 960,
      });

      const hpfState = { prevIn: 0, prevOut: 0 };
      let remainder48k = Buffer.alloc(0);
      let outBatch16k = [];
      let outBatchBytes = 0;
      let preRoll = []; // guarda até 200ms antes do disparo de RMS
      let sentAnyAudio = false;
      let released = false;

      const flushBatch = () => {
        if (outBatchBytes <= 0) return;
        const batchBuf = Buffer.concat(outBatch16k, outBatchBytes);
        outBatch16k = [];
        outBatchBytes = 0;

        if (this._isBotSpeaking(session)) {
          preRoll = [];
          return;
        }

        const rms = computePcm16Rms(batchBuf);

        if (!sentAnyAudio && rms < MIN_VOICE_RMS) {
          preRoll.push(batchBuf);
          if (preRoll.length > PRE_ROLL_BATCHES) preRoll.shift();
          return;
        }

        if (!this._tryAcquireFloor(session, userId, rms)) {
          preRoll.push(batchBuf);
          if (preRoll.length > PRE_ROLL_BATCHES) preRoll.shift();
          return;
        }

        if (!sentAnyAudio) {
          sentAnyAudio = true;
          // Envia o pre-roll (~200ms) primeiro para nunca decepar a primeira sílaba
          for (const prevBuf of preRoll) {
            session.live.sendAudioPcm16k(prevBuf);
          }
          preRoll = [];
        }

        // contexto de falante: reenvia quando o dominante muda
        const currentName = session.speakers.get(userId)?.name || speakerName || 'Usuário';
        this._sendSpeakerContextIfNeeded(session, userId, currentName);

        session.live.sendAudioPcm16k(batchBuf);
      };

      const releaseSpeaker = (sendEnd) => {
        if (released) return;
        released = true;
        clearTimeout(safetyTimer);
        session.speakers.delete(userId);

        const wasDominant = session.dominantSpeakerId === userId;
        if (wasDominant) {
          session.dominantSpeakerId = null;
          session.dominantRms = 0;
        }

        if (session.destroyed) return;
        if (sendEnd && wasDominant && !this._isBotSpeaking(session)) {
          flushBatch();
          if (sentAnyAudio) {
            session.live.sendAudioStreamEnd();
          }
        }
      };

      const safetyTimer = setTimeout(() => {
        releaseSpeaker(true);
        opusStream.destroy();
        decoder.destroy();
      }, 20_000);

      session.speakers.set(userId, {
        name: speakerName || 'Usuário',
        cleanup: () => {
          releaseSpeaker(false);
          opusStream.destroy();
          decoder.destroy();
        },
      });

      opusStream.on('error', (err) => {
        console.error('[Voice opusStream error]', err.message);
        releaseSpeaker(false);
      });

      opusStream.on('close', () => {
        releaseSpeaker(true);
      });

      decoder.on('data', (pcmChunk) => {
        if (session.destroyed || released) return;

        const combined =
          remainder48k.length > 0 ? Buffer.concat([remainder48k, pcmChunk]) : pcmChunk;
        const { pcm16k, consumedBytes } = processDiscordPcmTo16kMono(combined, hpfState);
        remainder48k = combined.subarray(consumedBytes);

        if (pcm16k.length > 0) {
          outBatch16k.push(pcm16k);
          outBatchBytes += pcm16k.length;
          if (outBatchBytes >= BYTES_PER_16K_BATCH) {
            flushBatch();
          }
        }
      });

      let decodeErrorCount = 0;
      decoder.on('error', (err) => {
        decodeErrorCount += 1;
        if (decodeErrorCount === 1) {
          console.warn('[Voice decoder warning]', err.message);
        }
      });

      decoder.on('end', () => {
        releaseSpeaker(true);
      });

      decoder.on('close', () => {
        releaseSpeaker(true);
      });

      opusStream.pipe(decoder);
    });
  }

  shutdown() {
    for (const guildId of [...this.sessions.keys()]) {
      this.leaveGuild(guildId);
    }
  }
}
