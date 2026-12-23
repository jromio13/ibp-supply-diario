import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Combinacao = "media" | "soma";

export type CardJanela = {
  titulo: string;
  inicio: number;
  fim: number;
};

export type CardGrupo = {
  titulo: string;
  grupo: "acabado" | "insumos";
};

export type BlocoConfig = {
  titulo: string;
  keyFigure: string;
  janela?: { inicio: number; fim: number };
  separarPorTipoMaterial?: boolean;
  cards: Array<CardJanela | CardGrupo>;
};

export type IbpConfig = {
  servico: string;
  area: string;
  caminho: string;
  fuso: string;
  periodo: {
    prefixo: string;
    niveis: number[];
    diasMin: number;
    diasMax: number;
  };
  unidade: { campo: string; alvo: string; grafias: string[] };
  versao: { campo: string; oficial: string; comparacao: string };
  tipoMaterial: { campo: string; acabado: string[]; insumos: string[] };
  atributoQuebra: string;
  combinacao: Combinacao;
  sufixo: string;
  top: number;
  maxPaginas: number;
  blocos: BlocoConfig[];
};

export type Credenciais = {
  host: string;
  usuario: string;
  senha: string;
};

export type ConfigPronta = {
  config: IbpConfig;
  credenciais: Credenciais | null;
  slackChannel: string | null;
  faltando: string[];
};

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function caminhoConfig(): string {
  return process.env.IBP_CONFIG?.trim() || join(RAIZ, "ibp.config.json");
}

export function carregarConfig(): { config: IbpConfig } | { erro: string } {
  let bruto: string;
  try {
    bruto = readFileSync(caminhoConfig(), "utf8");
  } catch {
    return { erro: `Não encontrei o arquivo de parâmetros ${caminhoConfig()}.` };
  }
  let json: unknown;
  try {
    json = JSON.parse(bruto);
  } catch {
    return { erro: `O arquivo ${caminhoConfig()} não é um JSON válido.` };
  }
  const erro = validar(json);
  if (erro) {
    return { erro };
  }
  return { config: json as IbpConfig };
}

export function carregarAmbiente(config: IbpConfig): ConfigPronta {
  carregarArquivoEnv();
  const host = limpar(process.env.IBP_HOST);
  const usuario = limpar(process.env.IBP_USER);
  const senha = process.env.IBP_PASSWORD ?? "";
  const slackChannel = limpar(process.env.IBP_SLACK_CHANNEL);
  const faltando: string[] = [];
  if (!host) faltando.push("IBP_HOST");
  if (!usuario) faltando.push("IBP_USER");
  if (!senha) faltando.push("IBP_PASSWORD");
  const hostErro = host ? validarHost(host) : null;
  const credenciais =
    host && usuario && senha && !hostErro
      ? { host: normalizarHost(host), usuario, senha }
      : null;
  if (host && hostErro) {
    faltando.push(hostErro);
  }
  return {
    config,
    credenciais,
    slackChannel: slackChannel || null,
    faltando,
  };
}

export function redigir(texto: string, segredos: Array<string | undefined>): string {
  let saida = texto;
  for (const segredo of segredos) {
    if (segredo && segredo.length >= 3) {
      saida = saida.split(segredo).join("[redigido]");
    }
  }
  return saida.replace(/Basic\s+[A-Za-z0-9+/=]+/gi, "Basic [redigido]");
}

function limpar(valor: string | undefined): string {
  return valor?.trim() ?? "";
}

function carregarArquivoEnv(): void {
  for (const nome of [".env.local", ".env"]) {
    const caminho = join(RAIZ, nome);
    if (!existsSync(caminho)) continue;
    try {
      process.loadEnvFile(caminho);
    } catch {
      // Um arquivo ilegível não esconde a variável que já está no ambiente.
    }
  }
}

