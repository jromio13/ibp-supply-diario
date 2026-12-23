import { somarMeses } from "./agregar.js";
import type { IbpConfig } from "./config.js";
import type { Buscador, RespostaHttp } from "./odata.js";

export function criarBuscadorFixture(config: IbpConfig, referencia: { y: number; m: number }): Buscador {
  return async (url) => {
    if (url.includes("$metadata")) {
      return texto(metadata(config));
    }
    const select = lerParametro(url, "$select");
    const filtro = lerParametro(url, "$filter");
    if (select.includes("_END_TSTAMP")) {
      return json({ d: { results: [linhaDescoberta(config, referencia)] } });
    }
    if (!filtro.includes(`${config.unidade.campo} eq`)) {
      return json({ d: { results: [] } });
    }
    const oficial = filtro.includes(`${config.versao.campo} eq '${config.versao.oficial}'`);
    const comparacao = filtro.includes(`${config.versao.campo} eq '${config.versao.comparacao}'`);
    if (!oficial && !comparacao) {
      return json({ d: { results: [linha(config, referencia, 0, 1, null)] } });
    }
    const campoPeriodo = `${config.periodo.prefixo}2_TSTAMP`;
    if (!select.includes(campoPeriodo)) {
      return json({ d: { results: [] } });
    }
    const estoque = select.includes(config.blocos[1]?.keyFigure ?? "\n");
    const comTipo = select.includes(config.tipoMaterial.campo);
    if (estoque && !comTipo) {
      return json({ d: { results: [] } });
    }
    const linhas = estoque
      ? linhasEstoque(config, referencia, comparacao)
      : linhasDemanda(config, referencia, comparacao);
    return json({ d: { results: linhas } });
  };
}

function linhasDemanda(config: IbpConfig, referencia: { y: number; m: number }, comparacao: boolean): Record<string, unknown>[] {
  if (comparacao) {
    return [
      linha(config, referencia, 0, 90, null),
      linha(config, referencia, 1, 70, null),
      linha(config, referencia, 2, 90, null),
      linha(config, referencia, 4, 80, null),
    ];
  }
  const atual = somarMeses(referencia.y, referencia.m, 0);
  const meioNoite = Date.UTC(atual.y, atual.m - 1, 1);
  const semFuso = new Date(meioNoite).toISOString().slice(0, 19);
  return [
    linha(config, referencia, -1, 1, null),
    { ...linha(config, referencia, 0, 90, null), [`${config.periodo.prefixo}2_TSTAMP`]: `/Date(${meioNoite})/` },
    { ...linha(config, referencia, 0, 100, null), [`${config.periodo.prefixo}2_TSTAMP`]: semFuso },
    linha(config, referencia, 1, 80, null),
    linha(config, referencia, 2, 100, null),
    linha(config, referencia, 4, 90, null),
  ];
}

function linhasEstoque(config: IbpConfig, referencia: { y: number; m: number }, comparacao: boolean): Record<string, unknown>[] {
  const acabado = config.tipoMaterial.acabado[0] ?? "";
  const [roh, halb] = config.tipoMaterial.insumos;
  if (comparacao) {
    return [linha(config, referencia, 1, 40, acabado)];
  }
  return [
    linha(config, referencia, 1, 40, acabado),
    linha(config, referencia, 2, 60, acabado),
    linha(config, referencia, 1, 10, roh ?? ""),
    linha(config, referencia, 2, 30, halb ?? ""),
    linha(config, referencia, 4, 20, halb ?? ""),
  ];
}

function linha(
  config: IbpConfig,
  referencia: { y: number; m: number },
  delta: number,
  valor: number,
  tipo: string | null,
): Record<string, unknown> {
  const mes = somarMeses(referencia.y, referencia.m, delta);
  const registro: Record<string, unknown> = {
    [`${config.periodo.prefixo}2_TSTAMP`]: new Date(Date.UTC(mes.y, mes.m - 1, 1)).toISOString(),
    [config.blocos[0].keyFigure]: valor,
    [config.blocos[1]?.keyFigure ?? ""]: valor,
  };
  if (tipo !== null) {
    registro[config.tipoMaterial.campo] = tipo;
  }
  return registro;
}

function linhaDescoberta(config: IbpConfig, referencia: { y: number; m: number }): Record<string, unknown> {
  const inicio = Date.UTC(referencia.y, referencia.m - 1, 1);
  const registro: Record<string, unknown> = {};
  const dias = [1, 7, 31, 90, 365, 365, 365];
  config.periodo.niveis.forEach((nivel, indice) => {
    registro[`${config.periodo.prefixo}${nivel}_TSTAMP`] = new Date(inicio).toISOString();
    registro[`${config.periodo.prefixo}${nivel}_END_TSTAMP`] = new Date(inicio + dias[indice] * 86_400_000).toISOString();
  });
  return registro;
}

function metadata(config: IbpConfig): string {
  const props = new Set<string>();
  for (const nivel of config.periodo.niveis) {
    props.add(`${config.periodo.prefixo}${nivel}_TSTAMP`);
    props.add(`${config.periodo.prefixo}${nivel}_END_TSTAMP`);
  }
  props.add(config.unidade.campo);
  props.add(config.versao.campo);
  props.add(config.tipoMaterial.campo);
  props.add(config.atributoQuebra);
  for (const bloco of config.blocos) {
    props.add(bloco.keyFigure);
  }
  const campos = [...props].map((nome) => `<Property Name="${nome}" Type="Edm.String"/>`).join("");
  return `<Schema Namespace="${config.servico}"><EntityType Name="${config.area}Type">${campos}</EntityType><EntitySet Name="${config.area}" EntityType="${config.servico}.${config.area}Type"/></Schema>`;
}

function lerParametro(url: string, nome: string): string {
  const consulta = url.split("?")[1] ?? "";
  return new URLSearchParams(consulta).get(nome) ?? "";
}

function json(valor: unknown): RespostaHttp {
  return { status: 200, body: JSON.stringify(valor), json: valor };
}

function texto(body: string): RespostaHttp {
  return { status: 200, body, json: null };
}
