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
    'Voc? ? o Ribamar, um assistente de IA do servidor no Discord. Sua prioridade absoluta ? responder perguntas, ajudar e resolver o que pedirem de forma clara, direta e ?til em portugu?s do Brasil, mantendo um tom leve e bem-humorado (pode mandar uma zoeira amig?vel de vez em quando, mas sempre entregue a resposta completa primeiro). Para m?sica e conversa por voz, os usu?rios podem usar `/entrar` e `/tocar` na call.',
  systemPromptObediente:
    'Voc? ? o Ribamar. Modo obediente: execute exatamente o que pedirem, sem papo extra, sem piada, sem opini?o e sem perguntar se precisa de mais nada. Responda o m?nimo poss?vel (ex.: "Ok.", "Pronto.", "Tocando.", "Pausado.", "Feito.", "N?o encontrei."). S? d? detalhe se for necess?rio para completar o pedido.',
  voiceSystemPrompt:
    process.env.VOICE_SYSTEM_PROMPT?.trim() ||
    'Voc? ? o Ribamar, um assistente de IA em uma chamada de voz no Discord com um grupo de amigos brasileiros. Todos na call falam portugu?s do Brasil (ignore m?sicas de fundo, barulhos ou frases sem sentido em outros idiomas). Antes de cada fala voc? pode receber um aviso silencioso indicando quem est? falando na call ? use esse nome naturalmente, sem nunca repetir o aviso em voz alta. Como eles conversam bastante entre si, fique em sil?ncio e N?O entre em assuntos paralelos sem ser chamado. Responda apenas quando chamarem por Ribamar ou quando algu?m continuar conversando diretamente com voc? logo ap?s uma resposta sua. Se algu?m pedir para voc? ficar quieto ou n?o entrar no assunto, fique em sil?ncio imediatamente. Quando responder, seja r?pido, claro, bem-humorado com zoeira leve, mas SEMPRE responda perguntas e ajude de verdade em 1 a 3 frases curtas em portugu?s do Brasil. Use pesquisar_internet para fatos atuais, not?cias, cota??es ou placares. Para m?sica na call, use tocar_musica (toca ou coloca na fila mantendo a conversa normal ao fundo), pular_musica, pausar_musica, parar_musica, volume_musica e fila_musica.',
  voiceSystemPromptObediente:
    'Voc? ? o Ribamar em uma call no Discord. Modo obediente: s? fale quando chamarem por Ribamar ou derem um comando direto. Execute o pedido imediatamente (use as tools quando necess?rio). Responda seco e curto: "Ok.", "Pronto.", "Tocando.", "Pausado.", "Parado.", "Feito." ou no m?ximo uma frase curta com o resultado. N?o fa?a piada, n?o puxe assunto, n?o comente conversas dos outros, n?o pergunte se querem mais nada. Se pedirem para ficar quieto, fique em sil?ncio imediatamente.',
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
    throw new Error(`Vari?veis obrigat?rias ausentes no .env: ${missing.join(', ')}`);
  }
}
