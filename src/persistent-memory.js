import fs from 'fs';
import path from 'path';

const MAX_FACTS = 200;
const MAX_LOG_LINES = 2000;
const MAX_LOG_LINES_KEEP = 1500;
const MAX_CONTEXT_FACTS = 60;
const MAX_CONTEXT_LOG = 24;
const MAX_CACHED_LOGS = 200;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeReadJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function safeWriteJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export class PersistentMemory {
  constructor({ dataDir }) {
    this.dataDir = path.resolve(dataDir || './data');
    this.memoryDir = path.join(this.dataDir, 'memory');
    ensureDir(this.memoryDir);

    this.factsFile = path.join(this.memoryDir, 'facts.json');
    this.stateFile = path.join(this.memoryDir, 'state.json');
    this.logFile = path.join(this.memoryDir, 'history.jsonl');

    this.facts = safeReadJson(this.factsFile, []);
    if (!Array.isArray(this.facts)) this.facts = [];
    this.state = safeReadJson(this.stateFile, {});
    if (!this.state || typeof this.state !== 'object') this.state = {};
    this.recentLogs = this._loadInitialLogs();
  }

  _loadInitialLogs() {
    try {
      if (!fs.existsSync(this.logFile)) return [];
      const raw = fs.readFileSync(this.logFile, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      const parsed = [];
      for (const line of lines.slice(-MAX_CACHED_LOGS)) {
        try {
          parsed.push(JSON.parse(line));
        } catch {
          // skip bad line
        }
      }
      return parsed;
    } catch {
      return [];
    }
  }

  getMode() {
    const m = this.state.mode;
    return m === 'livre' || m === 'obediente' ? m : 'chamado';
  }

  setMode(mode) {
    this.state.mode = mode;
    this._saveState();
  }

  _saveState() {
    try {
      ensureDir(this.memoryDir);
      safeWriteJson(this.stateFile, this.state);
    } catch (err) {
      console.error('[Memory] Erro ao salvar state:', err.message);
    }
  }

  _saveFacts() {
    try {
      ensureDir(this.memoryDir);
      safeWriteJson(this.factsFile, this.facts);
    } catch (err) {
      console.error('[Memory] Erro ao salvar facts:', err.message);
    }
  }

  addFact({ text, author, guildId }) {
    const clean = (text ?? '').toString().trim().replace(/\s+/g, ' ').slice(0, 280);
    if (!clean) return null;
    const exists = this.facts.find(
      (f) => f.text.toLowerCase() === clean.toLowerCase() && (f.guildId || null) === (guildId || null)
    );
    if (exists) return exists;
    const fact = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: clean,
      author: (author ?? '').toString().slice(0, 80) || null,
      guildId: guildId || null,
      createdAt: new Date().toISOString(),
    };
    this.facts.push(fact);
    if (this.facts.length > MAX_FACTS) {
      this.facts = this.facts.slice(-MAX_FACTS);
    }
    this._saveFacts();
    return fact;
  }

  extractFactFromText({ text, author, guildId }) {
    const m = (text || '').match(
      /\b(?:lembra|lembre|anota|anote|guarda|guarde)\s+(?:que\s+)?(.{3,220})$/i
    );
    if (!m) return null;
    const fact = m[1].trim().replace(/[.?!]+$/, '');
    if (!fact) return null;
    const label = author || 'Usuário';
    return this.addFact({ text: `${label}: ${fact}`, author: label, guildId });
  }

  removeFact(text) {
    const needle = (text ?? '').toString().trim().toLowerCase();
    if (!needle) return false;
    const before = this.facts.length;
    this.facts = this.facts.filter((f) => !f.text.toLowerCase().includes(needle));
    if (this.facts.length !== before) {
      this._saveFacts();
      return true;
    }
    return false;
  }

  listFacts(guildId) {
    return this.facts.filter((f) => !f.guildId || !guildId || f.guildId === guildId).slice(-MAX_CONTEXT_FACTS);
  }

  appendLog(entry) {
    try {
      ensureDir(this.memoryDir);
      const item = {
        ts: new Date().toISOString(),
        guildId: entry.guildId || null,
        channelId: entry.channelId || null,
        author: (entry.author ?? '').toString().slice(0, 80) || null,
        role: entry.role === 'assistant' ? 'assistant' : 'user',
        content: (entry.content ?? '').toString().replace(/\s+/g, ' ').slice(0, 500),
      };
      this.recentLogs.push(item);
      if (this.recentLogs.length > MAX_CACHED_LOGS) {
        this.recentLogs = this.recentLogs.slice(-MAX_CACHED_LOGS);
      }
      fs.appendFileSync(this.logFile, JSON.stringify(item) + '\n', 'utf8');
      this._maybeTrimLog();
    } catch (err) {
      console.error('[Memory] Erro ao salvar log:', err.message);
    }
  }

  _maybeTrimLog() {
    try {
      if (!fs.existsSync(this.logFile)) return;
      const stat = fs.statSync(this.logFile);
      // trim only when file gets big (~> 1.5MB) to avoid frequent reads
      if (stat.size < 1_500_000) return;
      const raw = fs.readFileSync(this.logFile, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      if (lines.length > MAX_LOG_LINES) {
        fs.writeFileSync(this.logFile, lines.slice(-MAX_LOG_LINES_KEEP).join('\n') + '\n', 'utf8');
      }
    } catch {
      // ignore
    }
  }

  getRecentLog(guildId, limit = MAX_CONTEXT_LOG) {
    return this.recentLogs
      .filter((obj) => !guildId || !obj.guildId || obj.guildId === guildId)
      .slice(-limit);
  }

  buildContext(guildId) {
    const facts = this.listFacts(guildId);
    const recent = this.getRecentLog(guildId, MAX_CONTEXT_LOG);
    const parts = [];

    if (facts.length > 0) {
      parts.push('Fatos/memórias persistentes sobre este servidor/usuários (lembre disso):');
      for (const f of facts) parts.push(`- ${f.text}`);
    }

    if (recent.length > 0) {
      parts.push('Trechos recentes de conversas anteriores (memória de longo prazo, use como contexto):');
      for (const r of recent) {
        const when = r.ts ? r.ts.slice(0, 16).replace('T', ' ') : '';
        const who = r.author || (r.role === 'assistant' ? 'Ribamar' : 'Usuário');
        const msg = (r.content || '').slice(0, 220);
        if (msg) parts.push(`- [${when}] ${who}: ${msg}`);
      }
    }

    if (parts.length === 0) return '';
    return `\n\nMEMÓRIA PERSISTENTE (dados salvos de conversas anteriores):\n${parts.join('\n')}\nUse essas memórias quando forem relevantes. Se o usuário pedir para lembrar algo, confirme naturalmente e o sistema salvará.`;
  }
}
