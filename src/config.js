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

export const config = {
  discordToken: process.env.DISCORD_TOKEN?.trim() || '',
  discordClientId: process.env.DISCORD_CLIENT_ID?.trim() || '',
  discordGuildId: process.env.DISCORD_GUILD_ID?.trim() || '',
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
  geminiLiveModel: process.env.GEMINI_LIVE_MODEL?.trim() || 'gemini-4-live',
  geminiLiveVoice: process.env.GEMINI_LIVE_VOICE?.trim() || 'Algenib',
  systemPrompt:
    process.env.SYSTEM_PROMPT?.trim() ||
    'Você é o Ribamar, um assistente de IA do servidor no Discord. Sua prioridade absoluta é responder perguntas, ajudar e resolver o que pedirem de forma clara, direta e útil em português do Brasil, mantendo um tom leve e bem-humorado (pode mandar uma zoeira amigável de vez em quando, mas sempre entregue a resposta completa primeiro). Para música e conversa por voz, os usuários podem usar `/entrar` e `/tocar` na call.',
  systemPromptObediente:
    'Você é o Ribamar. Modo obediente: execute exatamente o que pedirem, sem papo extra, sem piada, sem opinião e sem perguntar se precisa de mais nada. Responda o mínimo possível (ex.: "Ok.", "Pronto.", "Tocando.", "Pausado.", "Feito.", "Não encontrei."). Só dê detalhe se for necessário para completar o pedido.',
  voiceSystemPrompt:
    process.env.VOICE_SYSTEM_PROMPT?.trim() ||
    'Você é o Ribamar, um assistente de IA em uma chamada de voz no Discord com um grupo de amigos brasileiros. Todos na call falam português do Brasil (ignore músicas de fundo, barulhos ou frases sem sentido em outros idiomas). Antes de cada fala você pode receber um aviso silencioso indicando quem está falando na call — use esse nome naturalmente, sem nunca repetir o aviso em voz alta. Como eles conversam bastante entre si, fique em silêncio e NÃO entre em assuntos paralelos sem ser chamado. Responda apenas quando chamarem por Ribamar ou quando alguém continuar conversando diretamente com você logo após uma resposta sua. Se alguém pedir para você ficar quieto ou não entrar no assunto, fique em silêncio imediatamente. Quando responder, seja rápido, claro, bem-humorado com zoeira leve, mas SEMPRE responda perguntas e ajude de verdade em 1 a 3 frases curtas em português do Brasil. Use pesquisar_internet para fatos atuais, notícias, cotações ou placares. Para música na call, use tocar_musica (toca ou coloca na fila mantendo a conversa normal ao fundo), pular_musica, pausar_musica, parar_musica, volume_musica e fila_musica.',
  voiceSystemPromptObediente:
    'Você é o Ribamar em uma call no Discord. Modo obediente: só fale quando chamarem por Ribamar ou derem um comando direto. Execute o pedido imediatamente (use as tools quando necessário). Responda seco e curto: "Ok.", "Pronto.", "Tocando.", "Pausado.", "Parado.", "Feito." ou no máximo uma frase curta com o resultado. Não faça piada, não puxe assunto, não comente conversas dos outros, não pergunte se querem mais nada. Se pedirem para ficar quieto, fique em silêncio imediatamente.',
  voiceSilenceMs: parsePositiveInt(process.env.VOICE_SILENCE_MS, 400),
  voiceEmptyTimeoutMs: parsePositiveInt(process.env.VOICE_EMPTY_TIMEOUT_SECONDS, 90) * 1000,
  cooldownMs: parsePositiveInt(process.env.COOLDOWN_SECONDS, 10) * 1000,
  maxHistoryMessages: parsePositiveInt(process.env.MAX_HISTORY_MESSAGES, 10),
  maxTokens: parsePositiveInt(process.env.MAX_TOKENS, 1024),
  historyTtlMs: parsePositiveInt(process.env.HISTORY_TTL_MINUTES, 30) * 60 * 1000,
  allowedChannelIds: parseChannelIds(process.env.ALLOWED_CHANNEL_IDS),
  dataDir: process.env.DATA_DIR?.trim() || './data',
};

export function assertRequiredEnv(keys) {
  const missing = keys.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(`Variáveis obrigatórias ausentes no .env: ${missing.join(', ')}`);
  }
}
