import {
  avisosDaConsulta,
  dataEmFuso,
  filtrarTipo,
  inicioDoMesUtc,
  listarMeses,
  montarCard,
  rotuloDia,
  rotuloPeriodo,
  somarMeses,
  type Bloco,
  type Card,
  type Relatorio,
} from "./agregar.js";
import { carregarAmbiente, carregarConfig, redigir, type BlocoConfig, type CardGrupo, type CardJanela, type IbpConfig } from "./config.js";
import { criarBuscadorFixture } from "./fixture.js";
import { consultar, criarBuscador, descobrirNivel, lerMetadados, urlServico, type Buscador, type Consulta, type Linha } from "./odata.js";

type Kv = {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
};

export async function gerarRelatorio(input: {
  agora: Date;
  hoje?: string;
  fixture: boolean;
  kv: Kv | null;
}): Promise<Relatorio> {
  const carregado = carregarConfig();
  if ("erro" in carregado) {
    return relatorioVazio(input.agora, "America/Sao_Paulo", null, [carregado.erro]);
  }
  const config = carregado.config;
  const referencia = resolverDia(input.agora, input.hoje, config.fuso);
  if ("erro" in referencia) {
    return relatorioVazio(input.agora, config.fuso, config, [referencia.erro]);
  }
  const ambiente = carregarAmbiente(config);
  if (!input.fixture && !ambiente.credenciais) {
    const motivo = `Faltam parâmetros para ler o IBP: ${ambiente.faltando.join(", ")}.`;
    return preencher(config, referencia, null, [motivo]);
  }
  const buscador = input.fixture
    ? criarBuscadorFixture(config, referencia)
    : criarBuscador(
        ambiente.credenciais!.usuario,
        ambiente.credenciais!.senha,
        [ambiente.credenciais!.senha, ambiente.credenciais!.usuario],
      );
  const base = input.fixture ? "https://fixture.invalid/sap/opu/odata/IBP/PLANNING_DATA_API_SRV" : urlServico(ambiente.credenciais!.host, config);
  try {
    const meta = await lerMetadados(buscador, base, config.area);
    if (!meta.ok) {
      return preencher(config, referencia, null, [redigir(meta.motivo, segredos(ambiente))]);
    }
    const nivel = await descobrirNivel(buscador, base, config, meta.metadados.propriedades, input.fixture ? null : input.kv);
    if (!nivel.ok) {
      return preencher(config, referencia, null, [redigir(nivel.motivo, segredos(ambiente))]);
    }
    const blocos = await Promise.all(config.blocos.map((bloco) => montarBloco({
      buscador,
      base,
      config,
      bloco,
      propriedades: meta.metadados.propriedades,
      nivel: nivel.nivel,
      referencia,
    })));
    const avisos = [...new Set(blocos.flatMap((bloco) => bloco.avisos))];
    return {
      titulo: "Atendimento IBP",
      geradoEm: input.agora.toISOString(),
      chaveDia: chave(referencia),
      referencia: rotuloDia(referencia),
      area: config.area,
      nivelPeriodo: nivel.nivel,
      blocos: blocos.map((bloco) => ({ titulo: bloco.titulo, cards: bloco.cards })),
      avisos,
    };
  } catch (error) {
    const mensagem = error instanceof Error ? error.message : "falha inesperada";
    return preencher(config, referencia, null, [redigir(`Falha ao montar o relatório: ${mensagem}`, segredos(ambiente))]);
  }
}

