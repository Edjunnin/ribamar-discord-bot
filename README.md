# Ribamar — Discord AI Bot (Chat + Call ao Vivo + Música)

Bot de Discord integrado à API do Google Gemini (chat de texto + chamada de voz em tempo real via Gemini Live API) com busca na web, identificação de falante e reprodução de música simultânea à conversa.

## Requisitos

- Node.js 22+
- Python 3.10+ com `yt-dlp` (`pip install -U yt-dlp`)
- `ffmpeg` disponível no `PATH`

## Instalação e Execução

1. Instale as dependências:
   ```bash
   npm install
   pip install -U yt-dlp
   ```
2. Copie `.env.example` para `.env` e preencha `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` e `GEMINI_API_KEY`.
3. Registre os comandos slash:
   ```bash
   npm run deploy
   ```
4. Inicie o bot:
   ```bash
   npm start
   ```

## Comandos

- `/entrar` — Entra na sua call atual (`gemini-4-live` via Gemini Live API).
- `/sair` — Sai da call de voz (também desconecta automaticamente após 90s sem humanos na sala).
- `/voz` — Troca a voz do Ribamar ao vivo (`Algenib`, `Charon`, `Orus`, `Umbriel`, `Puck`, `Fenrir`).
- `/modelo-live` — Alterna o modelo de voz ao vivo (`gemini-4-live`, `gemini-3.8-live`, `gemini-3.1-flash-live-preview`, `gemini-2.5-flash-native-audio-latest`).
- `/modo` — Alterna entre modo `chamado` (responde ao chamar "Ribamar") e `livre`.
- `/status`, `/resetar-call` — Mostra o status atual da call ou limpa a memória da conversa sem desconectar.
- `/tocar`, `/pular`, `/pausar`, `/parar`, `/volume`, `/fila` — Controle de música e fila na call (também funciona por voz).
- `/perguntar`, `/limpar`, `/modelo` — Interação e controle no chat de texto (com suporte a imagens por menção/reply).
