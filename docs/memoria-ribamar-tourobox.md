# Memória do Projeto Ribamar (Discord Bot) + Deploy na Tourobox

> Documento de memória/contexto do projeto. Reúne o contexto fornecido na sessão e tudo que foi executado/configurado até 2026-12-17.
> **Segurança:** este arquivo registra detalhes operacionais e cita que existem credenciais no `.env` local; **não replique tokens/chaves aqui** e rotacione-os se já foram expostos no histórico do chat.

## 1. Contexto original recebido (resumo fiel)

Workspace: `C:\Users\edjun\code`. Dois bots independentes em Node.js (ESM, `discord.js` v14), ambos usando a API do Google Gemini (`GEMINI_API_KEY` configurada nos respectivos `.env`, que estão no `.gitignore`). Nenhum processo estava rodando em segundo plano; para iniciar qualquer um, basta rodar `npm start` na pasta correspondente.

### 1.1 Ribamar (`C:\Users\edjun\code\discord-ai-bot`)
- **Bot Discord:** `Ribamar 2#3760` (usado no servidor dos amigos).
- **Repositório GitHub (privado):** `https://github.com/Edjunnin/ribamar-discord-bot` (branch `main`, último commit `03df0c3`).
- **Arquivos principais (`src/`):**
  - `index.js`: inicialização, slash commands, menções/DMs com suporte a até 2 imagens anexadas, `VoiceStateUpdate` para auto-desconexão e verificação de permissões em canais/threads.
  - `config.js`: variáveis de ambiente, prompts de texto e voz, timeouts (`VOICE_SILENCE_MS=400`, `VOICE_EMPTY_TIMEOUT_SECONDS=90`).
  - `gemini.js` + `websearch.js`: chat de texto com `gemini-3.5-flash-lite`, visão de imagens, data/hora (`America/Sao_Paulo`) e tool `pesquisar_internet` (Google News RSS + Wikipedia PT).
  - `live.js`: cliente WebSocket da Gemini Live API (`gemini-4-live` padrão, com fallback automático em erro de cota para `gemini-3.8-live` e `gemini-3.1-flash-live-preview`; voz padrão `Algenib`), `thinkingLevel: 'MINIMAL'`, `proactiveAudio: true`, `contextWindowCompression: { slidingWindow: {} }`, `sessionResumption` + recap dos últimos 6 turnos e 7 tools (`pesquisar_internet`, `tocar_musica`, `pular_musica`, `pausar_musica`, `parar_musica`, `volume_musica`, `fila_musica`).
  - `voice.js`: captura Opus via `@discordjs/voice` + `prism-media`, downsample 48kHz estéreo → 16kHz mono com média anti-aliasing + filtro passa-alta 85Hz, pre-roll de 200ms, árbitro dinâmico de falante por RMS, identificação silenciosa do nome de quem fala, filtro fonético para responder ao ser chamado de "Ribamar" (janela de follow-up de 18s e frases de parada) e auto-saída após 90s sem humanos na call.
  - `music.js` + `mixer.js`: reprodução via `python -m yt_dlp` + `ffmpeg` mixada em PCM 48kHz estéreo junto com a voz do bot (auto-ducking para 25% durante a fala, fila, prefetch da próxima faixa, renovação de URL expirada e fade ao pausar).
  - `commands.js` / `deploy-commands.js`: 16 slash commands já registrados (`/entrar`, `/sair`, `/voz`, `/modelo-live`, `/modo`, `/status`, `/resetar-call`, `/tocar`, `/pular`, `/pausar`, `/parar`, `/volume`, `/fila`, `/perguntar`, `/limpar`, `/modelo`).
- **`package.json` (deps):** `@discordjs/voice ^0.19.2`, `@snazzah/davey ^0.2.0`, `discord.js ^14.16.3`, `dotenv ^16.4.7`, `opusscript ^0.0.8`, `prism-media ^1.3.5`, `tweetnacl ^1.0.3`. Scripts: `start`, `dev` (`--watch`), `deploy`.

