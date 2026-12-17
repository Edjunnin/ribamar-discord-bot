import { SlashCommandBuilder } from 'discord.js';

export const commands = [
  new SlashCommandBuilder()
    .setName('perguntar')
    .setDescription('Faz uma pergunta para a IA')
    .addStringOption((opt) =>
      opt
        .setName('pergunta')
        .setDescription('O que você quer perguntar?')
        .setRequired(true)
        .setMaxLength(1500)
    )
    .addBooleanOption((opt) =>
      opt
        .setName('privado')
        .setDescription('Se ativado, apenas você verá a resposta')
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('limpar')
    .setDescription('Limpa o histórico de conversa da IA neste canal'),

  new SlashCommandBuilder()
    .setName('modelo')
    .setDescription('Mostra ou altera o modelo ativo do chat de texto (Google Gemini)')
    .addStringOption((opt) =>
      opt
        .setName('novo')
        .setDescription('ID do novo modelo Gemini para texto (somente administradores)')
        .setRequired(false)
        .setMaxLength(120)
    ),

  new SlashCommandBuilder()
    .setName('modelo-live')
    .setDescription('Troca o modelo de voz (Gemini Live API) usado na call')
    .addStringOption((opt) =>
      opt
        .setName('modelo')
        .setDescription('Escolha o modelo da call')
        .setRequired(true)
        .addChoices(
          { name: 'gemini-4-live (Padrão / Mais recente)', value: 'gemini-4-live' },
          { name: 'gemini-3.8-live (Rápido / Alternativo)', value: 'gemini-3.8-live' },
          { name: 'gemini-3.1-flash-live-preview (Alternativo)', value: 'gemini-3.1-flash-live-preview' },
          { name: 'gemini-2.5-flash-native-audio-latest (Estável)', value: 'gemini-2.5-flash-native-audio-latest' }
        )
    ),

  new SlashCommandBuilder()
    .setName('entrar')
    .setDescription('Faz o bot entrar na sua call atual para conversar por voz'),

  new SlashCommandBuilder()
    .setName('sair')
    .setDescription('Remove o bot da call de voz atual'),

  new SlashCommandBuilder()
    .setName('voz')
    .setDescription('Troca a voz do Ribamar na call sem precisar desconectar')
    .addStringOption((opt) =>
      opt
        .setName('estilo')
        .setDescription('Escolha a voz do Ribamar')
        .setRequired(true)
        .addChoices(
          { name: 'Algenib (Grave / Rasgada / Presença)', value: 'Algenib' },
          { name: 'Charon (Grave / Marcante)', value: 'Charon' },
          { name: 'Orus (Firme / Imponente)', value: 'Orus' },
          { name: 'Umbriel (Descontraída / Natural)', value: 'Umbriel' },
          { name: 'Puck (Animada / Expressiva)', value: 'Puck' },
          { name: 'Fenrir (Padrão anterior)', value: 'Fenrir' }
        )
    ),

    new SlashCommandBuilder()
    .setName('modo')
    .setDescription('Alterna o comportamento do Ribamar (chamado, livre ou obediente/seco)')
    .addStringOption((opt) =>
      opt
        .setName('tipo')
        .setDescription('Modo de comportamento')
        .setRequired(true)
        .addChoices(
          { name: 'Chamado (só responde ao chamar "Ribamar")', value: 'chamado' },
          { name: 'Livre (responde sem precisar falar o nome)', value: 'livre' },
          { name: 'Obediente (só obedece e responde seco: "Ok.")', value: 'obediente' }
        )
    ),

  new SlashCommandBuilder()
    .setName('tocar')
    .setDescription('Toca uma música na call (ou adiciona à fila se já estiver tocando)')
    .addStringOption((opt) =>
      opt
        .setName('musica')
        .setDescription('Nome da música/artista ou link do YouTube')
        .setRequired(true)
        .setMaxLength(300)
    ),

  new SlashCommandBuilder()
    .setName('pular')
    .setDescription('Pula para a próxima música da fila'),

  new SlashCommandBuilder()
    .setName('pausar')
    .setDescription('Pausa ou retoma a música atual na call'),

  new SlashCommandBuilder()
    .setName('parar')
    .setDescription('Para a música e limpa a fila'),

  new SlashCommandBuilder()
    .setName('volume')
    .setDescription('Ajusta o volume da música na call (0 a 100)')
    .addIntegerOption((opt) =>
      opt
        .setName('nivel')
        .setDescription('Volume em porcentagem (ex.: 35)')
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(100)
    ),

  new SlashCommandBuilder()
    .setName('fila')
    .setDescription('Mostra a música atual e a fila de músicas na call'),

  new SlashCommandBuilder()
    .setName('status')
    .setDescription('Mostra o estado atual do Ribamar (modelo, voz, modo e música)'),

  new SlashCommandBuilder()
    .setName('resetar-call')
    .setDescription('Limpa a memória da conversa atual na call sem desconectar'),
];
