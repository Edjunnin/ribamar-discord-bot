import { PassThrough } from 'node:stream';
import { createAudioResource, StreamType } from '@discordjs/voice';

const FRAME_BYTES = 3840; // 20ms @ 48kHz stereo s16le (960 * 2 * 2)
const FRAME_MS = 20;
const LEAD_FRAMES = 5; // mantém 100ms à frente no PassThrough (imune ao jitter de timer do Windows)
const VOICE_PREBUFFER_BYTES = 23040; // 120ms pre-buffer para voz sem engasgos
const MUSIC_HIGH_WATER_BYTES = FRAME_BYTES * 60; // ~1.2s de buffer de música
const MUSIC_LOW_WATER_BYTES = FRAME_BYTES * 25; // ~0.5s retoma ffmpeg
const VOICE_TAIL_MS = 250;
const DUCK_MULTIPLIER = 0.25; // música cai para 25% do volume atual enquanto Ribamar fala

class ByteQueue {
  constructor() {
    this.chunks = [];
    this.totalBytes = 0;
  }

  push(buf) {
    if (!buf || buf.length === 0) return;
    this.chunks.push(buf);
    this.totalBytes += buf.length;
  }

  pull(byteCount) {
    if (this.totalBytes === 0) return null;
    const take = Math.min(byteCount, this.totalBytes);
    const out = Buffer.alloc(byteCount);
    let offset = 0;

    while (offset < take && this.chunks.length > 0) {
      const head = this.chunks[0];
      const need = take - offset;
      if (head.length <= need) {
        head.copy(out, offset);
        offset += head.length;
        this.chunks.shift();
      } else {
        head.copy(out, offset, 0, need);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }

    this.totalBytes -= take;
    return out;
  }

  clear() {
    this.chunks = [];
    this.totalBytes = 0;
  }
}

export class PcmAudioMixer {
  constructor(player, { musicVolume = 0.35 } = {}) {
    this.player = player;
    this.musicVolume = musicVolume;
    this.currentMusicGain = musicVolume;

    this.voiceQueue = new ByteQueue();
    this.voiceStarted = false;
    this.voiceTailUntil = 0;

    this.musicQueue = new ByteQueue();
    this.musicStream = null;
    this.musicEnded = true;

    this.outStream = null;
    this.timer = null;
    this.streamStartAt = 0;
    this.framesWritten = 0;
    this.idleTicks = 0;
    this.destroyed = false;
  }

  isVoiceSpeaking() {
    if (this.voiceQueue.totalBytes > 0 && this.voiceStarted) return true;
    return Date.now() < this.voiceTailUntil;
  }

  hasMusic() {
    return this.musicQueue.totalBytes > 0 || (this.musicStream !== null && !this.musicEnded);
  }