### 1.2 Admin Bot / Neymar (`C:\Users\edjun\code\discord-admin-bot`)
- **Bot Discord:** `Neymar#2580` (somente chat, para organizar/decorar o servidor pessoal do usuário).
- **Arquivos principais (`src/`):** `index.js` (responde a `/ordenar`, `@menção`, reply ou `AUTO_CHANNEL_ID`, com trava de acesso `OWNER_ID` ou permissão `Administrator`), `gemini-agent.js` (loop multi-etapas, até 10 rodadas de tools por mensagem, `gemini-3.5-flash-lite`, suporta imagens), `server-tools.js` (12 tools: listar_estrutura_servidor, criar_categoria, criar_canal, editar_canal, deletar_canal, criar_cargo, editar_cargo, atribuir_cargo, deletar_cargo, enviar_embed_decorado, editar_servidor, limpar_mensagens), `commands.js`/`deploy-commands.js` (3 slash commands: `/ordenar`, `/limpar`, `/modelo`).
- **`package.json` (deps):** `discord.js ^14.16.3`, `dotenv ^16.4.7`.

### 1.3 Observações do contexto original
- O usuário pode pedir para ligar um dos bots (`npm start`), ajustar comportamento/comandos ou criar novas tools.
- Caso altere `src/commands.js`, rodar `npm run deploy` na pasta do bot alterado.
- Nota de segurança: `DISCORD_TOKEN` (Ribamar) e `GEMINI_API_KEY` foram colados em texto no histórico anterior da sessão e devem ser rotacionados pelo usuário quando desejar. (Os `.env` locais contêm essas credenciais; **não versionar**.)

## 2. Ambiente/infra usado no deploy (Tourobox)

- **PC (Windows):** ADB em `C:\Users\edjun\AppData\Local\Microsoft\WinGet\Packages\Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe\platform-tools\adb.exe`.
- **Box alvo (deploy do Ribamar):** Tourobox_V2 `p281` (Amlogic), **Android 10 (SDK 29)**, `armeabi-v7a`/`armv8l`, 1280x720, ~1 GB RAM (`ro.config.low_ram=true`), `/data` ~3.9 GB. Root de fábrica (`su`), mas sem Depuração por Wi-Fi nativa; porta 5555 fecha ao reiniciar (foi automatizada, ver §4.4).
- **IP da box do servidor:** `192.168.1.20` (ADB: `192.168.1.20:5555`). (Outra box do usuário: `192.168.1.18`.)
- **Apps/estado na box 192.168.1.20 após limpeza:** apenas `me.efesser.flauncher` (FLauncher) e `com.termux`. Bloat Tourobox/Netflix/YouTube removidos ou desativados (ver §3).

## 3. Preparação da Tourobox 192.168.1.20 (antes do bot)

- Removidos: `com.netflix.mediaclient`, `com.new2tourosat.app`, `com.newtourovod.app`.
- Desativados: `com.google.android.youtube.tv`, `com.xbs.tourobox`, `com.xbs.otaupdate_h313o`, `com.oranth.memoryclean`, `com.oranth.openft`, `com.softwinner.miracastReceiver`, `com.google.android.syncadapters.calendar`, `com.google.android.syncadapters.contacts`, `com.google.android.feedback`, `com.google.android.apps.pixelmigrate`, `com.google.android.apps.restore`.
- Otimizações: animações `window/transition/animator_duration_scale = 0.5`; `background_process_limit = 2`; `pm trim-caches`.
- Launcher leve instalado e definido como padrão: **FLauncher** (`me.efesser.flauncher`, armv7, v2025.07.001). Dados do FLauncher foram limpos (`pm clear me.efesser.flauncher`) e o Home redefinido para restaurar a UI.

## 4. Deploy do Ribamar na Tourobox (o que foi feito)

### 4.1 Termux e pacotes
- Termux (já instalado) `v0.118.3` (debug). Bootstrap presente (`/data/data/com.termux/files/usr` com bash). Consegui executar comandos no ambiente Termux via `adb shell run-as com.termux ... /data/data/com.termux/files/usr/bin/bash -lc ...` (e também empurrando scripts para `/sdcard` e copiando).
- `pkg update` + instalação/upgrade de pacotes: `nodejs-lts`, `python`, `ffmpeg`, `tmux`, `ca-certificates`, `openssl-tool`/`python-pip` etc. (houve um prompt de conffile `openssl.cnf` que travou o dpkg; resolvido com `dpkg --configure -a`/`pkg upgrade -y -o Dpkg::Options::=--force-confold`).
- **Versões confirmadas na box:** `node v24.24.0`, `Python 3.14.10`, `ffmpeg 9.1`, `tmux 3.8a`, `yt-dlp 2026.12.12` (instalado via `pip install -U yt-dlp`).

