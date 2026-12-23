import type { Combinacao } from "./config.js";
import { chaveMesUtc, type Consulta, type Linha } from "./odata.js";

export type MesCard = {
  rotulo: string;
  valor: number | null;
};

export type Comparacao = {
  base: number;
  diferenca: number;
  percentual: number | null;
  direcao: "cima" | "baixo" | "igual";
};

export type Card = {
  titulo: string;
  valor: number | null;
  sufixo: string;
  periodo: string;
  meses: MesCard[];
  mesesComValor: number;
  combinacao: Combinacao;
  comparacao?: Comparacao;
  motivo?: string;
  aviso?: string;
};

export type Bloco = {
  titulo: string;
  cards: Card[];
};

export type Relatorio = {
  titulo: string;
  geradoEm: string;
  chaveDia: string;
  referencia: string;
  area: string;
  nivelPeriodo: number | null;
  blocos: Bloco[];
  avisos: string[];
};

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const AVISO_VERSOES = "Os números são de todas as versões juntas.";

export function dataEmFuso(agora: Date, fuso: string): { y: number; m: number; d: number } {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(agora);
  const pegar = (tipo: Intl.DateTimeFormatPartTypes) => Number(partes.find((parte) => parte.type === tipo)?.value);
  return { y: pegar("year"), m: pegar("month"), d: pegar("day") };
}

export function somarMeses(y: number, m: number, delta: number): { y: number; m: number } {
  const total = y * 12 + (m - 1) + delta;
  const ano = Math.floor(total / 12);
  return { y: ano, m: total - ano * 12 + 1 };
}

export function listarMeses(inicio: { y: number; m: number }, fim: { y: number; m: number }): Array<{ y: number; m: number }> {
  const meses = [];
  let cursor = inicio;
  for (let i = 0; i < 36; i += 1) {
    meses.push(cursor);
    if (cursor.y === fim.y && cursor.m === fim.m) {
      return meses;
    }
    cursor = somarMeses(cursor.y, cursor.m, 1);
  }
  return meses;
}

export function inicioDoMesUtc(y: number, m: number): Date {
  return new Date(Date.UTC(y, m - 1, 1));
}

