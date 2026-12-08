/**
 * Prospecção Outbound (v22): regras puras da tela /painel/prospeccao/outbound (testáveis no Node, sem
 * imports com "@/"). Os contratos espelham a API do Motor Outbound (`api-crm-bridge`):
 *   GET  /resumo         → { organizacao, metricas, campanhas }
 *   POST /campanhas      → 201 { campanha }
 *   PATCH /campanhas     → { campanha }            (acao: iniciar | pausar | concluir)
 *   POST /importar-lote  → { recebidos, importados, ignorados, detalhes_ignorados, invalidos }
 * Erros do Motor e das rotas /api/outbound: { erro: { codigo, mensagem, detalhes? } }.
 */

// ------------------------------------------------------------------ contratos
export type StatusCampanha = "rascunho" | "ativa" | "pausada" | "concluida";

export interface CampanhaOutbound {
  id: string;
  nome: string;
  template_nome: string;
  template_idioma: string;
  variaveis_mapeamento: unknown[];
  status: StatusCampanha;
  pausa_motivo: string | null;
  limite_diario: number;
  lote_por_minuto: number;
  horario_inicio: string;
  horario_fim: string;
  dias_semana: number[];
  handoff_automatico: boolean;
  total_leads: number;
  enviados: number;
  entregues: number;
  lidos: number;
  respondidos: number;
  falhas: number;
  created_at: string;
}

export interface MetricasOutbound {
  campanhas_total: number;
  campanhas_ativas: number;
  total_leads: number;
  enviados: number;
  entregues: number;
  lidos: number;
  respondidos: number;
  falhas: number;
  optouts: number;
  mensagens_nao_lidas: number;
  taxa_resposta: number;
}

export interface ResumoOutbound {
  organizacao: { id: string; nome: string; slug: string; whatsapp_configurado: boolean; crm_configurado: boolean };
  metricas: MetricasOutbound;
  campanhas: CampanhaOutbound[];
}

export interface LeadImportacao {
  nome: string;
  telefone: string;
  empresa?: string;
  segmento?: string;
  dados_extras?: Record<string, string>;
}

export interface ResultadoImportacao {
  recebidos: number;
  importados: number;
  ignorados: number;
  detalhes_ignorados: { duplicados: number; optout: number; invalidos: number };
  invalidos: { indice: number; motivo: string }[];
}

export type AcaoCampanha = "iniciar" | "pausar" | "concluir";

// ------------------------------------------------------------------ acesso e rótulos
/** Disparo em massa com dado real: só sócios e advogados titulares (a rota /api/outbound confere de novo). */
export const CARGOS_OUTBOUND = ["socio", "advogado"] as const;
export function podeUsarOutbound(cargo: string | null | undefined): boolean {
  return !!cargo && (CARGOS_OUTBOUND as readonly string[]).includes(cargo);
}

export const STATUS_CAMPANHA_INFO: Record<StatusCampanha, { label: string; classe: string }> = {
  rascunho: { label: "Rascunho", classe: "bg-slate-100 text-slate-700 ring-slate-300" },
  ativa: { label: "Disparando", classe: "bg-emerald-50 text-emerald-800 ring-emerald-600/25" },
  pausada: { label: "Pausada", classe: "bg-amber-50 text-amber-800 ring-amber-600/25" },
  concluida: { label: "Concluída", classe: "bg-navy-50 text-navy-800 ring-navy-600/20" },
};

/** Ações possíveis por status (espelha atualizarCampanha do Motor: concluída não muda de status). */
export function acoesPermitidas(status: StatusCampanha): AcaoCampanha[] {
  if (status === "concluida") return [];
  if (status === "ativa") return ["pausar", "concluir"];
  return ["iniciar", "concluir"];
}

export const ACAO_LABEL: Record<AcaoCampanha, string> = { iniciar: "Iniciar disparo", pausar: "Pausar", concluir: "Concluir" };

