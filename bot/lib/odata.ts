import type { IbpConfig } from "./config.js";
import { redigir } from "./config.js";

export type Linha = {
  epochMs: number;
  valor: number | null;
  tipoMaterial: string | null;
};

export type RespostaHttp = {
  status: number;
  body: string;
  json: unknown | null;
};

export type Buscador = (url: string) => Promise<RespostaHttp>;

export type Metadados = {
  propriedades: string[];
  entitySets: string[];
};

export type Consulta = {
  estado: "linhas" | "vazio" | "erro";
  linhas: Linha[];
  motivo?: string;
  sugestoes?: string[];
  semFiltroVersao: boolean;
  semFiltroUnidade: boolean;
  usouQuebra: boolean;
  truncado: boolean;
  foraDaJanela: number;
  semData: number;
  lidas: number;
};

type Tentativa = {
  versao: string | null;
  unidade: string | null;
  quebra: string | null;
};

type Kv = {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
};

const MS_DIA = 86_400_000;
const CACHE_NIVEL = "ibp:nivel-periodo";

export function urlServico(host: string, config: IbpConfig): string {
  const caminho = config.caminho.startsWith("/") ? config.caminho : `/${config.caminho}`;
  return `https://${host}${caminho.replace(/\/+$/, "")}/${config.servico}`;
}

