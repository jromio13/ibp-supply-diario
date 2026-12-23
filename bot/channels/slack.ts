import { slackChannel } from "@grok/agent-sdk/channels/slack";

/**
 * Slack channel (Socket Mode).
 *
 * Tokens: IBP_SUPPLY_DIARIO_SLACK_BOT_TOKEN + IBP_SUPPLY_DIARIO_SLACK_APP_TOKEN
 *
 * Full setup: agent-sdk slack create --dir .
 */
export default slackChannel({
  envPrefix: "IBP_SUPPLY_DIARIO",
  // Streaming and thinking steps default to true.
  suggestedPrompts: [
    { title: "Relatório", message: "Gere o relatório de atendimento do IBP." },
    { title: "Mês a mês", message: "Mostre os cinco cards de atendimento, com o valor de cada mês." },
  ],
});
