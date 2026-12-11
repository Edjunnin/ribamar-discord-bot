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
const FOLLOWUP_WINDOW_MS = 18_000;
const MAX_PENDING_AUDIO_CHUNKS = 80;
const MIN_VOICE_RMS = 260;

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

function downsample48kStereoTo16kMono(pcm48k) {
  const stepBytes = 12; // 3 stereo frames * 4 bytes
  const outSamples = Math.floor(pcm48k.length / stepBytes);
  const out = Buffer.allocUnsafe(outSamples * 2);

  for (let i = 0; i < outSamples; i++) {
    const off = i * stepBytes;
    const left = pcm48k.readInt16LE(off);
    const right = pcm48k.readInt16LE(off + 2);
    out.writeInt16LE((left + right) >> 1, i * 2);
  }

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
  constructor({ config }) {
    this.config = config;
    this.sessions = new Map();
  }

  async joinChannel(interaction) {
    const voiceChannel = interaction.member?.voice?.channel;
    if (!voiceChannel) {
      return { ok: false, message: 'Entre em um canal de voz primeiro antes de usar `/entrar`.' };
    }

    const existing = this.sessions.get(interaction.guildId);
    if (existing && existing.channelId === voiceChannel.id) {
      return { ok: true, message: `Já estou conectado em **${voiceChannel.name}** (Gemini Live API).` };
    }

    if (existing) {
      this.leaveGuild(interaction.guildId);
    }

    let sessionRef = null;
    const live = new GeminiLiveSession({
      apiKey: this.config.geminiApiKey,
      model: this.config.geminiLiveModel,
      voiceName: this.config.geminiLiveVoice,
      systemPrompt: this.config.voiceSystemPrompt,
      shouldAllowToolCall: () => {
        if (!sessionRef || sessionRef.destroyed || sessionRef.turnBlocked) return false;
        if (sessionRef.freeMode) return true;
        if (sessionRef.turnAllowed || Date.now() < sessionRef.conversationActiveUntil) return true;
        return matchesWakeWord(sessionRef.inTranscriptBuf);
      },
      onToolCall: async (name, args) => {
        if (!sessionRef || sessionRef.destroyed) return { ok: false, error: 'Sessão encerrada.' };
        if (name === 'tocar_musica') {
          return sessionRef.music.play(args.busca);
        }
        if (name === 'parar_musica') {
          return sessionRef.music.stop();
        }
        if (name === 'volume_musica') {
          return sessionRef.music.setVolume(args.porcentagem);
        }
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
      connection,
      player,
      mixer,
      music,
      live,
      activeSpeakerId: null,
      lastNotifiedSpeaker: null,
      inTranscriptBuf: '',
      outTranscriptBuf: '',
      turnAudioBytes: 0,
      freeMode: false,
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

    const warnings = [];
    const me = interaction.guild.members.me;
    const isServerMuted = Boolean(me?.voice?.serverMute);
    const canSpeak = Boolean(me && voiceChannel.permissionsFor(me)?.has(PermissionFlagsBits.Speak));
    console.log(
      `[Voice ${interaction.guildId}] Conectado em "${voiceChannel.name}" | serverMute=${isServerMuted} | canSpeak=${canSpeak}`
    );
    if (isServerMuted) {
      warnings.push('Aviso: estou com **Silenciar no servidor** ativo — clique com botão direito em mim na call para desmutar.');
    }
    if (me && !canSpeak) {
      warnings.push('Aviso: estou sem permissão **Falar** neste canal de voz.');
    }

    const extra = warnings.length > 0 ? `\n${warnings.join('\n')}` : '';
    return {
      ok: true,
      message: `Conectado em **${voiceChannel.name}** via **Gemini Live API** (\`${this.config.geminiLiveModel}\`, voz \`${this.config.geminiLiveVoice}\`). Pode chamar por **Ribamar** ou pedir música!${extra}`,
    };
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

  setMode(guildId, mode) {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) {
      return { ok: false, message: 'Não estou em nenhuma call agora. Use `/entrar` primeiro.' };
    }
    session.freeMode = mode === 'livre';
    if (session.freeMode) {
      session.turnBlocked = false;
    } else {
      session.conversationActiveUntil = 0;
    }
    return {
      ok: true,
      message: session.freeMode
        ? 'Modo **livre** ativado: agora respondo sem precisar dizer "Ribamar".'
        : 'Modo **chamado** ativado: agora só respondo quando chamarem por "Ribamar".',
    };
  }

  leaveGuild(guildId) {
    const session = this.sessions.get(guildId);
    if (session) {
      session.destroyed = true;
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
      session.inTranscriptBuf = '';
      session.outTranscriptBuf = '';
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
      if (Date.now() >= session.conversationActiveUntil) {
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
        if (userSaid) console.log(`[Live ${session.guildId}] Call: ${userSaid}`);
        if (botSaid) {
          console.log(
            `[Live ${session.guildId}] Ribamar (${session.turnAudioBytes}B): ${botSaid}`
          );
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
      session.music.destroy();
      session.mixer.destroy();
      session.live.close();
      this.sessions.delete(session.guildId);
    });

    receiver.speaking.on('start', (userId) => {
      if (session.destroyed) return;
      if (this._isBotSpeaking(session)) return;
      if (session.activeSpeakerId) return;

      const member = guild.members.cache.get(userId);
      if (member?.user?.bot) return;
      if (!member) {
        guild.members.fetch(userId).catch(() => {});
      }

      const speakerName = sanitizeSpeakerName(
        member?.displayName || member?.user?.displayName || member?.user?.username || 'Usuário'
      );

      session.activeSpeakerId = userId;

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

      let remainder48k = Buffer.alloc(0);
      let outBatch16k = [];
      let outBatchBytes = 0;
      let sentAnyAudio = false;
      let released = false;

      const flushBatch = () => {
        if (outBatchBytes <= 0 || this._isBotSpeaking(session)) {
          outBatch16k = [];
          outBatchBytes = 0;
          return;
        }

        const batchBuf = Buffer.concat(outBatch16k, outBatchBytes);
        outBatch16k = [];
        outBatchBytes = 0;

        if (!sentAnyAudio && computePcm16Rms(batchBuf) < MIN_VOICE_RMS) {
          return;
        }

        if (!sentAnyAudio) {
          sentAnyAudio = true;
          if (speakerName !== session.lastNotifiedSpeaker) {
            session.lastNotifiedSpeaker = speakerName;
            session.live.sendSpeakerContext(speakerName);
          }
        }

        session.live.sendAudioPcm16k(batchBuf);
      };

      const releaseSpeaker = (sendEnd) => {
        if (released) return;
        released = true;
        clearTimeout(safetyTimer);
        if (session.activeSpeakerId === userId) {
          session.activeSpeakerId = null;
        }
        if (session.destroyed) return;
        if (sendEnd && !this._isBotSpeaking(session)) {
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

      opusStream.on('error', (err) => {
        console.error('[Voice opusStream error]', err.message);
        releaseSpeaker(false);
      });

      opusStream.on('close', () => {
        releaseSpeaker(true);
      });

      decoder.on('data', (pcmChunk) => {
        if (session.destroyed || released) return;
        if (this._isBotSpeaking(session)) return;

        const combined =
          remainder48k.length > 0 ? Buffer.concat([remainder48k, pcmChunk]) : pcmChunk;
        const { pcm16k, consumedBytes } = downsample48kStereoTo16kMono(combined);
        remainder48k = combined.subarray(consumedBytes);

        if (pcm16k.length > 0) {
          outBatch16k.push(pcm16k);
          outBatchBytes += pcm16k.length;
          if (outBatchBytes >= BYTES_PER_16K_BATCH) {
            flushBatch();
          }
        }
      });

      decoder.on('error', (err) => {
        console.error('[Voice decoder error]', err.message);
        releaseSpeaker(false);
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
