import { searchWeb } from './websearch.js';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const REQUEST_TIMEOUT_MS = 30_000;

const WEB_SEARCH_TOOL = [
  {
    functionDeclarations: [
      {
        name: 'pesquisar_internet',
        description:
          'Pesquisa notícias atuais, cotações, placares, fatos recentes ou artigos na internet em português. Use sempre que perguntarem sobre algo atual, notícias, preços, placares ou fatos que você não tenha certeza.',
        parameters: {
          type: 'OBJECT',
          properties: {
            consulta: {
              type: 'STRING',
              description: 'Termos curtos e objetivos para pesquisar (ex.: "cotacao dolar hoje", "placar jogo flamengo hoje").',
            },
          },
          required: ['consulta'],
        },
      },
    ],
  },
];

export class GeminiError extends Error {
  constructor(message, status, userMessage) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
    this.userMessage = userMessage;
  }
}

async function callGenerateContent({ apiKey, model, payload }) {
  const url = `${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new GeminiError(
        'Gemini request timed out',
        408,
        'A IA demorou demais para responder. Tente novamente.'
      );
    }
    throw new GeminiError(
      `Network error: ${err.message}`,
      0,
      'Erro de conexão ao contatar a API do Google.'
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
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new GeminiError(
        `Gemini ${response.status}: ${apiMsg}`,
        response.status,
        'Chave da API do Google inválida ou sem permissão.'
      );
    }
    if (response.status === 429) {
      throw new GeminiError(
        `Gemini 429: ${apiMsg}`,
        429,
        'Limite de requisições da API do Google atingido no momento. Aguarde alguns segundos.'
      );
    }
    throw new GeminiError(
      `Gemini ${response.status}: ${apiMsg}`,
      response.status,
      `A API do Google retornou erro (${response.status}).`
    );
  }

  return data;
}

export async function askGemini({
  apiKey,
  model,
  systemPrompt,
  memoryContext = '',
  history,
  userMessage,
  images = [],
  maxTokens,
  disableThinking = false,
  enableWebSearch = true,
}) {
  const userParts = [{ text: userMessage }];
  for (const img of images) {
    userParts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64,
      },
    });
  }

  const contents = [
    ...history.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }],
    })),
    {
      role: 'user',
      parts: userParts,
    },
  ];

    const nowStr = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const enrichedSystemPrompt = `${systemPrompt}${memoryContext || ''}\nData/hora atual (Bras?lia): ${nowStr}.`;

  const generationConfig = { maxOutputTokens: maxTokens };
  if (disableThinking) {
    generationConfig.thinkingConfig = { thinkingLevel: 'MINIMAL' };
  }

  const basePayload = {
    systemInstruction: { parts: [{ text: enrichedSystemPrompt }] },
    contents,
    generationConfig,
    ...(enableWebSearch ? { tools: WEB_SEARCH_TOOL } : {}),
  };

  let data;
  try {
    data = await callGenerateContent({ apiKey, model, payload: basePayload });
  } catch (err) {
    if (disableThinking && err instanceof GeminiError && err.status === 400) {
      return askGemini({
        apiKey,
        model,
        systemPrompt,
        history,
        userMessage,
        images,
        maxTokens,
        disableThinking: false,
        enableWebSearch,
      });
    }
    throw err;
  }

  const firstCandidate = data?.candidates?.[0];
  const modelParts = firstCandidate?.content?.parts || [];
  const fnCallPart = modelParts.find((p) => p.functionCall);

  if (fnCallPart && fnCallPart.functionCall.name === 'pesquisar_internet') {
    const query = fnCallPart.functionCall.args?.consulta || '';
    console.log(`[WebSearch] Pesquisando: "${query}"`);
    const searchResult = await searchWeb(query);

    const followUpContents = [
      ...contents,
      { role: 'model', parts: modelParts },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: 'pesquisar_internet',
              response: searchResult,
            },
          },
        ],
      },
    ];

    data = await callGenerateContent({
      apiKey,
      model,
      payload: {
        systemInstruction: { parts: [{ text: enrichedSystemPrompt }] },
        contents: followUpContents,
        generationConfig,
      },
    });
  }

  const finalParts = data?.candidates?.[0]?.content?.parts || [];
  const text = finalParts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim();

  if (!text) {
    throw new GeminiError(
      'Gemini returned empty content',
      502,
      'A IA retornou uma resposta vazia. Tente novamente.'
    );
  }

  return text;
}