export function criarBuscador(usuario: string, senha: string, segredos: string[]): Buscador {
  const token = Buffer.from(`${usuario}:${senha}`, "utf8").toString("base64");
  return async (url) => {
    let resposta: Response;
    try {
      resposta = await fetch(url, {
        method: "GET",
        redirect: "manual",
        headers: {
          Authorization: `Basic ${token}`,
          Accept: url.includes("$metadata") ? "application/xml, text/xml" : "application/json",
        },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      const mensagem = error instanceof Error ? error.message : "falha de rede";
      return { status: 0, body: redigir(mensagem, segredos), json: null };
    }
    if (resposta.status >= 300 && resposta.status < 400) {
      return { status: resposta.status, body: "", json: null };
    }
    const body = redigir(await resposta.text(), segredos);
    let json: unknown | null = null;
    try {
      json = JSON.parse(body);
    } catch {
      json = null;
    }
    return { status: resposta.status, body, json };
  };
}

export async function lerMetadados(
  buscador: Buscador,
  base: string,
  area: string,
): Promise<{ ok: true; metadados: Metadados } | { ok: false; motivo: string; sugestoes?: string[] }> {
  const resposta = await buscador(`${base}/$metadata`);
  if (resposta.status === 0) {
    return { ok: false, motivo: `Não foi possível falar com o IBP: ${resposta.body || "falha de rede"}.` };
  }
  if (resposta.status >= 300 && resposta.status < 400) {
    return { ok: false, motivo: "O IBP redirecionou o $metadata. A consulta não seguiu o redirecionamento." };
  }
  if (resposta.status !== 200) {
    return { ok: false, motivo: mensagemHttp(resposta) };
  }
  const entitySets = nomesDeTag(resposta.body, "EntitySet");
  if (!entitySets.includes(area)) {
    const sugestoes = sugerir(area, entitySets);
    const lista = sugestoes.length > 0 ? ` Nomes parecidos: ${sugestoes.join(", ")}.` : " Nenhum nome parecido no serviço.";
    return {
      ok: false,
      motivo: `A área ${area} não está no $metadata.${lista}`,
      sugestoes,
    };
  }
  const tipo = tipoDaArea(resposta.body, area);
  const bloco = tipo ? blocoEntityType(resposta.body, tipo) : null;
  const propriedades = bloco ? nomesDePropriedade(bloco) : [];
  if (propriedades.length === 0) {
    return {
      ok: false,
      motivo: `O $metadata da área ${area} não listou propriedades.`,
    };
  }
  return { ok: true, metadados: { propriedades, entitySets } };
}

export async function descobrirNivel(
  buscador: Buscador,
  base: string,
  config: IbpConfig,
  propriedades: string[],
  kv: Kv | null,
): Promise<{ ok: true; nivel: number } | { ok: false; motivo: string; sugestoes?: string[] }> {
  const cache = kv ? await lerCache(kv, config) : null;
  if (cache !== null && camposDoNivel(config, cache).every((campo) => propriedades.includes(campo))) {
    return { ok: true, nivel: cache };
  }
  const niveis = config.periodo.niveis.filter((nivel) =>
    camposDoNivel(config, nivel).every((campo) => propriedades.includes(campo)),
  );
  if (niveis.length === 0) {
    const amostra = config.periodo.niveis.flatMap((nivel) => camposDoNivel(config, nivel));
    const sugestoes = [...new Set(amostra.flatMap((campo) => sugerir(campo, propriedades)))].slice(0, 8);
    const lista = sugestoes.length > 0 ? ` Nomes parecidos: ${sugestoes.join(", ")}.` : "";
    return {
      ok: false,
      motivo: `Nenhum PERIODIDn desta área tem ${config.periodo.prefixo}n_TSTAMP e ${config.periodo.prefixo}n_END_TSTAMP no $metadata.${lista}`,
      sugestoes,
    };
  }
  const duracoes: Array<{ nivel: number; mediana: number | null; amostras: number; motivo?: string }> = [];
  for (const nivel of niveis) {
    const url = montarUrl(base, config.area, {
      $select: camposDoNivel(config, nivel).join(","),
      $top: "40",
      $format: "json",
    });
    const resposta = await buscador(url);
    if (resposta.status !== 200) {
      const motivo = mensagemHttp(resposta, propriedades);
      if (resposta.status === 0 || resposta.status === 401 || resposta.status === 403) {
        return { ok: false, motivo };
      }
      duracoes.push({ nivel, mediana: null, amostras: 0, motivo });
      continue;
    }
    const dias = extrairRegistros(resposta.json)
      .map((registro) => duracaoDias(registro, config, nivel))
      .filter((dia): dia is number => dia !== null);
    const medianaNivel = dias.length > 0 ? mediana(dias) : null;
    if (
      medianaNivel !== null &&
      medianaNivel >= config.periodo.diasMin &&
      medianaNivel <= config.periodo.diasMax
    ) {
      if (kv) {
        await kv.put(CACHE_NIVEL, {
          area: config.area,
          prefixo: config.periodo.prefixo,
          nivel,
        });
      }
      return { ok: true, nivel };
    }
    duracoes.push({ nivel, mediana: medianaNivel, amostras: dias.length });
  }
  const resumo = duracoes
    .map((item) => {
      const medida = item.mediana === null ? "sem amostra" : `${item.mediana.toFixed(1)} dias`;
      return item.motivo
        ? `${config.periodo.prefixo}${item.nivel}: ${item.motivo}`
        : `${config.periodo.prefixo}${item.nivel}: ${medida}`;
    })
    .join("; ");
  return {
    ok: false,
    motivo: `Nenhum nível de ${config.periodo.prefixo} tem balde entre ${config.periodo.diasMin} e ${config.periodo.diasMax} dias. ${resumo}.`,
  };
}

export async function consultar(input: {
  buscador: Buscador;
  base: string;
  config: IbpConfig;
  propriedades: string[];
  keyFigure: string;
  nivel: number;
  versao: string | null;
  inicio: Date;
  fimExclusivo: Date;
  meses: string[];
  incluirTipoMaterial: boolean;
}): Promise<Consulta> {
  const campoPeriodo = campoTstamp(input.config, input.nivel);
  const obrigatorios = [input.keyFigure, campoPeriodo];
  if (input.incluirTipoMaterial) {
    obrigatorios.push(input.config.tipoMaterial.campo);
  }
  for (const campo of obrigatorios) {
    if (!input.propriedades.includes(campo)) {
      const sugestoes = sugerir(campo, input.propriedades);
      const lista = sugestoes.length > 0 ? ` Nomes parecidos: ${sugestoes.join(", ")}.` : " Nenhum nome parecido nesta área.";
      return consultaErro(`O campo ${campo} não está no $metadata da área ${input.config.area}.${lista}`, sugestoes);
    }
  }
  const tentativas = montarTentativas(input.config, input.propriedades, input.versao);
  let primeira: Consulta | null = null;
  for (const tentativa of tentativas) {
    const resultado = await executarTentativa(input, tentativa, campoPeriodo);
    if (primeira === null) {
      primeira = resultado;
    }
    if (resultado.estado === "linhas" && resultado.lidas > 0) {
      return resultado;
    }
    if (resultado.estado === "erro" && pararEscada(resultado)) {
      break;
    }
  }
  if (primeira && primeira.estado === "vazio") {
    return primeira;
  }
  return primeira ?? consultaErro("A consulta configurada não chegou a sair.");
}

export function parseIbpDate(valor: unknown): number | null {
  if (typeof valor === "number" && Number.isFinite(valor)) {
    return valor;
  }
  if (typeof valor !== "string" || valor.trim() === "") {
    return null;
  }
  const ticks = /\/Date\((-?\d+)(?:[+-]\d+)?\)\//.exec(valor);
  if (ticks) {
    return Number(ticks[1]);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2}))?/.exec(valor.trim());
  if (!iso) {
    return null;
  }
  return Date.UTC(
    Number(iso[1]),
    Number(iso[2]) - 1,
    Number(iso[3]),
    Number(iso[4] ?? "0"),
    Number(iso[5] ?? "0"),
    Number(iso[6] ?? "0"),
  );
}

