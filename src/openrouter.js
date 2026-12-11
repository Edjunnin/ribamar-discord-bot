const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 45_000;

export class OpenRouterError extends Error {
  constructor(message, status, userMessage) {
    super(message);
    this.name = 'OpenRouterError';
    this.status = status;
    this.userMessage = userMessage;
  }
}

export async function askOpenRouter({
  apiKey,
  model,
  systemPrompt,
  history,
  userMessage,
  maxTokens,
  reasoning,
}) {
  const messages = [
    { role: 'system', content: systemPrompt },
    ...history,
    { role: 'user', content: userMessage },
  ];

  const body = {
    model,
    messages,
    max_tokens: maxTokens,
  };
  if (reasoning) {
    body.reasoning = reasoning;
  }

  let response;
  try {
    response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://discord.com',
        'X-Title': 'Discord AI Bot',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new OpenRouterError(
        'OpenRouter request timed out',
        408,
        'A IA demorou demais para responder. Tente novamente em instantes.'
      );
    }
    throw new OpenRouterError(
      `Network error: ${err.message}`,
      0,
      'Erro de conexão ao contatar a IA. Tente novamente.'
    );
  }

  const rawBody = await response.text();
  let data = null;
  try {
    data = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const apiMsg = data?.error?.message || rawBody.slice(0, 200) || 'Unknown error';
    if (response.status === 401) {
      throw new OpenRouterError(
        `OpenRouter 401: ${apiMsg}`,
        401,
        'Chave da API do OpenRouter inválida ou revogada.'
      );
    }
    if (response.status === 402) {
      throw new OpenRouterError(
        `OpenRouter 402: ${apiMsg}`,
        402,
        'Sem créditos suficientes na conta do OpenRouter.'
      );
    }
    if (response.status === 429) {
      throw new OpenRouterError(
        `OpenRouter 429: ${apiMsg}`,
        429,
        'Limite de requisições da IA atingido no momento. Aguarde alguns segundos.'
      );
    }
    throw new OpenRouterError(
      `OpenRouter ${response.status}: ${apiMsg}`,
      response.status,
      `A IA retornou um erro (${response.status}). Tente novamente mais tarde.`
    );
  }

  const content = data?.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new OpenRouterError(
      'OpenRouter returned empty content',
      502,
      'A IA retornou uma resposta vazia. Tente reformular a pergunta.'
    );
  }

  return content;
}