const fmtPct = new Intl.NumberFormat("pt-BR", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const fmtNum = new Intl.NumberFormat("pt-BR");
/** Taxa de 0 a 1 (como o Motor devolve) → "12,3%". */
export function formatarTaxa(taxa: number | null | undefined): string {
  return fmtPct.format(Number.isFinite(taxa) ? Number(taxa) : 0);
}
export function taxaResposta(respondidos: number, enviados: number): number {
  return enviados > 0 ? respondidos / enviados : 0;
}

// ------------------------------------------------------------------ erros
const MENSAGENS_ERRO: Record<string, string> = {
  nao_autenticado: "Sua sessão expirou. Entre novamente.",
  sem_permissao: "A prospecção outbound está disponível apenas para sócios e advogados titulares.",
  motor_nao_configurado: "A integração com o Motor Outbound ainda não foi configurada no servidor do CRM. Avise o administrador.",
  motor_chave_invalida: "O Motor Outbound recusou a chave de API do escritório. Gere uma nova no painel do Motor e atualize o servidor do CRM.",
  motor_indisponivel: "O Motor Outbound não respondeu. Tente de novo em instantes.",
  whatsapp_nao_configurado: "O número de WhatsApp do escritório ainda não está configurado no Motor Outbound (Phone Number ID/token da Meta).",
  campanha_concluida: "Esta campanha já foi concluída e não aceita novos leads nem mudança de status.",
  campanha_nao_encontrada: "Campanha não encontrada. Atualize a página.",
  corpo_muito_grande: "Lote grande demais. Envie no máximo 1.000 leads por vez.",
};

export interface CorpoErro {
  erro?: { codigo?: string; mensagem?: string; detalhes?: { caminho?: string; mensagem?: string }[] };
}

export function mensagemErro(status: number, corpo: CorpoErro | null | undefined): string {
  const e = corpo?.erro;
  if (e?.codigo && MENSAGENS_ERRO[e.codigo]) return MENSAGENS_ERRO[e.codigo];
  if (e?.codigo === "validacao" && Array.isArray(e.detalhes) && e.detalhes.length) {
    return "Dados inválidos: " + e.detalhes.slice(0, 5).map((d) => (d.caminho ? `${d.caminho}: ${d.mensagem}` : d.mensagem)).join("; ");
  }
  return e?.mensagem || `Falha na comunicação com o Motor Outbound (HTTP ${status}).`;
}

// ------------------------------------------------------------------ telefone (espelho do Motor)
// Mesma regra de `higienizarTelefoneBR` (Motor, _shared/telefone.ts): celular brasileiro no formato da
// WhatsApp Cloud API, 55 + DDD + 9 dígitos. O Motor higieniza de novo ao importar.
const DDDS_VALIDOS = new Set([
  "11", "12", "13", "14", "15", "16", "17", "18", "19", "21", "22", "24", "27", "28",
  "31", "32", "33", "34", "35", "37", "38", "41", "42", "43", "44", "45", "46", "47", "48", "49",
  "51", "53", "54", "55", "61", "62", "63", "64", "65", "66", "67", "68", "69",
  "71", "73", "74", "75", "77", "79", "81", "82", "83", "84", "85", "86", "87", "88", "89",
  "91", "92", "93", "94", "95", "96", "97", "98", "99",
]);

export type MotivoTelefone = "vazio" | "tamanho_invalido" | "ddd_invalido" | "telefone_fixo" | "formato_invalido" | "pais_nao_suportado";
export const MOTIVO_TELEFONE_LABEL: Record<MotivoTelefone, string> = {
  vazio: "sem telefone",
  tamanho_invalido: "quantidade de dígitos inválida",
  ddd_invalido: "DDD inválido",
  telefone_fixo: "telefone fixo (sem WhatsApp)",
  formato_invalido: "não é celular",
  pais_nao_suportado: "número de fora do Brasil",
};

export type ResultadoTelefone = { ok: true; telefone: string } | { ok: false; motivo: MotivoTelefone };

export function normalizarTelefoneE164(entrada: string | number | null | undefined): ResultadoTelefone {
  if (entrada === null || entrada === undefined) return { ok: false, motivo: "vazio" };
  const bruto = String(entrada).trim();
  const internacional = bruto.startsWith("+");
  let d = bruto.replace(/\D/g, "");
  if (!d) return { ok: false, motivo: "vazio" };
  if (d.startsWith("00")) d = d.slice(2);
  else if (!internacional && d.startsWith("0")) {
    // 0 + DDD (11/12 dígitos) ou 0 + operadora (2) + DDD (13/14 dígitos)
    d = d.length === 13 || d.length === 14 ? d.slice(3) : d.slice(1);
  }
  let nacional: string;
  if (d.length === 12 || d.length === 13) {
    if (!d.startsWith("55")) return { ok: false, motivo: "pais_nao_suportado" };
    nacional = d.slice(2);
  } else if (d.length === 10 || d.length === 11) {
    if (internacional) return { ok: false, motivo: "pais_nao_suportado" };
    nacional = d;
  } else {
    return { ok: false, motivo: "tamanho_invalido" };
  }
  const ddd = nacional.slice(0, 2);
  let numero = nacional.slice(2);
  if (!DDDS_VALIDOS.has(ddd)) return { ok: false, motivo: "ddd_invalido" };
  if (numero.length === 8) {
    if (/^[2-5]/.test(numero)) return { ok: false, motivo: "telefone_fixo" };
    if (!/^[6-9]/.test(numero)) return { ok: false, motivo: "formato_invalido" };
    numero = `9${numero}`; // celular antigo, sem o nono dígito
  }
  if (!/^9\d{8}$/.test(numero)) return { ok: false, motivo: "formato_invalido" };
  return { ok: true, telefone: `55${ddd}${numero}` };
}

/** "5565999991234" → "+55 (65) 99999-1234" (só para exibir). */
export function formatarTelefone(e164: string): string {
  const m = /^55(\d{2})(\d{5})(\d{4})$/.exec(e164);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : e164;
}

// ------------------------------------------------------------------ planilha
export const MAX_BYTES_PLANILHA = 10 * 1024 * 1024;
export const MAX_LINHAS_PLANILHA = 20_000;
export const MAX_LEADS_POR_LOTE = 1000; // limite do POST /importar-lote do Motor
const MAX_COLUNAS_EXTRAS = 30;
const MAX_VALOR_EXTRA = 500;

/** Bytes → texto: UTF-8 (com ou sem BOM) e, se não for UTF-8 válido, Windows-1252 (CSV salvo pelo Excel). */
export function decodificarTexto(bytes: Uint8Array): string {
  let t: string;
  try {
    t = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    t = new TextDecoder("windows-1252").decode(bytes);
  }
  return t.replace(/^﻿/, "");
}

function detectarSeparador(texto: string): string {
  const primeira = texto.slice(0, Math.max(texto.indexOf("\n"), 0) || texto.length);
  let melhor = ",";
  let maior = -1;
  for (const s of [";", ",", "\t"]) {
    let n = 0;
    let aspas = false;
    for (const c of primeira) {
      if (c === '"') aspas = !aspas;
      else if (c === s && !aspas) n++;
    }
    if (n > maior) {
      maior = n;
      melhor = s;
    }
  }
  return melhor;
}

/** CSV (RFC 4180): aspas, aspas duplicadas, quebra de linha dentro de aspas, separador ; , ou tab. */
export function lerCsv(texto: string, maxLinhas = MAX_LINHAS_PLANILHA + 1): string[][] {
  const s = texto.replace(/^﻿/, "");
  const sep = detectarSeparador(s);
  const linhas: string[][] = [];
  let linha: string[] = [];
  let celula = "";
  let aspas = false;
  const fecharLinha = () => {
    linha.push(celula);
    celula = "";
    if (linha.some((c) => c.trim() !== "")) linhas.push(linha);
    linha = [];
    if (linhas.length > maxLinhas) throw new Error(`A planilha passa de ${maxLinhas - 1} linhas. Divida o arquivo.`);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (aspas) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          celula += '"';
          i++;
        } else aspas = false;
      } else celula += c;
    } else if (c === '"' && celula === "") aspas = true;
    else if (c === sep) {
      linha.push(celula);
      celula = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      fecharLinha();
    } else celula += c;
  }
  if (celula !== "" || linha.length) fecharLinha();
  return linhas;
}