  setMusicVolume(percent) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 35));
    this.musicVolume = clamped / 100;
    return clamped;
  }

  pushVoice(pcm48kStereo) {
    if (this.destroyed || !pcm48kStereo || pcm48kStereo.length === 0) return;
    this.voiceQueue.push(pcm48kStereo);
    if (!this.voiceStarted && this.voiceQueue.totalBytes >= VOICE_PREBUFFER_BYTES) {
      this.voiceStarted = true;
      this._ensureLoop();
    } else if (this.voiceStarted) {
      this._ensureLoop();
    }
  }

  endVoiceTurn() {
    if (this.destroyed) return;
    if (this.voiceQueue.totalBytes > 0 && !this.voiceStarted) {
      this.voiceStarted = true;
      this._ensureLoop();
    }
  }

  stopVoice() {
    this.voiceQueue.clear();
    this.voiceStarted = false;
    this.voiceTailUntil = 0;
    if (!this.hasMusic()) {
      this._stopOutputStream();
    }
  }

  attachMusicStream(readable) {
    this.clearMusic();
    if (this.destroyed || !readable) return;

    this.musicStream = readable;
    this.musicEnded = false;

    readable.on('data', (chunk) => {
      if (this.destroyed || this.musicStream !== readable) return;
      this.musicQueue.push(chunk);
      if (this.musicQueue.totalBytes >= MUSIC_HIGH_WATER_BYTES) {
        readable.pause();
      }
      if (this.musicQueue.totalBytes >= FRAME_BYTES * LEAD_FRAMES) {
        this._ensureLoop();
      }
    });

    const onFinish = () => {
      if (this.musicStream !== readable) return;
      this.musicEnded = true;
      this.musicStream = null;
    };

    readable.on('end', onFinish);
    readable.on('close', onFinish);
    readable.on('error', (err) => {
      console.error('[Mixer music stream error]', err.message);
      onFinish();
    });
  }

  clearMusic() {
    if (this.musicStream) {
      try {
        this.musicStream.destroy();
      } catch {
        // ignore
      }
      this.musicStream = null;
    }
    this.musicEnded = true;
    this.musicQueue.clear();
    if (!this.isVoiceSpeaking()) {
      this._stopOutputStream();
    }
  }

  _ensureOutputStream() {
    if (this.outStream && !this.outStream.destroyed) {
      return this.outStream;
    }
    const stream = new PassThrough({ highWaterMark: FRAME_BYTES * 24 });
    this.outStream = stream;
    this.streamStartAt = Date.now();
    this.framesWritten = 0;
    const resource = createAudioResource(stream, { inputType: StreamType.Raw });
    this.player.play(resource);
    return stream;
  }

  _stopOutputStream() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.outStream && !this.outStream.destroyed) {
      this.outStream.end();
    }
    this.outStream = null;
    this.idleTicks = 0;
    this.framesWritten = 0;
  }

  _ensureLoop() {
    if (this.destroyed || this.timer) return;
    this._ensureOutputStream();
    this.idleTicks = 0;
    this._tick();
  }

  _tick() {
    if (this.destroyed) return;

    const targetFrames = Math.floor((Date.now() - this.streamStartAt) / FRAME_MS) + LEAD_FRAMES;
    let toWrite = Math.min(8, Math.max(0, targetFrames - this.framesWritten));
    let wroteAny = false;

    while (toWrite > 0) {
      const voiceFrame = this.voiceStarted ? this.voiceQueue.pull(FRAME_BYTES) : null;
      if (voiceFrame) {
        this.voiceTailUntil = Date.now() + VOICE_TAIL_MS;
      } else if (this.voiceStarted && this.voiceQueue.totalBytes === 0) {
        this.voiceStarted = false;
      }

      const musicFrame = this.musicQueue.pull(FRAME_BYTES);
      if (this.musicStream && this.musicQueue.totalBytes < MUSIC_LOW_WATER_BYTES) {
        this.musicStream.resume();
      }

      if (!voiceFrame && !musicFrame) {
        break;
      }

      const out = this._mixFrames(voiceFrame, musicFrame);
      const stream = this._ensureOutputStream();
      stream.write(out);
      this.framesWritten += 1;
      wroteAny = true;
      toWrite -= 1;
    }

    if (!wroteAny) {
      this.idleTicks += 1;
      if (this.idleTicks >= 15 && !this.hasMusic()) {
        this._stopOutputStream();
        return;
      }
    } else {
      this.idleTicks = 0;
    }

    this.timer = setTimeout(() => this._tick(), 15);
  }

  _mixFrames(voiceFrame, musicFrame) {
    const targetGain = voiceFrame ? this.musicVolume * DUCK_MULTIPLIER : this.musicVolume;
    this.currentMusicGain += (targetGain - this.currentMusicGain) * 0.25;

    if (voiceFrame && !musicFrame) {
      return voiceFrame;
    }

    const out = Buffer.allocUnsafe(FRAME_BYTES);
    const gain = this.currentMusicGain;

    if (musicFrame && !voiceFrame) {
      for (let i = 0; i < FRAME_BYTES; i += 2) {
        const m = Math.trunc(musicFrame.readInt16LE(i) * gain);
        out.writeInt16LE(Math.max(-32768, Math.min(32767, m)), i);
      }
      return out;
    }

    for (let i = 0; i < FRAME_BYTES; i += 2) {
      const v = voiceFrame.readInt16LE(i);
      const m = Math.trunc(musicFrame.readInt16LE(i) * gain);
      const mixed = v + m;
      out.writeInt16LE(Math.max(-32768, Math.min(32767, mixed)), i);
    }
    return out;
  }

  destroy() {
    this.destroyed = true;
    this.clearMusic();
    this.voiceQueue.clear();
    this._stopOutputStream();
    this.player.stop(true);
  }
}