export function chaveMesUtc(epochMs: number): string {
  const data = new Date(epochMs);
  return `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function sugerir(alvo: string, nomes: string[]): string[] {
  const base = alvo.toLowerCase();
  return nomes
    .filter((nome) => nome !== alvo)
    .map((nome) => ({ nome, distancia: levenshtein(base, nome.toLowerCase()), comum: prefixoComum(base, nome.toLowerCase()) }))
    .filter((item) => item.distancia <= 3 || item.comum >= 6 || item.nome.toLowerCase().includes(base) || base.includes(item.nome.toLowerCase()))
    .sort((a, b) => a.distancia - b.distancia || a.nome.localeCompare(b.nome))
    .filter((item, index, lista) => lista.findIndex((outro) => outro.nome === item.nome) === index)
    .slice(0, 8)
    .map((item) => item.nome);
}

function montarTentativas(config: IbpConfig, propriedades: string[], versaoPedida: string | null): Tentativa[] {
  const versoes: Array<string | null> = versaoPedida ? [versaoPedida, null] : [null];
  const quebras: Array<string | null> = [null];
  if (propriedades.includes(config.atributoQuebra)) {
    quebras.push(config.atributoQuebra);
  }
  const unidades: Array<string | null> = [config.unidade.alvo];
  for (const grafia of config.unidade.grafias) {
    if (!unidades.includes(grafia)) {
      unidades.push(grafia);
    }
  }
  unidades.push(null);
  const tentativas: Tentativa[] = [];
  for (const versao of versoes) {
    for (const quebra of quebras) {
      for (const unidade of unidades) {
        tentativas.push({ versao, quebra, unidade });
      }
    }
  }
  return tentativas;
}

async function executarTentativa(
  input: {
    buscador: Buscador;
    base: string;
    config: IbpConfig;
    propriedades: string[];
    keyFigure: string;
    nivel: number;
    inicio: Date;
    fimExclusivo: Date;
    meses: string[];
    incluirTipoMaterial: boolean;
  },
  tentativa: Tentativa,
  campoPeriodo: string,
): Promise<Consulta> {
  if (tentativa.unidade !== null && !input.propriedades.includes(input.config.unidade.campo)) {
    const sugestoes = sugerir(input.config.unidade.campo, input.propriedades);
    const lista = sugestoes.length > 0 ? ` Nomes parecidos: ${sugestoes.join(", ")}.` : "";
    return consultaErro(`O campo ${input.config.unidade.campo} não está no $metadata da área ${input.config.area}.${lista}`, sugestoes);
  }
  if (tentativa.versao !== null && !input.propriedades.includes(input.config.versao.campo)) {
    const sugestoes = sugerir(input.config.versao.campo, input.propriedades);
    const lista = sugestoes.length > 0 ? ` Nomes parecidos: ${sugestoes.join(", ")}.` : "";
    return consultaErro(`O campo ${input.config.versao.campo} não está no $metadata da área ${input.config.area}.${lista}`, sugestoes);
  }
  const select = [campoPeriodo, input.keyFigure];
  if (input.incluirTipoMaterial) {
    select.push(input.config.tipoMaterial.campo);
  }
  if (tentativa.quebra) {
    select.push(tentativa.quebra);
  }
  const filtro = [
    tentativa.unidade ? `${input.config.unidade.campo} eq '${escapar(tentativa.unidade)}'` : "",
    tentativa.versao ? `${input.config.versao.campo} eq '${escapar(tentativa.versao)}'` : "",
    `${campoPeriodo} ge datetime'${formatoOData(input.inicio)}'`,
    `${campoPeriodo} lt datetime'${formatoOData(input.fimExclusivo)}'`,
  ].filter(Boolean).join(" and ");
  const paginas = await lerPaginas(input.buscador, input.base, input.config, input.propriedades, select, filtro);
  if (paginas.estado === "erro") {
    return {
      ...consultaErro(paginas.motivo, paginas.sugestoes),
      semFiltroVersao: tentativa.versao === null,
      semFiltroUnidade: tentativa.unidade === null,
      usouQuebra: tentativa.quebra !== null,
    };
  }
  if (paginas.estado === "vazio") {
    return {
      ...consultaVazia("A consulta configurada respondeu sem linhas nesta janela."),
      semFiltroVersao: tentativa.versao === null,
      semFiltroUnidade: tentativa.unidade === null,
      usouQuebra: tentativa.quebra !== null,
    };
  }
  return classificarLinhas(paginas.registros, input, campoPeriodo, tentativa, paginas.truncado);
}

async function lerPaginas(
  buscador: Buscador,
  base: string,
  config: IbpConfig,
  propriedades: string[],
  select: string[],
  filtro: string,
): Promise<
  | { estado: "linhas"; registros: Record<string, unknown>[]; truncado: boolean }
  | { estado: "vazio" }
  | { estado: "erro"; motivo: string; sugestoes?: string[] }
> {
  const registros: Record<string, unknown>[] = [];
  let url: string | null = montarUrl(base, config.area, {
    $select: select.join(","),
    $filter: filtro,
    $top: String(config.top),
    $format: "json",
  });
  let paginas = 0;
  let assinatura = "";
  let truncado = false;
  while (url && paginas < config.maxPaginas) {
    const resposta = await buscador(url);
    paginas += 1;
    if (resposta.status !== 200) {
      if (registros.length > 0) {
        return { estado: "linhas", registros, truncado: true };
      }
      const motivo = mensagemHttp(resposta, propriedades);
      return { estado: "erro", motivo, sugestoes: sugestoesDoCorpo(motivo, propriedades) };
    }
    const lote = extrairRegistros(resposta.json);
    if (lote.length === 0) {
      break;
    }
    const novaAssinatura = `${JSON.stringify(lote[0])}:${lote.length}`;
    if (novaAssinatura === assinatura) {
      truncado = true;
      break;
    }
    assinatura = novaAssinatura;
    registros.push(...lote);
    const proxima = linkProxima(resposta.json);
    if (proxima && mesmoHost(base, proxima)) {
      url = proxima;
      continue;
    }
    if (lote.length < config.top) {
      break;
    }
    if (paginas >= config.maxPaginas) {
      truncado = true;
      break;
    }
    const skip = paginas * config.top;
    url = montarUrl(base, config.area, {
      $select: select.join(","),
      $filter: filtro,
      $top: String(config.top),
      $skip: String(skip),
      $format: "json",
    });
  }
  if (registros.length === 0) {
    return { estado: "vazio" };
  }
  return { estado: "linhas", registros, truncado };
}

function classificarLinhas(
  registros: Record<string, unknown>[],
  input: { config: IbpConfig; keyFigure: string; meses: string[]; incluirTipoMaterial: boolean },
  campoPeriodo: string,
  tentativa: Tentativa,
  truncado: boolean,
): Consulta {
  const linhas: Linha[] = [];
  let foraDaJanela = 0;
  let semData = 0;
  for (const registro of registros) {
    const epochMs = parseIbpDate(registro[campoPeriodo]);
    if (epochMs === null) {
      semData += 1;
      continue;
    }
    if (!input.meses.includes(chaveMesUtc(epochMs))) {
      foraDaJanela += 1;
      continue;
    }
    const brutoTipo = input.incluirTipoMaterial ? registro[input.config.tipoMaterial.campo] : null;
    linhas.push({
      epochMs,
      valor: parseNumero(registro[input.keyFigure]),
      tipoMaterial: typeof brutoTipo === "string" && brutoTipo.trim() !== "" ? brutoTipo : null,
    });
  }
  return {
    estado: "linhas",
    linhas,
    semFiltroVersao: tentativa.versao === null,
    semFiltroUnidade: tentativa.unidade === null,
    usouQuebra: tentativa.quebra !== null,
    truncado,
    foraDaJanela,
    semData,
    lidas: registros.length,
  };
}

function pararEscada(resultado: Consulta): boolean {
  const motivo = resultado.motivo ?? "";
  return motivo.startsWith("Não foi possível falar com o IBP")
    || motivo.startsWith("O IBP redirecionou")
    || motivo.includes("HTTP 401")
    || motivo.includes("HTTP 403");
}

function consultaErro(motivo: string, sugestoes?: string[]): Consulta {
  return {
    estado: "erro",
    linhas: [],
    motivo,
    sugestoes,
    semFiltroVersao: false,
    semFiltroUnidade: false,
    usouQuebra: false,
    truncado: false,
    foraDaJanela: 0,
    semData: 0,
    lidas: 0,
  };
}

function consultaVazia(motivo: string): Consulta {
  return {
    estado: "vazio",
    linhas: [],
    motivo,
    semFiltroVersao: false,
    semFiltroUnidade: false,
    usouQuebra: false,
    truncado: false,
    foraDaJanela: 0,
    semData: 0,
    lidas: 0,
  };
}

function camposDoNivel(config: IbpConfig, nivel: number): string[] {
  return [campoTstamp(config, nivel), `${config.periodo.prefixo}${nivel}_END_TSTAMP`];
}

function campoTstamp(config: IbpConfig, nivel: number): string {
  return `${config.periodo.prefixo}${nivel}_TSTAMP`;
}

function duracaoDias(registro: Record<string, unknown>, config: IbpConfig, nivel: number): number | null {
  const inicio = parseIbpDate(registro[campoTstamp(config, nivel)]);
  const fim = parseIbpDate(registro[`${config.periodo.prefixo}${nivel}_END_TSTAMP`]);
  if (inicio === null || fim === null || fim <= inicio) {
    return null;
  }
  return (fim - inicio) / MS_DIA;
}

function mediana(valores: number[]): number {
  const ordenados = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(ordenados.length / 2);
  if (ordenados.length % 2 === 0) {
    return (ordenados[meio - 1] + ordenados[meio]) / 2;
  }
  return ordenados[meio];
}

async function lerCache(kv: Kv, config: IbpConfig): Promise<number | null> {
  const valor = await kv.get(CACHE_NIVEL);
  if (!valor || typeof valor !== "object") {
    return null;
  }
  const cache = valor as { area?: unknown; prefixo?: unknown; nivel?: unknown };
  if (cache.area !== config.area || cache.prefixo !== config.periodo.prefixo || typeof cache.nivel !== "number") {
    return null;
  }
  return cache.nivel;
}

export function mensagemHttp(resposta: RespostaHttp, propriedades: string[] = []): string {
  if (resposta.status === 0) {
    return `Não foi possível falar com o IBP: ${resposta.body || "falha de rede"}.`;
  }
  if (resposta.status >= 300 && resposta.status < 400) {
    return "O IBP redirecionou a consulta. A chamada não seguiu o redirecionamento.";
  }
  const texto = mensagemCorpo(resposta.body, resposta.json);
  const sugestoes = sugestoesDoCorpo(texto, propriedades);
  const extra = sugestoes.length > 0 ? ` Nomes parecidos: ${sugestoes.join(", ")}.` : "";
  return `O IBP respondeu (HTTP ${resposta.status}): ${texto}${extra}`;
}

function mensagemCorpo(body: string, json: unknown): string {
  if (json && typeof json === "object") {
    const erro = (json as { error?: { message?: unknown } }).error;
    const message = erro?.message;
    if (typeof message === "string" && message.trim()) {
      return message.trim();
    }
    if (message && typeof message === "object" && "value" in message && typeof message.value === "string" && message.value.trim()) {
      return message.value.trim();
    }
  }
  const xml = /<message[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/message>/i.exec(body);
  if (xml?.[1]?.trim()) {
    return decodificarXml(xml[1].trim());
  }
  const plano = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (plano) {
    return plano.slice(0, 500);
  }
  return "o corpo da resposta veio vazio";
}

function sugestoesDoCorpo(texto: string, propriedades: string[]): string[] {
  const segmento = /Resource not found for the segment '([^']+)'/i.exec(texto);
  if (!segmento || propriedades.length === 0) {
    return [];
  }
  return sugerir(segmento[1], propriedades);
}

function extrairRegistros(json: unknown): Record<string, unknown>[] {
  if (!json || typeof json !== "object") {
    return [];
  }
  const corpo = json as { value?: unknown; d?: { results?: unknown } | unknown };
  if (Array.isArray(corpo.value)) {
    return corpo.value.filter(registroObjeto);
  }
  if (corpo.d && typeof corpo.d === "object" && "results" in corpo.d && Array.isArray(corpo.d.results)) {
    return corpo.d.results.filter(registroObjeto);
  }
  if (Array.isArray(corpo.d)) {
    return corpo.d.filter(registroObjeto);
  }
  return [];
}

function registroObjeto(valor: unknown): valor is Record<string, unknown> {
  return !!valor && typeof valor === "object" && !Array.isArray(valor);
}

function linkProxima(json: unknown): string | null {
  if (!json || typeof json !== "object") {
    return null;
  }
  const corpo = json as { "@odata.nextLink"?: unknown; d?: { __next?: unknown } };
  if (typeof corpo["@odata.nextLink"] === "string") {
    return corpo["@odata.nextLink"];
  }
  if (corpo.d && typeof corpo.d === "object" && typeof corpo.d.__next === "string") {
    return corpo.d.__next;
  }
  return null;
}

function mesmoHost(base: string, url: string): boolean {
  try {
    return new URL(url).host === new URL(base).host;
  } catch {
    return false;
  }
}

function parseNumero(valor: unknown): number | null {
  if (typeof valor === "number" && Number.isFinite(valor)) {
    return valor;
  }
  if (typeof valor === "string" && valor.trim() !== "") {
    const numero = Number(valor.trim().replace(",", "."));
    return Number.isFinite(numero) ? numero : null;
  }
  return null;
}

function montarUrl(base: string, area: string, params: Record<string, string>): string {
  const query = Object.entries(params)
    .map(([chave, valor]) => `${chave}=${encodeURIComponent(valor)}`)
    .join("&");
  return `${base}/${encodeURIComponent(area)}?${query}`;
}

function formatoOData(data: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${data.getUTCFullYear()}-${p(data.getUTCMonth() + 1)}-${p(data.getUTCDate())}T${p(data.getUTCHours())}:${p(data.getUTCMinutes())}:${p(data.getUTCSeconds())}`;
}