export type CampoLead = "nome" | "telefone" | "empresa" | "segmento";
export type MapeamentoColunas = Record<CampoLead, number | null>;
export const CAMPO_LEAD_LABEL: Record<CampoLead, string> = { nome: "Nome", telefone: "Telefone (WhatsApp)", empresa: "Empresa", segmento: "Segmento" };

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

const PADROES_COLUNA: Record<CampoLead, RegExp[]> = {
  telefone: [/^(telefone|celular|whats ?app|whats|wpp|fone|tel|phone|mobile|contato)\b/, /(celular|whats|telefone|fone)/],
  nome: [/^(nome|name|cliente|lead|responsavel|contato nome)\b/, /\bnome\b/],
  empresa: [/^(empresa|razao social|company|companhia|nome fantasia|fantasia)\b/, /(empresa|razao social|fantasia)/],
  segmento: [/^(segmento|setor|ramo|atividade|cnae|nicho)\b/, /(segmento|setor|ramo)/],
};

/** Adivinha as colunas pelo cabeçalho (o usuário pode trocar na tela). */
export function detectarColunas(cabecalho: string[]): MapeamentoColunas {
  const h = cabecalho.map(semAcento);
  const usado = new Set<number>();
  const mapa: MapeamentoColunas = { telefone: null, nome: null, empresa: null, segmento: null };
  for (const campo of ["telefone", "empresa", "segmento", "nome"] as CampoLead[]) {
    for (const re of PADROES_COLUNA[campo]) {
      const i = h.findIndex((x, idx) => !usado.has(idx) && re.test(x));
      if (i >= 0) {
        mapa[campo] = i;
        usado.add(i);
        break;
      }
    }
  }
  return mapa;
}

