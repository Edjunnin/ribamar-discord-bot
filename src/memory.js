const MAX_STORED_CHANNELS = 500;

export class ConversationMemory {
  constructor({ maxMessages, ttlMs }) {
    this.maxMessages = maxMessages;
    this.ttlMs = ttlMs;
    this.store = new Map();
  }

  getHistory(channelId) {
    const entry = this.store.get(channelId);
    if (!entry) return [];

    if (Date.now() - entry.updatedAt > this.ttlMs) {
      this.store.delete(channelId);
      return [];
    }

    return [...entry.messages];
  }

  append(channelId, role, content) {
    const now = Date.now();
    const entry = this.store.get(channelId);
    const messages =
      entry && now - entry.updatedAt <= this.ttlMs ? [...entry.messages] : [];

    messages.push({ role, content });

    const trimmed =
      messages.length > this.maxMessages
        ? messages.slice(messages.length - this.maxMessages)
        : messages;

    this.store.delete(channelId);
    this.store.set(channelId, { messages: trimmed, updatedAt: now });

    if (this.store.size > MAX_STORED_CHANNELS) {
      const oldestKey = this.store.keys().next().value;
      this.store.delete(oldestKey);
    }
  }

  clear(channelId) {
    return this.store.delete(channelId);
  }

  pruneExpired() {
    const now = Date.now();
    for (const [channelId, entry] of this.store.entries()) {
      if (now - entry.updatedAt > this.ttlMs) {
        this.store.delete(channelId);
      }
    }
  }
}
