import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { gerarRelatorio } from "../lib/relatorio.js";

export default defineTool({
  description: "Lê o OData do SAP IBP e devolve os cinco cards de atendimento já calculados. Só leitura. Copie valor, motivo, aviso e comparação como vieram; não recalcule percentual.",
  effect: "read",
  inputSchema: z.object({
    hoje: z.string().optional().describe("Data de referência YYYY-MM-DD no fuso do config. Omita para usar o dia corrente."),
  }),
  async execute({ hoje }, ctx) {
    return gerarRelatorio({
      agora: ctx.now(),
      hoje,
      fixture: ctx.session.purpose === "eval",
      kv: ctx.host.kv,
    });
  },
});