/** Cabeçalho → chave de dados_extras ([A-Za-z0-9_], até 64), a mesma usada em "extras.<chave>" no template. */
export function chaveExtra(cabecalho: string): string {
  const k = semAcento(cabecalho).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  return k || "coluna";
}

/** LGPD: colunas de documento pessoal nunca viram dados_extras (não saem do navegador). */
export function colunaSensivel(chave: string): boolean {
  return /^(cpf|cnpj|cpf_cnpj|cnpj_cpf|rg|documento|doc|n_documento|numero_documento)$/.test(chave);
}

export interface LinhaPrevia {
  linha: number; // número da linha na planilha (1 = cabeçalho)
  nome: string;
  telefoneOriginal: string;
  telefone: string | null;
  empresa: string;
  problema: string | null;
}

export interface PreparoLeads {
  linhas: LinhaPrevia[];
  leads: LeadImportacao[];
  invalidos: number;
  duplicados: number;
  colunasExtras: { indice: number; chave: string }[];
  colunasSensiveis: string[];
}

function limpar(v: string | undefined, max: number): string {
  return (v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Tabela (1ª linha = cabeçalho) → leads prontos para o Motor: telefone em E.164, nome obrigatório (ou a
 * empresa), duplicados da própria planilha descartados e, se pedido, as demais colunas em dados_extras.
 */
export function prepararLeads(tabela: string[][], mapa: MapeamentoColunas, incluirExtras: boolean): PreparoLeads {
  const [cabecalho = [], ...corpo] = tabela;
  const mapeadas = new Set(Object.values(mapa).filter((i): i is number => i !== null));
  const colunasExtras: { indice: number; chave: string }[] = [];
  const colunasSensiveis: string[] = [];
  const chaves = new Set<string>();
  if (incluirExtras) {
    cabecalho.forEach((titulo, indice) => {
      if (mapeadas.has(indice) || colunasExtras.length >= MAX_COLUNAS_EXTRAS) return;
      let chave = chaveExtra(titulo);
      if (colunaSensivel(chave)) {
        colunasSensiveis.push(titulo);
        return;
      }
      for (let n = 2; chaves.has(chave); n++) chave = `${chaveExtra(titulo).slice(0, 60)}_${n}`;
      chaves.add(chave);
      colunasExtras.push({ indice, chave });
    });
  }

  const vistos = new Set<string>();
  const linhas: LinhaPrevia[] = [];
  const leads: LeadImportacao[] = [];
  let invalidos = 0;
  let duplicados = 0;
  corpo.forEach((cel, i) => {
    const pegar = (c: CampoLead, max: number) => (mapa[c] === null ? "" : limpar(cel[mapa[c]!], max));
    const empresa = pegar("empresa", 200);
    const nome = pegar("nome", 200) || empresa;
    const segmento = pegar("segmento", 120);
    const telefoneOriginal = mapa.telefone === null ? "" : (cel[mapa.telefone] ?? "").trim();
    const tel = normalizarTelefoneE164(telefoneOriginal);
    let problema: string | null = null;
    if (!tel.ok) problema = MOTIVO_TELEFONE_LABEL[tel.motivo];
    else if (!nome) problema = "sem nome";
    else if (vistos.has(tel.telefone)) problema = "duplicado na planilha";
    const previa: LinhaPrevia = { linha: i + 2, nome, telefoneOriginal, telefone: tel.ok ? tel.telefone : null, empresa, problema };
    linhas.push(previa);
    if (problema) {
      if (problema === "duplicado na planilha") duplicados++;
      else invalidos++;
      return;
    }
    vistos.add(previa.telefone!);
    const lead: LeadImportacao = { nome, telefone: previa.telefone! };
    if (empresa) lead.empresa = empresa;
    if (segmento) lead.segmento = segmento;
    const extras: Record<string, string> = {};
    for (const { indice, chave } of colunasExtras) {
      const v = limpar(cel[indice], MAX_VALOR_EXTRA);
      if (v) extras[chave] = v;
    }
    if (Object.keys(extras).length) lead.dados_extras = extras;
    leads.push(lead);
  });
  return { linhas, leads, invalidos, duplicados, colunasExtras, colunasSensiveis };
}

/** Bytes de JSON por lote (abaixo do limite de corpo das rotas /api/outbound e do host). */
export const MAX_BYTES_POR_LOTE = 3 * 1024 * 1024;

/** Lotes de até `tamanho` itens E até `maxBytes` de JSON (planilha com muitas colunas extras). */
export function dividirEmLotes<T>(itens: T[], tamanho = MAX_LEADS_POR_LOTE, maxBytes = MAX_BYTES_POR_LOTE): T[][] {
  const lotes: T[][] = [];
  let atual: T[] = [];
  let bytes = 0;
  for (const item of itens) {
    const b = new TextEncoder().encode(JSON.stringify(item)).length + 1;
    if (atual.length && (atual.length >= tamanho || bytes + b > maxBytes)) {
      lotes.push(atual);
      atual = [];
      bytes = 0;
    }
    atual.push(item);
    bytes += b;
  }
  if (atual.length) lotes.push(atual);
  return lotes;
}

/** Soma os resultados dos lotes (o Motor devolve o índice relativo ao lote; aqui vira absoluto). */
export function somarResultados(resultados: { inicio: number; r: ResultadoImportacao }[]): ResultadoImportacao {
  const total: ResultadoImportacao = { recebidos: 0, importados: 0, ignorados: 0, detalhes_ignorados: { duplicados: 0, optout: 0, invalidos: 0 }, invalidos: [] };
  for (const { inicio, r } of resultados) {
    total.recebidos += r.recebidos;
    total.importados += r.importados;
    total.ignorados += r.ignorados;
    total.detalhes_ignorados.duplicados += r.detalhes_ignorados.duplicados;
    total.detalhes_ignorados.optout += r.detalhes_ignorados.optout;
    total.detalhes_ignorados.invalidos += r.detalhes_ignorados.invalidos;
    total.invalidos.push(...r.invalidos.map((x) => ({ indice: x.indice + inicio, motivo: x.motivo })));
  }
  return total;
}

// ------------------------------------------------------------------ campanha
export type TipoVariavel = "nome" | "primeiro_nome" | "empresa" | "segmento" | "telefone" | "extra" | "fixo";
export const TIPO_VARIAVEL_LABEL: Record<TipoVariavel, string> = {
  primeiro_nome: "Primeiro nome",
  nome: "Nome completo",
  empresa: "Empresa",
  segmento: "Segmento",
  telefone: "Telefone",
  extra: "Coluna extra da planilha",
  fixo: "Texto fixo",
};
export interface VariavelTemplate {
  tipo: TipoVariavel;
  valor: string; // chave da coluna extra ou texto fixo
}

/** {{1}}, {{2}}… → `variaveis_mapeamento` do Motor ("nome", "extras.cidade", "fixo:texto"). */
export function montarMapeamento(vars: VariavelTemplate[]): { ok: true; mapeamento: string[] } | { ok: false; erro: string } {
  const mapeamento: string[] = [];
  for (const [i, v] of vars.entries()) {
    const n = `{{${i + 1}}}`;
    if (v.tipo === "extra") {
      const chave = v.valor.trim();
      if (!/^[A-Za-z0-9_]{1,64}$/.test(chave)) return { ok: false, erro: `${n}: informe a chave da coluna (letras, números e _), como aparece na importação.` };
      mapeamento.push(`extras.${chave}`);
    } else if (v.tipo === "fixo") {
      const texto = v.valor.trim();
      if (!texto || texto.length > 200) return { ok: false, erro: `${n}: o texto fixo deve ter de 1 a 200 caracteres.` };
      mapeamento.push(`fixo:${texto}`);
    } else mapeamento.push(v.tipo);
  }
  if (mapeamento.length > 20) return { ok: false, erro: "No máximo 20 variáveis." };
  return { ok: true, mapeamento };
}

export const IDIOMAS_TEMPLATE = ["pt_BR", "en_US", "es_ES"] as const;

export interface NovaCampanha {
  nome: string;
  template_nome: string;
  template_idioma: string;
  variaveis_mapeamento: string[];
  limite_diario: number;
  lote_por_minuto: number;
}

/** Mesmas regras de `novaCampanhaSchema` do Motor (o Motor valida de novo). */
export function validarNovaCampanha(c: NovaCampanha): Partial<Record<keyof NovaCampanha, string>> {
  const e: Partial<Record<keyof NovaCampanha, string>> = {};
  if (!c.nome.trim() || c.nome.trim().length > 120) e.nome = "Informe o nome da campanha (até 120 caracteres).";
  if (!/^[a-z0-9_]{1,512}$/.test(c.template_nome.trim())) e.template_nome = "Use o nome exato do template aprovado na Meta (minúsculas, números e _).";
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(c.template_idioma.trim())) e.template_idioma = "Idioma inválido (ex.: pt_BR).";
  if (!Number.isInteger(c.limite_diario) || c.limite_diario < 1 || c.limite_diario > 100_000) e.limite_diario = "De 1 a 100.000 por dia.";
  if (!Number.isInteger(c.lote_por_minuto) || c.lote_por_minuto < 1 || c.lote_por_minuto > 120) e.lote_por_minuto = "De 1 a 120 por minuto.";
  return e;
}
