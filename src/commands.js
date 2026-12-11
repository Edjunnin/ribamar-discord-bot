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
    .setDescription('Mostra ou altera o modelo ativo do Google Gemini')
    .addStringOption((opt) =>
      opt
        .setName('novo')
        .setDescription('ID do novo modelo Gemini (somente administradores)')
        .setRequired(false)
        .setMaxLength(120)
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
    .setDescription('Alterna se o Ribamar precisa ser chamado pelo nome ou responde livremente')
    .addStringOption((opt) =>
      opt
        .setName('tipo')
        .setDescription('Modo de escuta na call')
        .setRequired(true)
        .addChoices(
          { name: 'Chamado (só responde ao chamar "Ribamar")', value: 'chamado' },
          { name: 'Livre (responde tudo na call sem precisar falar o nome)', value: 'livre' }
        )
    ),
];