async function montarBloco(input: {
  buscador: Buscador;
  base: string;
  config: IbpConfig;
  bloco: BlocoConfig;
  propriedades: string[];
  nivel: number;
  referencia: { y: number; m: number; d: number };
}): Promise<Bloco & { avisos: string[] }> {
  const limites = limitesDoBloco(input.bloco, input.referencia);
  if ("erro" in limites) {
    return {
      titulo: input.bloco.titulo,
      avisos: [],
      cards: input.bloco.cards.map((card) => cardSemJanela(card.titulo, input.config, limites.erro)),
    };
  }
  const pedido = {
    buscador: input.buscador,
    base: input.base,
    config: input.config,
    propriedades: input.propriedades,
    keyFigure: input.bloco.keyFigure,
    nivel: input.nivel,
    inicio: limites.inicio,
    fimExclusivo: limites.fimExclusivo,
    meses: limites.chaves,
    incluirTipoMaterial: input.bloco.separarPorTipoMaterial === true,
  };
  const [oficial, comparacao] = await Promise.all([
    consultar({ ...pedido, versao: input.config.versao.oficial }),
    consultar({ ...pedido, versao: input.config.versao.comparacao }),
  ]);
  const bloqueio = bloqueioDaConsulta(oficial, input.bloco.keyFigure);
  const avisos = avisosDaConsulta(oficial, input.config.versao.oficial);
  if (bloqueio) {
    return {
      titulo: input.bloco.titulo,
      avisos,
      cards: input.bloco.cards.map((card) => cardNaJanela(card, input, limites, [], null, true, bloqueio)),
    };
  }
  const comparar = !oficial.semFiltroVersao;
  const base = comparar && comparacao.estado === "linhas" && !comparacao.semFiltroVersao && !comparacao.truncado
    ? comparacao.linhas
    : null;
  const avisoComparacao = !comparar
    ? undefined
    : comparacao.estado === "erro"
      ? comparacao.motivo
      : undefined;
  return {
    titulo: input.bloco.titulo,
    avisos,
    cards: input.bloco.cards.map((card) => cardNaJanela(card, input, limites, oficial.linhas, base, comparar, undefined, avisoComparacao)),
  };
}

function cardNaJanela(
  spec: CardJanela | CardGrupo,
  input: { config: IbpConfig; referencia: { y: number; m: number; d: number } },
  limites: { meses: Array<{ y: number; m: number }> },
  linhas: Linha[],
  base: Linha[] | null,
  comparar: boolean,
  motivoVazio?: string,
  avisoComparacao?: string,
): Card {
  const meses = "grupo" in spec ? limites.meses : mesesDoCard(spec, input.referencia);
  const grupo = "grupo" in spec ? spec.grupo : null;
  const codigos = grupo === "acabado"
    ? input.config.tipoMaterial.acabado
    : grupo === "insumos"
      ? input.config.tipoMaterial.insumos
      : null;
  const usadas = codigos ? filtrarTipo(linhas, codigos) : linhas;
  const baseUsada = base && codigos ? filtrarTipo(base, codigos) : base;
  const vazio = motivoVazio ?? (codigos && usadas.length === 0
    ? `Nenhuma linha com ${input.config.tipoMaterial.campo} em (${codigos.join(", ")}) nesta janela.`
    : undefined);
  return montarCard({
    titulo: spec.titulo,
    sufixo: input.config.sufixo,
    combinacao: input.config.combinacao,
    meses,
    linhas: usadas,
    base: baseUsada,
    versaoComparacao: input.config.versao.comparacao,
    semFiltroVersao: false,
    comparar,
    motivoVazio: vazio,
    avisoComparacao,
  });
}

function mesesDoCard(
  spec: CardJanela,
  referencia: { y: number; m: number; d: number },
): Array<{ y: number; m: number }> {
  return listarMeses(somarMeses(referencia.y, referencia.m, spec.inicio), somarMeses(referencia.y, referencia.m, spec.fim));
}

function cardNaJanelaReferencia(
  spec: CardJanela | CardGrupo,
  bloco: BlocoConfig,
  config: IbpConfig,
  referencia: { y: number; m: number; d: number },
  motivo: string,
): Card {
  const faixa = "inicio" in spec ? spec : bloco.janela;
  const meses = faixa
    ? listarMeses(somarMeses(referencia.y, referencia.m, faixa.inicio), somarMeses(referencia.y, referencia.m, faixa.fim))
    : [];
  return montarCard({
    titulo: spec.titulo,
    sufixo: config.sufixo,
    combinacao: config.combinacao,
    meses,
    linhas: [],
    base: null,
    versaoComparacao: config.versao.comparacao,
    semFiltroVersao: false,
    comparar: false,
    motivoVazio: motivo,
  });
}

function cardSemJanela(titulo: string, config: IbpConfig, motivo: string): Card {
  return montarCard({
    titulo,
    sufixo: config.sufixo,
    combinacao: config.combinacao,
    meses: [],
    linhas: [],
    base: null,
    versaoComparacao: config.versao.comparacao,
    semFiltroVersao: false,
    comparar: false,
    motivoVazio: motivo,
  });
}

