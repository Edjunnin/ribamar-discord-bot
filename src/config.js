import 'dotenv/config';

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseChannelIds(raw) {
  if (!raw || !raw.trim()) return null;
  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

function parseWordList(raw, fallback) {
  const source = raw?.trim() ? raw : fallback.join(',');
  return source
    .split(',')
    .map((w) =>
      w
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    )
    .filter(Boolean);
}

export const config = {
  discordToken: process.env.DISCORD_TOKEN?.trim() || '',
  discordClientId: process.env.DISCORD_CLIENT_ID?.trim() || '',
  discordGuildId: process.env.DISCORD_GUILD_ID?.trim() || '',
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
  geminiLiveModel: process.env.GEMINI_LIVE_MODEL?.trim() || 'gemini-3.1-flash-live-preview',
  geminiLiveVoice: process.env.GEMINI_LIVE_VOICE?.trim() || 'Algenib',
  systemPrompt:
    process.env.SYSTEM_PROMPT?.trim() ||
    'Você é o Ribamar, um assistente de IA do servidor no Discord. Sua prioridade absoluta é responder perguntas, ajudar e resolver o que pedirem de forma clara, direta e útil em português do Brasil, mantendo um tom leve e bem-humorado (pode mandar uma zoeira amigável de vez em quando, mas sempre entregue a resposta completa primeiro). Nunca se recuse a ajudar nem finja executar ações que você não tem acesso; se não puder fazer algo (como tocar música na call), avise direto com bom humor.',
  voiceSystemPrompt:
    process.env.VOICE_SYSTEM_PROMPT?.trim() ||
    'Você é o Ribamar, um assistente de IA em uma chamada de voz no Discord com um grupo de amigos brasileiros. Todos na call falam português do Brasil (ignore músicas de fundo, barulhos ou frases sem sentido). Antes de cada fala você receberá uma marcação interna como [Falante atual na call: Nome] indicando exatamente qual pessoa está falando naquele momento — use esse nome naturalmente para saber com quem está conversando, sem nunca ler a marcação em voz alta. Como eles conversam bastante entre si, fique em silêncio e NÃO entre em assuntos paralelos sem ser chamado. Responda apenas quando chamarem por Ribamar ou quando alguém continuar conversando diretamente com você logo após uma resposta sua. Se alguém pedir para você ficar quieto ou não entrar no assunto, fique em silêncio imediatamente. Quando responder, seja rápido, claro, bem-humorado com zoeira leve, mas SEMPRE responda perguntas e ajude de verdade em 1 a 3 frases curtas em português do Brasil. Use pesquisar_internet sempre que pedirem informações atuais, notícias, cotações ou placares. Você pode tocar música na call usando tocar_musica (a música continua tocando ao fundo enquanto vocês conversam), parar a música quando pedirem usando parar_musica e mudar o volume com volume_musica.',
  voiceSilenceMs: parsePositiveInt(process.env.VOICE_SILENCE_MS, 400),
  voiceMinAudioBytes: parsePositiveInt(process.env.VOICE_MIN_AUDIO_BYTES, 28000),
  voiceWakeWords: parseWordList(process.env.VOICE_WAKE_WORDS, [
    'ribamar',
    'ribama',
    'ibamar',
    'hiba',
    'ribamara',
    'riba',
  ]),
  cooldownMs: parsePositiveInt(process.env.COOLDOWN_SECONDS, 10) * 1000,
  maxHistoryMessages: parsePositiveInt(process.env.MAX_HISTORY_MESSAGES, 10),
  maxTokens: parsePositiveInt(process.env.MAX_TOKENS, 1024),
  historyTtlMs: parsePositiveInt(process.env.HISTORY_TTL_MINUTES, 30) * 60 * 1000,
  allowedChannelIds: parseChannelIds(process.env.ALLOWED_CHANNEL_IDS),
};

export function assertRequiredEnv(keys) {
  const missing = keys.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(`Variáveis obrigatórias ausentes no .env: ${missing.join(', ')}`);
  }
}
