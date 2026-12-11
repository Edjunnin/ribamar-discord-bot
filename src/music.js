import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const YTDLP_TIMEOUT_MS = 15_000;

function isUrl(input) {
  return /^https?:\/\//i.test(input.trim());
}

export class MusicPlayer {
  constructor(mixer, { pythonBin = 'python' } = {}) {
    this.mixer = mixer;
    this.pythonBin = pythonBin;
    this.ffmpegProc = null;
    this.currentTitle = null;
    this.playSeq = 0;
  }

  async play(query) {
    const cleanQuery = (query ?? '').trim();
    if (!cleanQuery) {
      return { ok: false, error: 'Informe o nome ou link da música.' };
    }

    const seq = ++this.playSeq;
    const target = isUrl(cleanQuery) ? cleanQuery : `ytsearch1:${cleanQuery}`;

    let stdout;
    try {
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
      stdout = res.stdout;
    } catch (err) {
      console.error('[Music yt-dlp error]', err.message);
      return { ok: false, error: 'Não consegui encontrar ou carregar essa música agora.' };
    }

    // Se outra música ou stop foi pedido enquanto buscava, cancela esta
    if (seq !== this.playSeq) {
      return { ok: false, error: 'Pedido cancelado por outro comando.' };
    }

    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length < 2) {
      return { ok: false, error: 'Nenhum resultado encontrado para essa música.' };
    }

    const title = lines[0];
    const streamUrl = lines[1];

    this._killFfmpeg();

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
        streamUrl,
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
    this.currentTitle = title;

    ff.stderr.setEncoding('utf8');
    ff.stderr.on('data', (msg) => {
      const trimmed = msg.trim();
      if (trimmed) console.error('[Music ffmpeg]', trimmed);
    });

    ff.on('exit', () => {
      if (this.ffmpegProc === ff) {
        this.ffmpegProc = null;
        this.currentTitle = null;
      }
    });

    this.mixer.attachMusicStream(ff.stdout);
    console.log(`[Music] Tocando: ${title}`);
    return { ok: true, titulo: title };
  }

  stop() {
    this.playSeq += 1;
    const previous = this.currentTitle;
    this._killFfmpeg();
    this.mixer.clearMusic();
    this.currentTitle = null;
    if (previous) {
      console.log(`[Music] Parado: ${previous}`);
    }
    return { ok: true, parou: Boolean(previous), tituloAnterior: previous || '' };
  }

  setVolume(percent) {
    const applied = this.mixer.setMusicVolume(percent);
    return { ok: true, volume: applied };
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
    this.stop();
  }
}