### 4.2 Código do bot
- Projeto copiado de `C:\Users\edjun\code\discord-ai-bot` para a box em `~/ribamar` (`/data/data/com.termux/files/home/ribamar`), **excluindo** `node_modules`, `.git` e `src/src` (tar via `/sdcard`). O `.env` foi copiado junto (contém credenciais; manter privado).
- `npm install --omit=dev` executado na box (34 pacotes adicionados, 0 vulnerabilidades reportadas). Dependência nativa `@snazzah/davey` carregou OK no arm (`node -e "require('@snazzah/davey'); console.log('davey-ok')"` => `davey-ok`).

### 4.3 Execução (tmux) e status
- Bot iniciado em sessão `tmux` nomeada `ribamar`, log em `~/ribamar/bot.log`.
- **Confirmação de funcionamento (log):** `Bot online como Ribamar 2#3760 | Chat: gemini-3.5-flash-lite | Call Live: gemini-4-live (Algenib)`.
- Scripts criados em `~/ribamar/` (executáveis): `start.sh`, `restart.sh`, `stop.sh`.

Conteúdo dos scripts:

**start.sh**
```bash
#!/data/data/com.termux/files/usr/bin/bash
export PATH=/data/data/com.termux/files/usr/bin:$PATH
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export TMPDIR=/data/data/com.termux/files/usr/tmp
cd "$HOME/ribamar" || exit 1

if tmux has-session -t ribamar 2>/dev/null; then
  echo "[Ribamar] Ja esta rodando."
  echo "Para ver o log: tmux attach -t ribamar"
  echo "Para reiniciar: ~/ribamar/restart.sh"
  exit 0
fi

tmux new-session -d -s ribamar "cd $HOME/ribamar && node src/index.js >> $HOME/ribamar/bot.log 2>&1"
sleep 2
if tmux has-session -t ribamar 2>/dev/null; then
  echo "[Ribamar] Iniciado com sucesso."
else
  echo "[Ribamar] Falhou ao iniciar. Veja ~/ribamar/bot.log"
fi
```

**restart.sh**
```bash
#!/data/data/com.termux/files/usr/bin/bash
export PATH=/data/data/com.termux/files/usr/bin:$PATH
export HOME=/data/data/com.termux/files/home
cd "$HOME/ribamar" || exit 1
tmux kill-session -t ribamar 2>/dev/null
tmux new-session -d -s ribamar "cd $HOME/ribamar && node src/index.js >> $HOME/ribamar/bot.log 2>&1"
sleep 2
if tmux has-session -t ribamar 2>/dev/null; then
  echo "[Ribamar] Reiniciado."
else
  echo "[Ribamar] Falhou ao reiniciar. Veja ~/ribamar/bot.log"
fi
```

**stop.sh**
```bash
#!/data/data/com.termux/files/usr/bin/bash
export PATH=/data/data/com.termux/files/usr/bin:$PATH
tmux kill-session -t ribamar 2>/dev/null && echo "[Ribamar] Parado." || echo "[Ribamar] Nao estava rodando."
```

### 4.4 Auto-start no boot + wake + ADB automático
- **Termux:Boot** (app) instalado (`termux-boot-app_v0.8.1+github.debug.apk`, mesma assinatura do Termux) e aberto uma vez para habilitar. **Termux:Widget** instalado (`v0.14.0`).
- Script de boot `~/.termux/boot/ribamar.sh` (executável):
  - `termux-wake-lock` (mantém vivo);
  - **ativa ADB over Wi-Fi no boot** (`su 0 setprop service.adb.tcp.port 5555; su 0 stop adbd; su 0 start adbd`) com fallback `/system/xbin/su` e uma 2ª tentativa após a rede subir;
  - espera ~15s rede subir;
  - sobe o bot em tmux se não estiver rodando.
