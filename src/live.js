import { EventEmitter } from 'node:events';
import { searchWeb } from './websearch.js';

const LIVE_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const LIVE_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'pesquisar_internet',
        description:
          'Pesquisa notícias atuais, cotações, placares, fatos recentes ou informações na internet em português. Use sempre que perguntarem sobre algo atual ou que exija confirmação.',
        parameters: {
          type: 'OBJECT',
          properties: {
            consulta: {
              type: 'STRING',
              description: 'Termos curtos e objetivos para pesquisar em português.',
            },
          },
          required: ['consulta'],
        },
      },
      {
        name: 'tocar_musica',
        description:
          'Busca e toca uma música no canal de voz do Discord. A música continua tocando ao fundo enquanto a conversa segue normalmente.',
        parameters: {
          type: 'OBJECT',
          properties: {
            busca: {
              type: 'STRING',
              description: 'Nome da música e artista, ou URL do YouTube (ex.: "Tipo Susanoo MHRAP").',
            },
          },
          required: ['busca'],
        },
      },
      {
        name: 'parar_musica',
        description:
          'Para imediatamente a música que está tocando no canal de voz do Discord. Use quando pedirem para parar, desligar ou tirar a música.',
        parameters: {
          type: 'OBJECT',
          properties: {},
        },
      },
      {
        name: 'volume_musica',
        description: 'Ajusta o volume da música na call (0 a 100).',
        parameters: {
          type: 'OBJECT',
          properties: {
            porcentagem: {
              type: 'NUMBER',
              description: 'Novo volume em porcentagem (ex.: 20 para baixo, 35 para médio, 70 para alto).',
            },
          },
          required: ['porcentagem'],
        },
      },
    ],
  },
];

export class GeminiLiveSession extends EventEmitter {
  constructor({ apiKey, model, voiceName, systemPrompt, shouldAllowToolCall, onToolCall }) {
    super();
    this.apiKey = apiKey;
    this.model = model.startsWith('models/') ? model : `models/${model}`;
    this.voiceName = voiceName || 'Algenib';
    this.systemPrompt = systemPrompt;
    this.shouldAllowToolCall = shouldAllowToolCall || null;
    this.onToolCall = onToolCall || null;
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this.reconnecting = false;
  }

  connect() {
    if (this.closed) return Promise.resolve();

    return new Promise((resolve, reject) => {
      const url = `${LIVE_WS_BASE}?key=${encodeURIComponent(this.apiKey)}`;
      const ws = new WebSocket(url);
      this.ws = ws;
      this.ready = false;

      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          reject(new Error('Timeout ao conectar na Gemini Live API'));
        }
      }, 10_000);

