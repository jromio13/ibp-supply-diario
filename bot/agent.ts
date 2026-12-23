import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description: "Lê o SAP IBP e publica os cinco cards de atendimento no Slack, todo dia às 08:00.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  tools: [],
  hosting: {
    secretNames: ["IBP_HOST", "IBP_USER", "IBP_PASSWORD", "IBP_SLACK_CHANNEL"],
  },
});