- Configurações aplicadas via ADB para confiabilidade: Termux e Termux:Boot adicionados à whitelist do doze (`dumpsys deviceidle whitelist +com.termux` / `+com.termux.boot`), `RUN_IN_BACKGROUND allow` para ambos, `wifi_sleep_policy=2` (Wi-Fi não dorme).

**boot: `~/.termux/boot/ribamar.sh`**
```bash
#!/data/data/com.termux/files/usr/bin/bash
export PATH=/data/data/com.termux/files/usr/bin:$PATH
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export TMPDIR=/data/data/com.termux/files/usr/tmp

# Wake lock para manter vivo
termux-wake-lock 2>/dev/null || true

# Ativa ADB over Wi-Fi (tenta via root do sistema)
( su 0 setprop service.adb.tcp.port 5555; su 0 stop adbd; su 0 start adbd ) >/dev/null 2>&1 || true
( /system/xbin/su 0 setprop service.adb.tcp.port 5555; /system/xbin/su 0 stop adbd; /system/xbin/su 0 start adbd ) >/dev/null 2>&1 || true

cd "$HOME/ribamar" || exit 0
# espera rede subir
sleep 15
# tenta de novo apos rede (caso adbd tenha subido antes)
( su 0 setprop service.adb.tcp.port 5555; su 0 start adbd ) >/dev/null 2>&1 || true

if ! tmux has-session -t ribamar 2>/dev/null; then
  tmux new-session -d -s ribamar "cd $HOME/ribamar && node src/index.js >> $HOME/ribamar/bot.log 2>&1"
fi
```

**Efeito prático:** ao ligar a Tourobox na energia (com Wi-Fi), ela sozinha reativa ADB (5555), aplica wake-lock e sobe o Ribamar (~20–40s após boot/rede) — **sem clicar em nada**. Requisito: box ligada e com internet. (Factory reset apaga tudo.)

### 4.5 "Botão"/atalhos na tela (Termux:Widget) e acesso aos apps
- Atalhos em `~/.shortcuts/` (executáveis):
  - **Ribamar**: inicia o bot se parado, ou mostra status/últimas linhas do log (fecha em 15s).
  - **Apps**: abre a grade/lista "Todos os apps" (`com.android.tv.settings/.device.apps.AllAppsActivity`) como atalho fácil.
- Como usar: abrir o app **Termux:Widget** (aparece nos apps do FLauncher) → tocar em **Ribamar** ou **Apps**. (O FLauncher é minimalista e não fixa esse atalho sozinho na home; dá pra favoritar o Termux:Widget no FLauncher. O FLauncher também não suporta widgets nativos de Android.)
- Observação: a tentativa de abrir a grade via `android.intent.action.ALL_APPS` falhou nessa ROM; a atividade que funciona é `com.android.tv.settings/.device.apps.AllAppsActivity`.

**~/.shortcuts/Ribamar**
```bash
#!/data/data/com.termux/files/usr/bin/bash
export PATH=/data/data/com.termux/files/usr/bin:$PATH
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export TMPDIR=/data/data/com.termux/files/usr/tmp

cd "$HOME/ribamar" || exit 1

if tmux has-session -t ribamar 2>/dev/null; then
  echo "=== Ribamar: RODANDO ==="
  echo ""
  echo "Ultimas linhas do log:"
  tail -n 15 "$HOME/ribamar/bot.log" 2>/dev/null
  echo ""
  echo "Toque e segure para opcoes, ou rode:"
  echo "  ~/ribamar/restart.sh  (reiniciar)"
  echo "  ~/ribamar/stop.sh     (parar)"
else
  echo "=== Ribamar: PARADO ==="
  echo "Iniciando..."
  tmux new-session -d -s ribamar "cd $HOME/ribamar && node src/index.js >> $HOME/ribamar/bot.log 2>&1"
  sleep 3
  if tmux has-session -t ribamar 2>/dev/null; then
    echo "=== Ribamar: INICIADO ==="
    tail -n 10 "$HOME/ribamar/bot.log" 2>/dev/null
  else
    echo "=== Falhou ao iniciar ==="
    tail -n 20 "$HOME/ribamar/bot.log" 2>/dev/null
  fi
fi
echo ""
echo "(essa janela fecha em 15s)"
sleep 15
```

