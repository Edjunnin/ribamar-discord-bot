import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.join(__dirname, 'stt_worker.py');
const STT_TIMEOUT_MS = 15_000;

export class SttClient {
  constructor({ language = 'pt-BR', pythonBin = 'python' } = {}) {
    this.language = language;
    this.pythonBin = pythonBin;
    this.proc = null;
    this.buffer = '';
    this.pending = new Map();
  }

  _ensureWorker() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return this.proc;
    }

    const proc = spawn(this.pythonBin, ['-u', WORKER_PATH], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let nlIdx;
      while ((nlIdx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, nlIdx).trim();
        this.buffer = this.buffer.slice(nlIdx + 1);
        if (!line) continue;

        try {
          const msg = JSON.parse(line);
          const entry = this.pending.get(msg.id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(msg.error));
            } else {
              entry.resolve(msg.text || '');
            }
          }
        } catch (err) {
          console.error('Erro ao parsear saída do STT worker:', err);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (errText) => {
      const trimmed = errText.trim();
      if (trimmed) console.error('[STT stderr]', trimmed);
    });

    proc.on('exit', (code) => {
      this.proc = null;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`STT worker encerrou inesperadamente (código ${code})`));
        this.pending.delete(id);
      }
    });

    this.proc = proc;
    return proc;
  }

  transcribe(wavBuffer) {
    const proc = this._ensureWorker();
    const id = randomUUID();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Timeout na transcrição de áudio'));
      }, STT_TIMEOUT_MS);

      this.pending.set(id, { resolve, reject, timer });

      const payload = JSON.stringify({
        id,
        language: this.language,
        wavBase64: wavBuffer.toString('base64'),
      });

      proc.stdin.write(`${payload}\n`);
    });
  }

  close() {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
      this.proc = null;
    }
  }
}