function limitesDoBloco(bloco: BlocoConfig, referencia: { y: number; m: number; d: number }): {
  meses: Array<{ y: number; m: number }>;
  chaves: string[];
  inicio: Date;
  fimExclusivo: Date;
} | { erro: string } {
  const faixas = bloco.separarPorTipoMaterial
    ? bloco.janela ? [bloco.janela] : []
    : bloco.cards.flatMap((card) => "inicio" in card ? [card] : []);
  if (faixas.length === 0) {
    return { erro: `O bloco ${bloco.titulo} está sem janela de meses.` };
  }
  const inicioOffset = Math.min(...faixas.map((faixa) => faixa.inicio));
  const fimOffset = Math.max(...faixas.map((faixa) => faixa.fim));
  const primeiro = somarMeses(referencia.y, referencia.m, inicioOffset);
  const ultimo = somarMeses(referencia.y, referencia.m, fimOffset);
  const meses = listarMeses(primeiro, ultimo);
  return {
    meses,
    chaves: meses.map((mes) => `${mes.y}-${String(mes.m).padStart(2, "0")}`),
    inicio: inicioDoMesUtc(primeiro.y, primeiro.m),
    fimExclusivo: inicioDoMesUtc(somarMeses(ultimo.y, ultimo.m, 1).y, somarMeses(ultimo.y, ultimo.m, 1).m),
  };
}

function bloqueioDaConsulta(consulta: Consulta, keyFigure: string): string | null {
  if (consulta.truncado) {
    return "A consulta atingiu o limite de linhas e o percentual ficaria incompleto.";
  }
  if (consulta.estado === "erro") {
    return consulta.motivo ?? "O IBP não devolveu uma mensagem.";
  }
  if (consulta.estado === "vazio") {
    return consulta.motivo ?? "A consulta configurada respondeu sem linhas nesta janela.";
  }
  if (consulta.linhas.length === 0) {
    return consulta.semData > 0
      ? "Não foi possível ler o mês em UTC das linhas do IBP."
      : `As linhas desta janela vieram sem número em ${keyFigure}.`;
  }
  return null;
}

function preencher(
  config: IbpConfig,
  referencia: { y: number; m: number; d: number },
  nivel: number | null,
  avisos: string[],
): Relatorio {
  const motivo = avisos[0] ?? "Sem dados.";
  return {
    titulo: "Atendimento IBP",
    geradoEm: new Date().toISOString(),
    chaveDia: chave(referencia),
    referencia: rotuloDia(referencia),
    area: config.area,
    nivelPeriodo: nivel,
    blocos: config.blocos.map((bloco) => ({
      titulo: bloco.titulo,
      cards: bloco.cards.map((card) => cardNaJanelaReferencia(card, bloco, config, referencia, motivo)),
    })),
    avisos,
  };
}

function relatorioVazio(agora: Date, fuso: string, config: IbpConfig | null, avisos: string[]): Relatorio {
  const dia = dataEmFuso(agora, fuso);
  if (!config) {
    return {
      titulo: "Atendimento IBP",
      geradoEm: agora.toISOString(),
      chaveDia: chave(dia),
      referencia: rotuloDia(dia),
      area: "",
      nivelPeriodo: null,
      blocos: [],
      avisos,
    };
  }
  return preencher(config, dia, null, avisos);
}

function resolverDia(
  agora: Date,
  hoje: string | undefined,
  fuso: string,
): { y: number; m: number; d: number } | { erro: string } {
  if (!hoje) {
    return dataEmFuso(agora, fuso);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(hoje.trim());
  if (!match) {
    return { erro: "A data de referência precisa ser YYYY-MM-DD." };
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return { erro: "A data de referência não existe." };
  }
  return { y, m, d };
}

function chave(data: { y: number; m: number; d: number }): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${data.y}-${p(data.m)}-${p(data.d)}`;
}

function segredos(ambiente: { credenciais: { usuario: string; senha: string } | null }): string[] {
  return ambiente.credenciais ? [ambiente.credenciais.senha, ambiente.credenciais.usuario] : [];
}

export { rotuloPeriodo };