**~/.shortcuts/Apps**
```bash
#!/data/data/com.termux/files/usr/bin/bash
# Abre a grade/lista de todos os apps
am start -n com.android.tv.settings/.device.apps.AllAppsActivity >/dev/null 2>&1 || am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER >/dev/null 2>&1
```

## 5. Operação / comandos úteis

- Ver log: `tail -n 50 ~/ribamar/bot.log`
- Sessão tmux: `tmux attach -t ribamar` (desanexar: `Ctrl+B`, depois `D`)
- Iniciar/reiniciar/parar: `~/ribamar/start.sh` | `~/ribamar/restart.sh` | `~/ribamar/stop.sh`
- ADB (PC): `adb connect 192.168.1.20:5555` (a porta 5555 agora é reativada no boot pelo script; se cair manualmente, reativar via Termux/`su`).
- Atualizar código: copiar novos arquivos para `~/ribamar` (preservando `.env`), `npm install --omit=dev` se deps mudarem, depois `~/ribamar/restart.sh`. Se mudar `src/commands.js`, rodar `npm run deploy` na pasta do bot.

## 6. Notas/limites

- **Segurança:** ADB em 5555 aberto no boot = qualquer um na mesma rede pode tentar conectar (e a box é root). Risco baixo em rede doméstica confiável; evite Wi-Fi público. Os tokens/`GEMINI_API_KEY` foram expostos no histórico do chat e estão no `.env` local — **rotacionar**.
- **Consumo elétrico (estimativa):** ~5 W × 12 h/dia × 30 = 1,8 kWh/mês ≈ R$ 1,50–2,00/mês (a ~R$0,85–1,10/kWh); 10 W daria ~R$3–4/mês. 24h/dia dobra.
- **Dependências nativas:** `@snazzah/davey` funcionou em armv7/Android Termux aqui; se reinstalar no futuro e falhar, conferir build/prebuild para Android arm.
- **Confiabilidade:** depende de energia + Wi-Fi. Termux:Boot + wake-lock + doze whitelist configurados; se o Android matar o processo, o boot script o recria no próximo boot (não há watchdog em loop além do boot — pode-se adicionar um cron/watchdog se precisar).
- **Reversão:** `pm enable <pacote>` para reativar apps desativados; remover `~/.termux/boot/ribamar.sh` para desativar auto-start/ADB-no-boot.

## 7. Registro de mudanças (contínuo)

> Instrução do usuário (2026-12-17): a partir de agora, **toda mudança feita no Ribamar deve ser anotada neste arquivo** (com data e descrição do que foi alterado).

- **2026-12-17** — Criado este documento de memória (docs/memoria-ribamar-tourobox.md) consolidando o contexto original e todo o deploy/configuração do Ribamar na Tourobox 192.168.1.20. Definida a convenção: mudanças futuras no Ribamar devem ser registradas aqui.

