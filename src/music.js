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

    return { title: lines[0], streamUrl: lines[1], query, resolvedAt: Date.now() };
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

    await this._startTrack(track);
    return { ok: true, acao: 'tocando', titulo: track.title };
  }

  _prefetchNextTrack() {
    if (this.destroyed || this.queue.length === 0) return;
    const next = this.queue[0];
    if (next.streamUrl && next.resolvedAt && Date.now() - next.resolvedAt < 10 * 60 * 1000) {
      return;
    }
    this._resolveTrack(next.query)
      .then((fresh) => {
        if (!this.destroyed && this.queue[0] === next) {
          next.streamUrl = fresh.streamUrl;
          next.resolvedAt = fresh.resolvedAt;
        }
      })
      .catch(() => {});
  }

  async _startTrack(track, { retried = false } = {}) {
    this._killFfmpeg();
    this.currentTrack = track;
    const startedSeq = this.playSeq;

    // Re-resolve URLs assinadas que ficaram muito tempo na fila (> 15 min)
    const isStale = !track.resolvedAt || Date.now() - track.resolvedAt > 15 * 60 * 1000;
    if (isStale && !retried) {
      try {
        const fresh = await this._resolveTrack(track.query);
        if (this.destroyed || startedSeq !== this.playSeq) return;
        track.streamUrl = fresh.streamUrl;
        track.resolvedAt = fresh.resolvedAt;
      } catch (err) {
        console.warn('[Music] Falha ao renovar URL na fila, tentando URL atual:', err.message);
      }
    }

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
    const startedAt = Date.now();

    ff.stderr.setEncoding('utf8');
    ff.stderr.on('data', (msg) => {
      const trimmed = msg.trim();
      if (trimmed) console.error('[Music ffmpeg]', trimmed);
    });

    ff.on('exit', (code) => {
      if (this.ffmpegProc === ff) {
        this.ffmpegProc = null;
      }
      // Se falhou logo no início com erro, tenta renovar a URL uma vez
      if (
        !this.destroyed &&
        startedSeq === this.playSeq &&
        this.currentTrack === track &&
        code !== 0 &&
        code !== null &&
        Date.now() - startedAt < 2500 &&
        !retried
      ) {
        console.warn(`[Music] ffmpeg saiu com código ${code} no início; renovando stream...`);
        this._resolveTrack(track.query)
          .then((fresh) => {
            if (this.destroyed || startedSeq !== this.playSeq) return;
            track.streamUrl = fresh.streamUrl;
            track.resolvedAt = fresh.resolvedAt;
            this._startTrack(track, { retried: true });
          })
          .catch((err) => {
            console.error('[Music] Falha na renovação, avançando fila:', err.message);
            if (!this.destroyed && startedSeq === this.playSeq) {
              this._advanceQueue();
            }
          });
      }
    });

    this.mixer.attachMusicStream(ff.stdout, () => {
      if (this.destroyed || startedSeq !== this.playSeq) return;
      if (this.currentTrack !== track) return;
      console.log(`[Music] Terminou: ${track.title}`);
      this._advanceQueue();
    });

    console.log(`[Music] Tocando: ${track.title}`);
    this._prefetchNextTrack();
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