function normalizarHost(host: string): string {
  return host.trim().replace(/^https:\/\//i, "").replace(/\/+$/, "");
}

function validarHost(host: string): string | null {
  if (/^http:\/\//i.test(host)) {
    return "IBP_HOST precisa começar com https:// ou ser só o nome do host";
  }
  const semProtocolo = normalizarHost(host);
  if (semProtocolo.includes("@") || /\s/.test(semProtocolo) || semProtocolo.includes("/") || semProtocolo.includes("\\")) {
    return "IBP_HOST é só o nome do host, sem usuário, senha ou caminho";
  }
  return null;
}

function validar(json: unknown): string | null {
  if (!json || typeof json !== "object") {
    return "O config do IBP precisa ser um objeto.";
  }
  const o = json as Record<string, unknown>;
  const texto = (chave: string): string | null => {
    const valor = o[chave];
    if (typeof valor !== "string" || valor.trim() === "") {
      return `O config do IBP está sem ${chave}.`;
    }
    return null;
  };
  for (const chave of ["servico", "area", "caminho", "fuso", "atributoQuebra", "sufixo"]) {
    const erro = texto(chave);
    if (erro) return erro;
  }
  if (o.combinacao !== "media" && o.combinacao !== "soma") {
    return "O config do IBP precisa de combinacao media ou soma.";
  }
  if (!Number.isInteger(o.top) || (o.top as number) < 1) {
    return "O config do IBP precisa de top inteiro maior que zero.";
  }
  if (!Number.isInteger(o.maxPaginas) || (o.maxPaginas as number) < 1) {
    return "O config do IBP precisa de maxPaginas inteiro maior que zero.";
  }
  const periodo = objeto(o.periodo, "periodo");
  if (typeof periodo === "string") return periodo;
  if (typeof periodo.prefixo !== "string" || periodo.prefixo.trim() === "") {
    return "O config do IBP está sem periodo.prefixo.";
  }
  if (!Array.isArray(periodo.niveis) || periodo.niveis.length === 0 || periodo.niveis.some((n) => !Number.isInteger(n))) {
    return "O config do IBP precisa de periodo.niveis com inteiros.";
  }
  if (typeof periodo.diasMin !== "number" || typeof periodo.diasMax !== "number") {
    return "O config do IBP precisa de periodo.diasMin e periodo.diasMax.";
  }
  for (const [chave, campos] of [
    ["unidade", ["campo", "alvo"]],
    ["versao", ["campo", "oficial", "comparacao"]],
  ] as const) {
    const bloco = objeto(o[chave], chave);
    if (typeof bloco === "string") return bloco;
    for (const campo of campos) {
      if (typeof bloco[campo] !== "string" || (bloco[campo] as string).trim() === "") {
        return `O config do IBP está sem ${chave}.${campo}.`;
      }
    }
  }
  const unidade = o.unidade as { grafias?: unknown };
  if (!Array.isArray(unidade.grafias) || unidade.grafias.some((g) => typeof g !== "string" || g.trim() === "")) {
    return "O config do IBP precisa de unidade.grafias com textos.";
  }
  const tipo = objeto(o.tipoMaterial, "tipoMaterial");
  if (typeof tipo === "string") return tipo;
  if (typeof tipo.campo !== "string" || tipo.campo.trim() === "") {
    return "O config do IBP está sem tipoMaterial.campo.";
  }
  for (const lista of ["acabado", "insumos"] as const) {
    if (!Array.isArray(tipo[lista]) || (tipo[lista] as unknown[]).length === 0 || (tipo[lista] as unknown[]).some((c) => typeof c !== "string" || c.trim() === "")) {
      return `O config do IBP precisa de tipoMaterial.${lista} com códigos.`;
    }
  }
  if (!Array.isArray(o.blocos) || o.blocos.length === 0) {
    return "O config do IBP precisa de blocos.";
  }
  for (const bloco of o.blocos) {
    const b = objeto(bloco, "bloco");
    if (typeof b === "string") return b;
    if (typeof b.titulo !== "string" || typeof b.keyFigure !== "string" || b.keyFigure.trim() === "") {
      return "Cada bloco do config precisa de titulo e keyFigure.";
    }
    if (!Array.isArray(b.cards) || b.cards.length === 0) {
      return `O bloco ${String(b.titulo)} está sem cards.`;
    }
  }
  return null;
}

function objeto(valor: unknown, nome: string): Record<string, unknown> | string {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) {
    return `O config do IBP está sem ${nome}.`;
  }
  return valor as Record<string, unknown>;
}