export function chaveMes(y: number, m: number): string {
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function rotuloMes(y: number, m: number): string {
  return `${MESES[m - 1]}/${String(y).slice(-2)}`;
}

export function rotuloPeriodo(meses: Array<{ y: number; m: number }>): string {
  if (meses.length === 0) {
    return "";
  }
  const primeiro = rotuloMes(meses[0].y, meses[0].m);
  const ultimo = rotuloMes(meses[meses.length - 1].y, meses[meses.length - 1].m);
  return primeiro === ultimo ? primeiro : `${primeiro} – ${ultimo}`;
}

export function rotuloDia(data: { y: number; m: number; d: number }): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(data.d)}/${p(data.m)}/${data.y}`;
}

export function arredondar(valor: number): number {
  return Math.round((valor + Number.EPSILON) * 100) / 100;
}

export function montarCard(input: {
  titulo: string;
  sufixo: string;
  combinacao: Combinacao;
  meses: Array<{ y: number; m: number }>;
  linhas: Linha[];
  base: Linha[] | null;
  versaoComparacao: string;
  semFiltroVersao: boolean;
  comparar: boolean;
  motivoVazio?: string;
  avisoComparacao?: string;
}): Card {
  const atual = resumir(input.linhas, input.meses, input.combinacao);
  const card: Card = {
    titulo: input.titulo,
    valor: atual.valor,
    sufixo: input.sufixo,
    periodo: rotuloPeriodo(input.meses),
    meses: atual.meses,
    mesesComValor: atual.mesesComValor,
    combinacao: input.combinacao,
  };
  if (atual.valor === null) {
    card.motivo = input.motivoVazio ?? atual.motivo;
    return card;
  }
  if (!input.comparar) {
    return card;
  }
  if (input.semFiltroVersao) {
    card.aviso = AVISO_VERSOES;
    return card;
  }
  if (!input.base) {
    card.aviso = input.avisoComparacao ?? `a versão ${input.versaoComparacao} não retornou dados nesta janela`;
    return card;
  }
  const anterior = resumir(input.base, input.meses, input.combinacao);
  if (anterior.valor === null) {
    card.aviso = `a versão ${input.versaoComparacao} não retornou dados nesta janela`;
    return card;
  }
  const diferenca = arredondar(atual.valor - anterior.valor);
  card.comparacao = {
    base: anterior.valor,
    diferenca,
    percentual: anterior.valor === 0 ? null : arredondar((diferenca / anterior.valor) * 100),
    direcao: diferenca > 0 ? "cima" : diferenca < 0 ? "baixo" : "igual",
  };
  if (anterior.valor === 0) {
    card.aviso = `a versão ${input.versaoComparacao} está em 0; não há diferença percentual`;
  }
  return card;
}

export function motivoDaConsulta(consulta: Consulta, keyFigure: string): string | null {
  if (consulta.truncado) {
    return "A consulta atingiu o limite de linhas e o percentual ficaria incompleto.";
  }
  if (consulta.estado === "erro") {
    return consulta.motivo ?? "O IBP não devolveu uma mensagem.";
  }
  if (consulta.estado === "vazio") {
    return consulta.motivo ?? "A consulta configurada respondeu sem linhas nesta janela.";
  }
  if (consulta.linhas.length === 0 && consulta.semData > 0) {
    return "Não foi possível ler o mês em UTC das linhas do IBP.";
  }
  if (consulta.linhas.every((linha) => linha.valor === null)) {
    return `As linhas desta janela vieram sem número em ${keyFigure}.`;
  }
  return null;
}

export function avisosDaConsulta(consulta: Consulta, versaoOficial: string): string[] {
  const avisos: string[] = [];
  if (consulta.semFiltroVersao && consulta.estado === "linhas" && !consulta.truncado) {
    avisos.push(AVISO_VERSOES);
  }
  if (consulta.semFiltroUnidade && consulta.estado === "linhas" && !consulta.truncado) {
    avisos.push("A consulta saiu sem o filtro de unidade. O número pode estar em outra unidade.");
  }
  if (consulta.foraDaJanela > 0) {
    const texto = consulta.foraDaJanela === 1
      ? "1 linha foi descartada porque o mês em UTC está fora da janela."
      : `${consulta.foraDaJanela} linhas foram descartadas porque o mês em UTC está fora da janela.`;
    avisos.push(texto);
  }
  if (consulta.usouQuebra) {
    avisos.push(`A área não entregou o mês sozinho; a consulta incluiu a quebra além de ${versaoOficial}.`);
  }
  return avisos;
}

export function filtrarTipo(linhas: Linha[], codigos: string[]): Linha[] {
  const aceitos = new Set(codigos);
  return linhas.filter((linha) => linha.tipoMaterial !== null && aceitos.has(linha.tipoMaterial));
}

export function formatarSlack(relatorio: Relatorio): string {
  const numero = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
  const linhas = [`*${relatorio.titulo}* — ${relatorio.referencia}`, `Área ${relatorio.area}`];
  if (relatorio.avisos.length > 0) {
    linhas.push(...relatorio.avisos.map((aviso) => aviso));
  }
  for (const bloco of relatorio.blocos) {
    linhas.push("", `*${bloco.titulo}*`);
    for (const card of bloco.cards) {
      const avisosGerais = new Set(relatorio.avisos);
      if (card.valor === null) {
        linhas.push(`• ${card.titulo} (${card.periodo}): sem valor — ${card.motivo ?? "sem linhas nesta janela"}`);
      } else {
        const comparacao = textoComparacao(card, numero);
        linhas.push(`• ${card.titulo} (${card.periodo}): ${numero.format(card.valor)}${card.sufixo}${comparacao}`);
        if (card.aviso && !avisosGerais.has(card.aviso)) {
          linhas.push(`  ${card.aviso}`);
        }
      }
      if (card.meses.length > 1) {
        linhas.push(`  ${card.meses.map((mes) => mes.valor === null ? `${mes.rotulo} sem valor` : `${mes.rotulo} ${numero.format(mes.valor)}${card.sufixo}`).join(" · ")}`);
      }
    }
  }
  return linhas.join("\n");
}

export function temNumero(relatorio: Relatorio): boolean {
  return relatorio.blocos.some((bloco) => bloco.cards.some((card) => card.valor !== null));
}

function resumir(
  linhas: Linha[],
  meses: Array<{ y: number; m: number }>,
  combinacao: Combinacao,
): { valor: number | null; meses: MesCard[]; mesesComValor: number; motivo: string } {
  const porMes = new Map<string, number[]>();
  for (const linha of linhas) {
    if (linha.valor === null) {
      continue;
    }
    const chave = chaveMesUtc(linha.epochMs);
    const lista = porMes.get(chave) ?? [];
    lista.push(linha.valor);
    porMes.set(chave, lista);
  }
  const detalhe = meses.map((mes) => {
    const valores = porMes.get(chaveMes(mes.y, mes.m)) ?? [];
    const media = valores.length > 0 ? arredondar(valores.reduce((soma, valor) => soma + valor, 0) / valores.length) : null;
    return { rotulo: rotuloMes(mes.y, mes.m), valor: media };
  });
  const comValor = detalhe.filter((mes): mes is { rotulo: string; valor: number } => mes.valor !== null);
  if (comValor.length === 0) {
    return {
      valor: null,
      meses: detalhe,
      mesesComValor: 0,
      motivo: "Nenhum mês desta janela veio com valor. Mês sem linha não entra como zero.",
    };
  }
  const valor = combinacao === "soma"
    ? arredondar(comValor.reduce((soma, mes) => soma + mes.valor, 0))
    : arredondar(comValor.reduce((soma, mes) => soma + mes.valor, 0) / comValor.length);
  return { valor, meses: detalhe, mesesComValor: comValor.length, motivo: "" };
}

function textoComparacao(card: Card, numero: Intl.NumberFormat): string {
  if (!card.comparacao) {
    return "";
  }
  const seta = card.comparacao.direcao === "cima" ? "↑" : card.comparacao.direcao === "baixo" ? "↓" : "→";
  const percentual = card.comparacao.percentual === null ? "" : ` (${numero.format(card.comparacao.percentual)}%)`;
  return ` · base ${numero.format(card.comparacao.base)}${card.sufixo} · ${seta} ${numero.format(card.comparacao.diferenca)}${percentual}`;
}
