import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const YTDLP_TIMEOUT_MS = 15_000;
const MAX_QUEUE_SIZE = 25;

function isUrl(input) {
  return /^https?:\/\//i.test(input.trim());
}

export class MusicPlayer {
  constructor(mixer, { pythonBin = 'python' } = {}) {
    this.mixer = mixer;
    this.pythonBin = pythonBin;
    this.ffmpegProc = null;
    this.currentTrack = null;
    this.queue = [];
    this.playSeq = 0;
    this.destroyed = false;
  }

  async _resolveTrack(query) {
    const target = isUrl(query) ? query : `ytsearch1:${query}`;
    const res = await execFileAsync(
      this.pythonBin,
      [
        '-m',
        'yt_dlp',
        '--no-playlist',
        '--no-warnings',
        '-f',
        'bestaudio[ext=webm]/bestaudio/best',
        '--print',
        '%(title)s',
        '--print',
        '%(url)s',
        target,
      ],
      { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 1024 * 1024 }
    );

    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length < 2) {
      throw new Error('Nenhum resultado encontrado para essa música.');
    }

    return { title: lines[0], streamUrl: lines[1], query };
  }

  async play(query, { immediate = false } = {}) {
    const cleanQuery = (query ?? '').trim();
    if (!cleanQuery) {
      return { ok: false, error: 'Informe o nome ou link da música.' };
    }

    if (!immediate && this.currentTrack && this.queue.length >= MAX_QUEUE_SIZE) {
      return { ok: false, error: `A fila já está cheia (máximo ${MAX_QUEUE_SIZE} músicas).` };
    }

    const seq = this.playSeq;
    let track;
    try {
      track = await this._resolveTrack(cleanQuery);
    } catch (err) {
      console.error('[Music yt-dlp error]', err.message);
      return { ok: false, error: 'Não consegui encontrar ou carregar essa música agora.' };
    }

    if (this.destroyed || seq !== this.playSeq) {
      return { ok: false, error: 'Pedido cancelado.' };
    }

    if (this.currentTrack && !immediate) {
      this.queue.push(track);
      console.log(`[Music] Adicionada à fila (#${this.queue.length}): ${track.title}`);
      return {
        ok: true,
        acao: 'na_fila',
        titulo: track.title,
        posicao: this.queue.length,
      };
    }

    this._startTrack(track);
    return { ok: true, acao: 'tocando', titulo: track.title };
  }

  _startTrack(track) {
    this._killFfmpeg();
    this.currentTrack = track;

    const ff = spawn(
      'ffmpeg',
      [
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '5',
        '-loglevel',
        'error',
        '-i',
        track.streamUrl,
        '-vn',
        '-f',
        's16le',
        '-ar',
        '48000',
        '-ac',
        '2',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    this.ffmpegProc = ff;

    ff.stderr.setEncoding('utf8');
    ff.stderr.on('data', (msg) => {
      const trimmed = msg.trim();
      if (trimmed) console.error('[Music ffmpeg]', trimmed);
    });

    ff.on('exit', () => {
      if (this.ffmpegProc === ff) {
        this.ffmpegProc = null;
      }
    });

    const startedSeq = this.playSeq;
    this.mixer.attachMusicStream(ff.stdout, () => {
      if (this.destroyed || startedSeq !== this.playSeq) return;
      if (this.currentTrack !== track) return;
      console.log(`[Music] Terminou: ${track.title}`);
      this._advanceQueue();
    });

    console.log(`[Music] Tocando: ${track.title}`);
  }

  _advanceQueue() {
    if (this.destroyed) return;
    if (this.queue.length === 0) {
      this.currentTrack = null;
      return;
    }

    const next = this.queue.shift();
    this._startTrack(next);
  }

  skip() {
    if (!this.currentTrack && this.queue.length === 0) {
      return { ok: false, error: 'Não há nenhuma música tocando no momento.' };
    }

    const skippedTitle = this.currentTrack?.title || '';
    this.playSeq += 1;
    this._killFfmpeg();
    this.mixer.clearMusic();
    this.currentTrack = null;

    if (this.queue.length > 0) {
      const next = this.queue.shift();
      this._startTrack(next);
      return { ok: true, pulou: skippedTitle, tocandoAgora: next.title };
    }

    return { ok: true, pulou: skippedTitle, tocandoAgora: null };
  }

  pause() {
    if (!this.currentTrack) {
      return { ok: false, error: 'Não há nenhuma música tocando.' };
    }
    this.mixer.pauseMusic();
    return { ok: true, pausado: true, titulo: this.currentTrack.title };
  }

  resume() {
    if (!this.currentTrack) {
      return { ok: false, error: 'Não há nenhuma música pausada.' };
    }
    this.mixer.resumeMusic();
    return { ok: true, pausado: false, titulo: this.currentTrack.title };
  }

  togglePause() {
    if (!this.currentTrack) {
      return { ok: false, error: 'Não há nenhuma música tocando.' };
    }
    return this.mixer.isMusicPaused() ? this.resume() : this.pause();
  }

  stop() {
    this.playSeq += 1;
    const previous = this.currentTrack?.title || '';
    const clearedQueue = this.queue.length;
    this.queue = [];
    this._killFfmpeg();
    this.mixer.clearMusic();
    this.currentTrack = null;
    if (previous) {
      console.log(`[Music] Parado: ${previous} (+${clearedQueue} na fila)`);
    }
    return {
      ok: true,
      parou: Boolean(previous || clearedQueue > 0),
      tituloAnterior: previous,
      removidasDaFila: clearedQueue,
    };
  }

  setVolume(percent) {
    const applied = this.mixer.setMusicVolume(percent);
    return { ok: true, volume: applied };
  }

  getStatus() {
    return {
      tocando: Boolean(this.currentTrack),
      pausado: this.mixer.isMusicPaused(),
      atual: this.currentTrack?.title || null,
      volume: this.mixer.getMusicVolumePercent(),
      fila: this.queue.map((t, idx) => `${idx + 1}. ${t.title}`),
    };
  }

  _killFfmpeg() {
    if (this.ffmpegProc) {
      try {
        this.ffmpegProc.kill('SIGKILL');
      } catch {
        // ignore
      }
      this.ffmpegProc = null;
    }
  }

  destroy() {
    this.destroyed = true;
    this.stop();
  }
}
