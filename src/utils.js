const DISCORD_SAFE_LIMIT = 1950;

export function splitMessage(text, maxLength = DISCORD_SAFE_LIMIT) {
  const cleanText = (text ?? '').trim();
  if (!cleanText) return ['(Sem resposta da IA)'];
  if (cleanText.length <= maxLength) return [cleanText];

  const chunks = [];
  let remaining = cleanText;
  let openFenceLang = null;

  while (remaining.length > 0) {
    const prefix = openFenceLang !== null ? `\`\`\`${openFenceLang}\n` : '';
    const effectiveMax = maxLength - prefix.length - 6;

    if (remaining.length <= effectiveMax) {
      chunks.push(prefix + remaining);
      break;
    }

    let splitIdx = remaining.lastIndexOf('\n', effectiveMax);
    if (splitIdx < Math.floor(effectiveMax * 0.4)) {
      splitIdx = remaining.lastIndexOf(' ', effectiveMax);
    }
    if (splitIdx <= 0) {
      splitIdx = effectiveMax;
    }

    let piece = remaining.slice(0, splitIdx).trimEnd();
    remaining = remaining.slice(splitIdx).trimStart();

    const fullPiece = prefix + piece;
    const fenceState = getOpenCodeFence(fullPiece);

    if (fenceState !== null) {
      chunks.push(`${fullPiece}\n\`\`\``);
      openFenceLang = fenceState;
    } else {
      chunks.push(fullPiece);
      openFenceLang = null;
    }
  }

  return chunks;
}

function getOpenCodeFence(text) {
  let openLang = null;
  const regex = /^```([a-zA-Z0-9_-]*)/gm;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (openLang === null) {
      openLang = match[1] || '';
    } else {
      openLang = null;
    }
  }
  return openLang;
}

export class UserRateLimiter {
  constructor(cooldownMs) {
    this.cooldownMs = cooldownMs;
    this.lastUsed = new Map();
    this.inFlight = new Set();
  }

  check(userId) {
    if (this.inFlight.has(userId)) {
      return { ok: false, reason: 'in_flight' };
    }

    const last = this.lastUsed.get(userId) || 0;
    const elapsed = Date.now() - last;
    if (elapsed < this.cooldownMs) {
      return {
        ok: false,
        reason: 'cooldown',
        remainingSeconds: Math.ceil((this.cooldownMs - elapsed) / 1000),
      };
    }

    return { ok: true };
  }

  start(userId) {
    this.inFlight.add(userId);
    this.lastUsed.set(userId, Date.now());
  }

  finish(userId) {
    this.inFlight.delete(userId);
  }
}

export const SAFE_MENTIONS = {
  parse: [],
  repliedUser: true,
};