      ws.onopen = () => {
        if (this.ws !== ws) return;
        ws.send(
          JSON.stringify({
            setup: {
              model: this.model,
              generationConfig: {
                responseModalities: ['AUDIO'],
                thinkingConfig: { thinkingLevel: 'MINIMAL' },
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: this.voiceName },
                  },
                },
              },
              systemInstruction: {
                parts: [{ text: this.systemPrompt }],
              },
              proactivity: { proactiveAudio: true },
              realtimeInputConfig: {
                automaticActivityDetection: {
                  disabled: false,
                  startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
                  endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
                  silenceDurationMs: 450,
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              tools: LIVE_TOOLS,
            },
          })
        );
      };

      ws.onmessage = async (ev) => {
        if (this.ws !== ws) return;
        let msg;
        try {
          const text = typeof ev.data === 'string' ? ev.data : await ev.data.text();
          msg = JSON.parse(text);
        } catch (err) {
          console.error('[LiveAPI parse error]', err.message);
          return;
        }

        if (msg.setupComplete) {
          this.ready = true;
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
          this.emit('ready');
          return;
        }

        if (msg.goAway) {
          console.log('[LiveAPI] goAway recebido, reconectando...');
          this._scheduleReconnect();
          return;
        }

        if (msg.toolCall?.functionCalls?.length) {
          this._handleToolCalls(msg.toolCall.functionCalls).catch((err) => {
            console.error('[LiveAPI tool error]', err.message);
          });
          return;
        }

        const sc = msg.serverContent;
        if (!sc) return;

        if (sc.interrupted) {
          this.emit('interrupted');
        }

        if (sc.inputTranscription?.text) {
          this.emit('inputTranscription', sc.inputTranscription.text);
        }

        if (sc.outputTranscription?.text) {
          this.emit('outputTranscription', sc.outputTranscription.text);
        }

        const parts = sc.modelTurn?.parts || [];
        for (const part of parts) {
          if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm')) {
            const pcm24k = Buffer.from(part.inlineData.data, 'base64');
            this.emit('audio', pcm24k);
          }
        }

        if (sc.turnComplete) {
          this.emit('turnComplete');
        }
      };

      ws.onerror = (ev) => {
        if (this.ws !== ws) return;
        const errMsg = ev.message || 'WebSocket error';
        console.error('[LiveAPI error]', errMsg);
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(errMsg));
        }
      };

      ws.onclose = (ev) => {
        if (this.ws !== ws) return;
        this.ready = false;
        this.ws = null;
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`LiveAPI fechou (${ev.code}): ${ev.reason || 'sem motivo'}`));
          return;
        }
        if (!this.closed) {
          console.warn(`[LiveAPI] Conexão fechada (${ev.code}: ${ev.reason || ''}), reconectando...`);
          this._scheduleReconnect();
        }
      };
    });
  }

  async _handleToolCalls(functionCalls) {
    const functionResponses = [];
    const allowed = this.shouldAllowToolCall ? this.shouldAllowToolCall() : true;

    for (const call of functionCalls) {
      if (!allowed) {
        console.log(`[LiveAPI Tool ignorada] ${call.name}`);
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { ignorado: true, instrucao: 'Conversa paralela; fique em silêncio.' },
        });
        continue;
      }

      if (call.name === 'pesquisar_internet') {
        const consulta = call.args?.consulta || '';
        console.log(`[LiveAPI WebSearch] "${consulta}"`);
        const result = await searchWeb(consulta);
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: result,
        });
        continue;
      }

      if (this.onToolCall) {
        try {
          const result = await this.onToolCall(call.name, call.args || {});
          functionResponses.push({
            id: call.id,
            name: call.name,
            response: result ?? { ok: true },
          });
        } catch (err) {
          console.error(`[LiveAPI Tool ${call.name} error]`, err.message);
          functionResponses.push({
            id: call.id,
            name: call.name,
            response: { ok: false, error: err.message },
          });
        }
      }
    }

    if (functionResponses.length > 0 && this.ready && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
    }
  }

  _detachAndCloseCurrentSocket() {
    const oldWs = this.ws;
    this.ws = null;
    this.ready = false;
    if (oldWs) {
      oldWs.onopen = null;
      oldWs.onmessage = null;
      oldWs.onerror = null;
      oldWs.onclose = null;
      try {
        if (oldWs.readyState === WebSocket.OPEN || oldWs.readyState === WebSocket.CONNECTING) {
          oldWs.close(1000, 'Reconnecting');
        }
      } catch {
        // ignore
      }
    }
  }

  _scheduleReconnect(delayMs = 1000) {
    if (this.closed || this.reconnecting) return;
    this.reconnecting = true;
    setTimeout(async () => {
      if (this.closed) {
        this.reconnecting = false;
        return;
      }
      try {
        this._detachAndCloseCurrentSocket();
        await this.connect();
        this.reconnecting = false;
        console.log('[LiveAPI] Reconectado com sucesso.');
        this.emit('reconnected');
      } catch (err) {
        this.reconnecting = false;
        console.error('[LiveAPI] Falha ao reconectar:', err.message);
        if (!this.closed) {
          this._scheduleReconnect(Math.min(delayMs * 2, 15_000));
        }
      }
    }, delayMs);
  }

  async setVoice(voiceName) {
    this.voiceName = voiceName;
    if (this.closed) return;
    this._detachAndCloseCurrentSocket();
    await this.connect();
  }

  sendSpeakerContext(speakerName) {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN || !speakerName) return;
    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [
            {
              role: 'user',
              parts: [{ text: `(contexto silencioso: quem vai falar agora na call é ${speakerName}; não leia este aviso)` }],
            },
          ],
          turnComplete: false,
        },
      })
    );
  }

  sendAudioPcm16k(pcmBuffer) {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN || !pcmBuffer.length) return;
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: {
            mimeType: 'audio/pcm;rate=16000',
            data: pcmBuffer.toString('base64'),
          },
        },
      })
    );
  }

  sendAudioStreamEnd() {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }

  close() {
    this.closed = true;
    this._detachAndCloseCurrentSocket();
    this.removeAllListeners();
  }
}
