import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["smoke"],
  description: "O relatório usa a média dos meses em UTC e não soma percentual.",
  async test(t) {
    await t.send("Gere o relatório de atendimento do IBP.");
    t.succeeded();
    t.calledTool("relatorio_ibp", {
      status: "completed",
      output: (valor) => conferir(valor),
    });
  },
});

function conferir(valor: unknown): boolean {
  if (!valor || typeof valor !== "object" || !("blocos" in valor)) {
    return false;
  }
  const blocos = (valor as { blocos?: Array<{ cards?: Array<Record<string, unknown>> }> }).blocos ?? [];
  const cards = blocos.flatMap((bloco) => bloco.cards ?? []);
  const atual = cards.find((card) => card.titulo === "Mês atual");
  const trimestre = cards.find((card) => card.titulo === "Mês seguinte + 3");
  const insumos = cards.find((card) => card.titulo === "Insumos");
  const comparacao = atual?.comparacao as { direcao?: string } | undefined;
  return atual?.valor === 95
    && comparacao?.direcao === "cima"
    && trimestre?.valor === 90
    && trimestre?.mesesComValor === 3
    && insumos?.valor === 20
    && typeof insumos?.aviso === "string";
}
