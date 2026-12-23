import { defineSchedule } from "@grok/agent-sdk/schedules";
import { formatarSlack, temNumero, type Relatorio } from "../lib/agregar.js";
import { redigir } from "../lib/config.js";

// 11:00 UTC = 08:00 em America/Sao_Paulo (UTC−3, sem horário de verão).
const CRON_OITO_DA_MANHA = "0 11 * * *";

export default defineSchedule({
  cron: CRON_OITO_DA_MANHA,
  async run({ callTool, host }) {
    const canal = process.env.IBP_SLACK_CHANNEL?.trim();
    if (!canal) {
      throw new Error("IBP_SLACK_CHANNEL não está definido. O relatório não foi publicado.");
    }
    const resultado = await callTool("relatorio_ibp", {});
    if (resultado.isError) {
      throw new Error(redigir(resultado.errorMessage ?? "O relatório não saiu da ferramenta.", [process.env.IBP_PASSWORD, process.env.IBP_USER]));
    }
    const relatorio = resultado.result;
    if (!ehRelatorio(relatorio)) {
      throw new Error("A ferramenta devolveu um resultado sem os cards.");
    }
    const publicado = await host.kv.get(`ibp:slack:${relatorio.chaveDia}`);
    if (publicado && temNumero(relatorio)) {
      return;
    }
    const client = await host.slack.getClient();
    try {
      const post = await client.chat.postMessage({
        channel: canal,
        text: formatarSlack(relatorio),
        unfurl_links: false,
        unfurl_media: false,
      });
      if (temNumero(relatorio)) {
        await host.kv.put(`ibp:slack:${relatorio.chaveDia}`, { ts: post.ts ?? "" });
      }
    } catch (error) {
      throw new Error(mensagemSlack(error));
    }
  },
});

function ehRelatorio(valor: unknown): valor is Relatorio {
  return !!valor && typeof valor === "object" && Array.isArray((valor as Relatorio).blocos) && typeof (valor as Relatorio).chaveDia === "string";
}

function mensagemSlack(error: unknown): string {
  const dados = error && typeof error === "object" && "data" in error ? (error as { data?: { error?: string } }).data : undefined;
  const codigo = dados?.error;
  if (codigo === "not_in_channel") {
    return "O Slack respondeu: o bot não está no canal. Convide o bot para o grupo.";
  }
  if (codigo === "channel_not_found") {
    return "O Slack respondeu: não encontrou o canal de IBP_SLACK_CHANNEL.";
  }
  if (codigo === "invalid_auth" || codigo === "token_revoked" || codigo === "not_authed") {
    return "O Slack respondeu: o token do bot foi recusado.";
  }
  if (codigo) {
    return `O Slack respondeu: ${codigo}.`;
  }
  const texto = error instanceof Error ? error.message : "falha ao publicar";
  return redigir(`O Slack respondeu: ${texto}`, [process.env.IBP_PASSWORD, process.env.IBP_USER]);
}