function escapar(valor: string): string {
  return valor.replace(/'/g, "''");
}

function nomesDeTag(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[\\w.]+:)?${tag}\\b[^>]*\\bName=["']([^"']+)["']`, "gi");
  return [...xml.matchAll(re)].map((match) => match[1]);
}

function tipoDaArea(xml: string, area: string): string | null {
  const re = new RegExp(`<(?:[\\w.]+:)?EntitySet\\b[^>]*\\bName=["']${escaparReg(area)}["'][^>]*>`, "i");
  const tag = re.exec(xml)?.[0];
  const tipo = tag ? /\bEntityType=["']([^"']+)["']/i.exec(tag)?.[1] : null;
  return tipo ? tipo.split(".").pop() ?? null : null;
}

function blocoEntityType(xml: string, tipo: string): string | null {
  const re = new RegExp(`<(?:[\\w.]+:)?EntityType\\b[^>]*\\bName=["']${escaparReg(tipo)}["'][^>]*>`, "i");
  const abertura = re.exec(xml);
  if (!abertura) {
    return null;
  }
  const inicio = abertura.index + abertura[0].length;
  const fim = xml.indexOf("EntityType>", inicio);
  if (fim < 0) {
    return null;
  }
  return xml.slice(inicio, fim);
}

function nomesDePropriedade(bloco: string): string[] {
  return [...bloco.matchAll(/<(?:[\w.]+:)?Property\b[^>]*\bName=["']([^"']+)["']/gi)].map((match) => match[1]);
}

function decodificarXml(texto: string): string {
  return texto
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function escaparReg(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function prefixoComum(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) {
    i += 1;
  }
  return i;
}

function levenshtein(a: string, b: string): number {
  const linha = Array.from({ length: b.length + 1 }, (_, indice) => indice);
  for (let i = 1; i <= a.length; i += 1) {
    let anterior = linha[0];
    linha[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const atual = linha[j];
      const custo = a[i - 1] === b[j - 1] ? 0 : 1;
      linha[j] = Math.min(linha[j] + 1, linha[j - 1] + 1, anterior + custo);
      anterior = atual;
    }
  }
  return linha[b.length];
}