- **2026-12-17** — Melhoria de captação de voz (para ouvir melhor/mais claro na call): em src/voice.js adicionado limiar de RMS adaptativo ao ruído de fundo (substitui gate fixo muito alto), pré-roll aumentado de 200ms para 400ms, hangover de 400ms (não corta final de palavra/pausas curtas), AGC simples (normaliza voz baixa até 4x para RMS alvo). Em src/config.js VOICE_SILENCE_MS padrão ajustado de 400ms para 600ms (trade-off ~+0,2s para considerar fim de fala, menos corte de frase). Código checado com 
ode --check, enviado à box e bot reiniciado via ~/ribamar/restart.sh.
- **2026-12-17** — Conexão ADB confirmada sem HDMI: box do Ribamar encontrada por varredura de porta 5555 na LAN (boot script reativou ADB). IP atual da box do servidor: 192.168.1.25 (Tourobox_V2 p281, serial CSH313202217715); 192.168.1.26 é a outra Tourobox. Bot confirmado rodando (tmux ibamar, log: Bot online como Ribamar 2#3760 | Chat: gemini-3.5-flash-lite | Call Live: gemini-4-live (Algenib)).

- **2026-12-17** — Revertidas (a pedido do usuário, após relatos de transcrição estranha) as últimas melhorias de captação de voz: src/voice.js e src/config.js restaurados para o estado anterior (git restore) — removidos limiar RMS adaptativo/hangover/AGC/pré-roll 400ms e VOICE_SILENCE_MS voltou ao padrão anterior (400ms). Arquivos revertidos enviados à box (192.168.1.25) e bot reiniciado via ~/ribamar/restart.sh. Bot confirmou online.

- **2026-12-17** — Reaplicadas (a pedido do usuário, para teste no PC) as melhorias de captação de voz no código local: src/voice.js (limiar RMS adaptativo ao ruído de fundo, pré-roll 400ms, hangover 400ms, AGC simples) e src/config.js (VOICE_SILENCE_MS padrão 600ms). 
ode --check OK. Deploy na Tourobox pendente (box 192.168.1.25 offline no momento da mudança).

- **2026-12-17** — Melhorias de captação de voz revertidas novamente no código local (a pedido do usuário: “ficou pior / não responde / entende errado”). src/voice.js e src/config.js voltaram ao estado anterior.

- **2026-12-17** — Implementado modo **obediente/seco**: novo systemPromptObediente/oiceSystemPromptObediente em src/config.js; /modo ganhou opção obediente (além de chamado/livre) em src/commands.js; src/index.js/src/voice.js aplicam o modo (call troca systemInstruction em runtime via live.setSystemPrompt; chat usa prompt obediente). Modo obediente responde curto ("Ok./Pronto./Tocando...") e sem puxar assunto. (Requer 
pm run deploy para atualizar slash command no Discord.)
- **2026-12-17** — Implementada memória persistente em disco (src/persistent-memory.js, data/memory/): fatos (acts.json), estado (state.json, guarda modo), log de conversas (history.jsonl com trim). index.js injeta contexto de memória no prompt de texto e registra mensagens; detecta "lembra que..." para salvar fato. gemini.js aceita memoryContext. oice.js injeta memória no prompt da call. .gitignore atualizado para ignorar data/. 
ode --check OK nos arquivos alterados. Deploy na Tourobox pendente (box offline na hora).

- **2026-12-17** — Melhoria na identificação de falante na call (src/voice.js): resolução de nome do membro com etch quando não está em cache (e atualização do nome quando o fetch completa); contexto de falante reenviado ao Live quando o falante dominante muda (lastSpeakerContextId), não só no primeiro burst; log de troca de falante dominante; resets de contexto em reconnect/reset/setVoice/setModel. Sem mexer na captação de áudio.

- **2026-12-17** — Deploy na Tourobox (192.168.1.25): enviados commands.js, config.js, gemini.js, index.js, live.js, voice.js, persistent-memory.js para ~/ribamar/src/, criado ~/ribamar/data/memory/, bot reiniciado via ~/ribamar/restart.sh. Log confirmou: Bot online como Ribamar 2#3760 | Chat: gemini-3.5-flash-lite | Call Live: gemini-4-live (Algenib). GitHub não atualizado (aguardando teste do usuário).

- **2026-12-17** — Hotfix (box): src/voice.js faltava o método _sendSpeakerContextIfNeeded (erro 	his._sendSpeakerContextIfNeeded is not a function a cada pacote de áudio, impedia resposta na call). Método adicionado, 
ode --check OK, arquivo reenviado para 192.168.1.25 e bot reiniciado.

- **2026-12-17** — Corrigido src/commands.js local: opção obediente do /modo tinha sido perdida na versão local (por isso o deploy global/guild anterior não a incluiu). Reaplicada a opção, redeploy feito no guild 858911921477910528 e global, e commands.js atualizado na box.

- **2026-12-17** — /modo obediente confirmado funcionando pelo usuário. src/commands.js corrigido (opção obediente) e redeploy de slash commands feito (guild 858911921477910528 + global). Código atualizado na box. Repositório GitHub atualizado com as mudanças.

- **2026-12-17** — Revisão e correções pós-deploy: restaurado encoding UTF-8 (acentos que tinham virado `?`) em `src/config.js`, `src/commands.js`, `src/gemini.js`, `src/index.js` e `src/voice.js`; adicionado cache em memória (`recentLogs`) e `extractFactFromText()` compartilhado em `src/persistent-memory.js` (evita `readFileSync` a cada mensagem); integrada gravação de fatos e histórico da call (`appendLog`/`extractFactFromText`) em `src/voice.js` (`turnComplete`). Redeploy global dos 16 slash commands concluído.
