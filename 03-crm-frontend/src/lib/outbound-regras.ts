/**
 * Prospecção Outbound (v22): regras puras da tela /painel/prospeccao/outbound (testáveis no Node, sem
 * imports com "@/"). Os contratos espelham a API do Motor Outbound (`api-crm-bridge`):
 *   GET  /resumo         → { organizacao, metricas, campanhas }
 *   POST /campanhas      → 201 { campanha }
 *   PATCH /campanhas     → { campanha }            (acao: iniciar | pausar | concluir)
 *   POST /importar-lote  → { recebidos, importados, ignorados, detalhes_ignorados, invalidos }
 *   GET  /templates      → { templates }            (v23: catálogo dos 9 templates aprovados na Meta)
 *   POST /templates/enviar → { ok, wamid, telefone, lead_id, variaveis, historico_registrado }
 *   GET  /historico      → { lead, atendimento, cadencia, mensagens }   (?telefone= ou ?lead_id=)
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
  /** v24: guardado no CRM (crm_outbound_campanhas), não no Motor. NULL = campanha anterior à v24. */
  tipo_caso?: TipoCasoOutbound | null;
}

// ------------------------------------------------------------------ v24: área / tipo de caso
// Mesma lista do CHECK `fichas_tipo_caso_valido` / `crm_outbound_campanhas`, de `TIPOS_CASO` da Edge
// receber-lead-outbound (payload.ts) e dos rótulos do aviso de reunião (mensagem.ts).
export const TIPOS_CASO_OUTBOUND = [
  "tributario_execucao_fiscal", "trabalhista", "civel", "previdenciario", "empresarial", "cartorario_reurb", "outro",
] as const;
export type TipoCasoOutbound = (typeof TIPOS_CASO_OUTBOUND)[number];

/** Rótulo, área canônica do CRM (fila e rodízio; "outro" = área padrão do webhook) e cor do selo. */
export const TIPO_CASO_INFO: Record<TipoCasoOutbound, { label: string; area: string | null; classe: string }> = {
  tributario_execucao_fiscal: { label: "Tributário / Execução Fiscal", area: "tributario", classe: "bg-amber-50 text-amber-800 ring-amber-600/25" },
  trabalhista: { label: "Trabalhista", area: "trabalhista", classe: "bg-sky-50 text-sky-800 ring-sky-600/25" },
  civel: { label: "Cível", area: "civil", classe: "bg-indigo-50 text-indigo-800 ring-indigo-600/25" },
  previdenciario: { label: "Previdenciário", area: "previdenciario", classe: "bg-emerald-50 text-emerald-800 ring-emerald-600/25" },
  empresarial: { label: "Empresarial", area: "empresarial", classe: "bg-violet-50 text-violet-800 ring-violet-600/25" },
  cartorario_reurb: { label: "Cartorário / REURB", area: "cartorario_reurb", classe: "bg-teal-50 text-teal-800 ring-teal-600/25" },
  outro: { label: "Outro", area: null, classe: "bg-slate-100 text-slate-700 ring-slate-500/25" },
};

export function ehTipoCasoOutbound(v: unknown): v is TipoCasoOutbound {
  return typeof v === "string" && (TIPOS_CASO_OUTBOUND as readonly string[]).includes(v);
}

/**
 * Põe o tipo de caso (e a área, quando há) em `dados_extras` de cada lead do lote. O Motor devolve
 * dados_extras no aviso de resposta (receber-lead-outbound) e à IA: é assim que a ficha nasce na área certa
 * com o selo. Valor vindo da planilha com essas chaves é sobrescrito pelo da campanha.
 */
export function injetarTipoCaso<T>(leads: T[], tipo: TipoCasoOutbound | null): T[] {
  if (!tipo) return leads;
  const area = TIPO_CASO_INFO[tipo].area;
  return leads.map((l) => {
    if (!l || typeof l !== "object" || Array.isArray(l)) return l;
    const lead = l as Record<string, unknown>;
    const extras = lead.dados_extras && typeof lead.dados_extras === "object" && !Array.isArray(lead.dados_extras)
      ? { ...(lead.dados_extras as Record<string, unknown>) }
      : {};
    extras.tipo_caso = tipo;
    if (area) extras.area_juridica = area;
    else delete extras.area_juridica;
    return { ...lead, dados_extras: extras } as T;
  });
}

/** Junta o tipo de caso (do CRM) às campanhas que vêm do Motor. */
export function aplicarTiposCaso<C extends { id: string }>(campanhas: C[], mapa: Map<string, string>): (C & { tipo_caso: TipoCasoOutbound | null })[] {
  return campanhas.map((c) => {
    const t = mapa.get(c.id);
    return { ...c, tipo_caso: ehTipoCasoOutbound(t) ? t : null };
  });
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
  // v23
  rota_nao_encontrada: "O Motor Outbound ainda não tem este recurso. Atualize o Motor para a versão com catálogo de templates e histórico.",
  lead_optout: "Este contato pediu para não receber mensagens (opt-out). O envio foi bloqueado.",
  nao_contatar: "Este telefone está marcado como \"Não contatar\" no CRM. O envio foi bloqueado.",
  lead_nao_encontrado: "Este telefone não é lead de nenhuma campanha do Motor.",
  limite_envios: "Muitos envios individuais em pouco tempo. Aguarde alguns minutos.",
  crm_indisponivel: "Não foi possível conferir o \"Não contatar\" no CRM. Tente de novo.",
  // Suspensão da prospecção: aba no CRM (prospeccao-controle.ts) e trava do Motor (migração 005).
  prospeccao_suspensa: "Prospecção temporariamente suspensa.",
  prospeccao_somente_leitura: "Prospecção em modo somente leitura: cadastro, importação, alterações de campanha e envios estão bloqueados.",
  operacoes_suspensas: "Prospecção suspensa no Motor: campanhas e importação de leads estão bloqueadas.",
  envios_suspensos: "Prospecção suspensa no Motor: envios de template estão bloqueados.",
};

export interface CorpoErro {
  erro?: { codigo?: string; mensagem?: string; detalhes?: { caminho?: string; mensagem?: string }[]; faltando?: string[]; desconhecidas?: string[] };
}

export function mensagemErro(status: number, corpo: CorpoErro | null | undefined): string {
  const e = corpo?.erro;
  if (e?.codigo && MENSAGENS_ERRO[e.codigo]) return MENSAGENS_ERRO[e.codigo];
  if (e?.codigo === "variaveis_ausentes" && Array.isArray(e.faltando) && e.faltando.length) {
    return "Preencha: " + e.faltando.map((n) => NOME_VARIAVEL_LABEL[n] ?? n).join(", ") + ".";
  }
  if (e?.codigo === "falha_meta") return `A Meta recusou o envio: ${e.mensagem ?? "erro desconhecido"}.`;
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
export function prepararLeads(
  tabela: string[][],
  mapa: MapeamentoColunas,
  incluirExtras: boolean,
  opcoes: { exigencias?: ExigenciasImportacao; colunasVariaveis?: Record<string, number | null> } = {},
): PreparoLeads {
  const [cabecalho = [], ...corpo] = tabela;
  const exig = opcoes.exigencias ?? { campos: [], extras: [] };
  // v23: colunas escolhidas para as variáveis "extras.<chave>" do template vão com a chave exata.
  const colunasVariaveis: { indice: number; chave: string }[] = [];
  for (const x of exig.extras) {
    const i = opcoes.colunasVariaveis?.[x.chave];
    if (i === null || i === undefined || i < 0 || i >= cabecalho.length || colunaSensivel(chaveExtra(cabecalho[i] ?? ""))) continue;
    colunasVariaveis.push({ indice: i, chave: x.chave });
  }
  const mapeadas = new Set([...Object.values(mapa).filter((i): i is number => i !== null), ...colunasVariaveis.map((c) => c.indice)]);
  const colunasExtras: { indice: number; chave: string }[] = [];
  const colunasSensiveis: string[] = [];
  const chaves = new Set<string>(colunasVariaveis.map((c) => c.chave));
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
    else problema = faltaVariavel(exig, (c) => pegar(c, 200), (chave) => {
      const col = colunasVariaveis.find((x) => x.chave === chave);
      return col ? limpar(cel[col.indice], MAX_VALOR_EXTRA) : null;
    });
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
    for (const { indice, chave } of [...colunasVariaveis, ...colunasExtras]) {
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

// ------------------------------------------------------------------ janela de disparo
// O Motor só envia (1º contato e follow-ups) dentro da janela da campanha, no horário de Brasília (fuso
// oficial do escritório, migração 004 do Motor): `now() at time zone 'America/Sao_Paulo'`, dia por
// `extract(isodow)` e hora em [horario_inicio, horario_fim) — o término é exclusivo.
// A janela só é definida na criação (o PATCH /campanhas do Motor não a aceita).
export const FUSO_OUTBOUND = "America/Sao_Paulo";
export const HORARIO_INICIO_PADRAO = "07:00";
export const HORARIO_FIM_PADRAO = "22:00";
/**
 * `dias_semana` no padrão ISO 8601, o do Motor (CHECK `dias_semana <@ {1..7}`): 1 = segunda … 6 = sábado,
 * 7 = domingo. NÃO é o `Date#getDay` (0 = domingo), usado na grade de disponibilidade dos advogados.
 */
export const DIAS_SEMANA_ISO = [1, 2, 3, 4, 5, 6, 7] as const;
export const DIA_SEMANA_ISO_LABEL: Record<number, { curto: string; longo: string }> = {
  1: { curto: "Seg", longo: "Segunda" },
  2: { curto: "Ter", longo: "Terça" },
  3: { curto: "Qua", longo: "Quarta" },
  4: { curto: "Qui", longo: "Quinta" },
  5: { curto: "Sex", longo: "Sexta" },
  6: { curto: "Sáb", longo: "Sábado" },
  7: { curto: "Dom", longo: "Domingo" },
};
export interface JanelaDisparo {
  horario_inicio: string; // "HH:MM", horário de Brasília
  horario_fim: string; // exclusivo: com "22:00", o último envio sai até 21:59
  dias_semana: number[]; // ISO 1..7
}
/** Padrão do escritório: todos os dias, das 07:00 às 22:00 (horário de Brasília; 22:00 exclusivo). */
export const JANELA_PADRAO_OUTBOUND: Readonly<JanelaDisparo> = Object.freeze({
  horario_inicio: HORARIO_INICIO_PADRAO,
  horario_fim: HORARIO_FIM_PADRAO,
  dias_semana: [...DIAS_SEMANA_ISO],
});

const HORA_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/; // a mesma do Motor

/**
 * Fallback da rota POST /api/outbound/campanhas: o que não veio no corpo recebe a janela padrão do
 * escritório (sem isso, o Motor usaria o padrão dele, segunda a sexta das 08:30 às 18:00).
 */
export function comJanelaPadrao<T extends Record<string, unknown>>(corpo: T): T & JanelaDisparo {
  const vazio = (v: unknown) => v === undefined || v === null || v === "";
  return {
    ...corpo,
    horario_inicio: vazio(corpo.horario_inicio) ? JANELA_PADRAO_OUTBOUND.horario_inicio : corpo.horario_inicio,
    horario_fim: vazio(corpo.horario_fim) ? JANELA_PADRAO_OUTBOUND.horario_fim : corpo.horario_fim,
    dias_semana: vazio(corpo.dias_semana) ? [...JANELA_PADRAO_OUTBOUND.dias_semana] : corpo.dias_semana,
  } as T & JanelaDisparo;
}

/** "08:30:00" (time do Postgres) → "08:30". */
const hhmm = (h: string | null | undefined) => (typeof h === "string" ? h.slice(0, 5) : "");

/** [1,2,3,4,5,6,7] → "todos os dias"; [1..5] → "segunda a sexta"; outros → "Seg, Qua e Sáb". */
export function descreverDias(dias: readonly number[] | null | undefined): string {
  const d = [...new Set((dias ?? []).filter((x) => Number.isInteger(x) && x >= 1 && x <= 7))].sort((a, b) => a - b);
  if (!d.length) return "nenhum dia";
  if (d.length === 7) return "todos os dias";
  const seguidos = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  if (seguidos && d.length >= 3) return `${DIA_SEMANA_ISO_LABEL[d[0]].longo.toLowerCase()} a ${DIA_SEMANA_ISO_LABEL[d[d.length - 1]].longo.toLowerCase()}`;
  const nomes = d.map((x) => DIA_SEMANA_ISO_LABEL[x].curto);
  return nomes.length === 1 ? nomes[0] : `${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]}`;
}

/** Selo da campanha: "Todos os dias · 07:00–22:00". Vazio se o Motor não mandou a janela. */
export function descreverJanela(c: Partial<JanelaDisparo> | null | undefined): string {
  if (!c?.horario_inicio || !c.horario_fim || !Array.isArray(c.dias_semana)) return "";
  const dias = descreverDias(c.dias_semana);
  return `${dias.charAt(0).toUpperCase()}${dias.slice(1)} · ${hhmm(c.horario_inicio)}–${hhmm(c.horario_fim)}`;
}

export interface NovaCampanha extends JanelaDisparo {
  nome: string;
  /** v24: obrigatório; vai para o CRM (crm_outbound_campanhas), não para o Motor. */
  tipo_caso: TipoCasoOutbound | "";
  template_nome: string;
  template_idioma: string;
  variaveis_mapeamento: string[];
  limite_diario: number;
  lote_por_minuto: number;
}

/**
 * Mesmas regras de `novaCampanhaSchema` do Motor (o Motor valida de novo). Com o template do catálogo
 * (v23), confere também a quantidade de variáveis, como o `criarCampanha` do Motor.
 */
export function validarNovaCampanha(c: NovaCampanha, template?: TemplateCatalogo | null): Partial<Record<keyof NovaCampanha, string>> {
  const e: Partial<Record<keyof NovaCampanha, string>> = {};
  if (!c.nome.trim() || c.nome.trim().length > 120) e.nome = "Informe o nome da campanha (até 120 caracteres).";
  if (!ehTipoCasoOutbound(c.tipo_caso)) e.tipo_caso = "Escolha a área / tipo de caso da campanha.";
  if (template === null || (template === undefined && !c.template_nome.trim())) e.template_nome = "Escolha um dos templates do catálogo.";
  else if (!/^[a-z0-9_]{1,512}$/.test(c.template_nome.trim())) e.template_nome = "Use o nome exato do template aprovado na Meta (minúsculas, números e _).";
  else if (template && template.nome !== c.template_nome) e.template_nome = "Template diferente do escolhido no catálogo.";
  else if (template && c.variaveis_mapeamento.length !== template.variaveis.length) {
    e.variaveis_mapeamento = `O template ${template.nome} tem ${template.variaveis.length} variável(is).`;
  }
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(c.template_idioma.trim())) e.template_idioma = "Idioma inválido (ex.: pt_BR).";
  if (!Number.isInteger(c.limite_diario) || c.limite_diario < 1 || c.limite_diario > 100_000) e.limite_diario = "De 1 a 100.000 por dia.";
  if (!Number.isInteger(c.lote_por_minuto) || c.lote_por_minuto < 1 || c.lote_por_minuto > 120) e.lote_por_minuto = "De 1 a 120 por minuto.";
  // Janela (refine do Motor: horario_inicio < horario_fim; dias ISO 1..7, de 1 a 7 dias).
  if (!HORA_RE.test(c.horario_inicio ?? "")) e.horario_inicio = "Informe o horário de início (HH:MM).";
  if (!HORA_RE.test(c.horario_fim ?? "")) e.horario_fim = "Informe o horário de término (HH:MM, até 23:59).";
  else if (!e.horario_inicio && hhmm(c.horario_inicio) >= hhmm(c.horario_fim)) e.horario_fim = "O término precisa ser depois do início.";
  const dias = Array.isArray(c.dias_semana) ? c.dias_semana : [];
  if (!dias.length || dias.length > 7 || dias.some((d) => !Number.isInteger(d) || d < 1 || d > 7) || new Set(dias).size !== dias.length) {
    e.dias_semana = "Escolha ao menos um dia da semana.";
  }
  return e;
}

// ================================================================== v23: catálogo, envio individual e histórico
// Espelho de `_shared/catalogo-templates.ts` do Motor (GET /templates). O catálogo vem SEMPRE do Motor;
// aqui ficam só a validação do formato, os rótulos em português e as regras da tela.

export type CategoriaTemplate = "MARKETING" | "UTILITY";
export type UsoTemplate = "primeiro_contato" | "cadencia" | "reuniao";

export interface VariavelCatalogo {
  posicao: number; // {{1}}, {{2}}…
  nome: string; // chave em `variaveis` do POST /templates/enviar (nome, empresa, advogado, data, horario, link)
  descricao: string;
  campo_lead: "empresa" | "primeiro_nome" | null; // preenchida pelo Motor a partir do lead quando omitida
}

export interface TemplateCatalogo {
  nome: string;
  categoria: CategoriaTemplate;
  idioma: string;
  uso: UsoTemplate;
  descricao: string;
  cadencia: { etapa: number; horas_apos_contato: number } | null;
  variaveis: VariavelCatalogo[]; // em ordem de posição
  corpo: string | null; // texto aprovado na Meta, se o Motor passar a enviá-lo (hoje não envia)
}

export const CATEGORIA_TEMPLATE_INFO: Record<CategoriaTemplate, { label: string; classe: string; descricao: string }> = {
  MARKETING: { label: "Marketing", classe: "bg-amber-50 text-amber-800 ring-amber-600/25", descricao: "Prospecção e follow-up (cobrança da Meta como marketing)" },
  UTILITY: { label: "Utilidade", classe: "bg-sky-50 text-sky-800 ring-sky-600/25", descricao: "Avisos de reunião já combinada com o contato" },
};

export const USO_TEMPLATE_INFO: Record<UsoTemplate, { label: string; descricao: string }> = {
  primeiro_contato: { label: "Primeiro contato", descricao: "Abre a conversa com quem ainda não falou com o escritório." },
  cadencia: { label: "Follow-up automático", descricao: "O Motor envia sozinho, depois do primeiro contato, a quem não respondeu." },
  reuniao: { label: "Reunião", descricao: "Confirmação, lembretes e reagendamento de reunião." },
};
const ORDEM_USO: UsoTemplate[] = ["primeiro_contato", "cadencia", "reuniao"];

/** Nome amigável dos 9 templates do Motor; template novo sem rótulo usa a descrição do Motor. */
export const TITULO_TEMPLATE: Record<string, string> = {
  execucao_fiscal_contato_v8: "Primeiro contato — Execução fiscal",
  tributario_followup_24h_v2: "Follow-up 24h",
  tributario_followup_48h_v2: "Follow-up 48h",
  tributario_followup_72h_v2: "Follow-up 72h (convite para reunião)",
  tributario_encerramento_v2: "Encerramento cordial",
  tributario_confirmacao_reuniao_v2: "Confirmação de reunião",
  tributario_lembrete_24h_v2: "Lembrete 24h",
  tributario_lembrete_1h_v2: "Lembrete 1h",
  tributario_reagendamento_v2: "Reagendamento",
};
export function tituloTemplate(t: Pick<TemplateCatalogo, "nome" | "descricao">): string {
  return TITULO_TEMPLATE[t.nome] ?? (t.descricao.replace(/\.$/, "") || t.nome);
}

export const NOME_VARIAVEL_LABEL: Record<string, string> = {
  nome: "Nome do contato",
  empresa: "Empresa",
  advogado: "Advogado(a)",
  data: "Data da reunião",
  horario: "Horário",
  link: "Link da videochamada",
};
const EXEMPLO_VARIAVEL: Record<string, string> = {
  nome: "Maria",
  empresa: "Empresa Exemplo Ltda",
  advogado: "Dra. Fernanda",
  data: "12/12/2026",
  horario: "14h30",
  link: "https://meet.google.com/abc-defg-hij",
};
export const exemploVariavel = (nome: string) => EXEMPLO_VARIAVEL[nome] ?? "";
/** Mesmo `primeiroNome` do Motor: o {{1}} "nome" dos templates é só o primeiro nome. */
export const primeiroNomeDe = (nome: string | null | undefined) => (nome ?? "").trim().split(/\s+/)[0] ?? "";

const NOME_TEMPLATE_RE = /^[a-z0-9_]{1,512}$/;
const NOME_VARIAVEL_RE = /^[a-z_]{1,32}$/;
const texto = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * Resposta do GET /templates → catálogo válido, na ordem da tela (primeiro contato, cadência por etapa,
 * reunião). Item fora do formato é descartado; nome repetido fica só o primeiro.
 */
export function normalizarCatalogo(resposta: unknown): TemplateCatalogo[] {
  const lista = (resposta && typeof resposta === "object" && Array.isArray((resposta as { templates?: unknown }).templates))
    ? (resposta as { templates: unknown[] }).templates
    : [];
  const vistos = new Set<string>();
  const saida: TemplateCatalogo[] = [];
  for (const bruto of lista) {
    if (!bruto || typeof bruto !== "object") continue;
    const t = bruto as Record<string, unknown>;
    const nome = texto(t.nome, 512);
    if (!NOME_TEMPLATE_RE.test(nome) || vistos.has(nome)) continue;
    if (t.categoria !== "MARKETING" && t.categoria !== "UTILITY") continue;
    const uso = (ORDEM_USO as unknown[]).includes(t.uso) ? (t.uso as UsoTemplate) : "reuniao";
    const idioma = /^[a-z]{2,3}(_[A-Z]{2})?$/.test(texto(t.idioma, 10)) ? texto(t.idioma, 10) : "pt_BR";
    const variaveis: VariavelCatalogo[] = [];
    for (const v of Array.isArray(t.variaveis) ? t.variaveis : []) {
      if (!v || typeof v !== "object") continue;
      const x = v as Record<string, unknown>;
      const posicao = Number(x.posicao);
      const nomeVar = texto(x.nome, 32);
      if (!Number.isInteger(posicao) || posicao < 1 || posicao > 20 || !NOME_VARIAVEL_RE.test(nomeVar)) continue;
      if (variaveis.some((y) => y.posicao === posicao || y.nome === nomeVar)) continue;
      variaveis.push({
        posicao,
        nome: nomeVar,
        descricao: texto(x.descricao, 200) || NOME_VARIAVEL_LABEL[nomeVar] || nomeVar,
        campo_lead: x.campo_lead === "empresa" || x.campo_lead === "primeiro_nome" ? x.campo_lead : null,
      });
    }
    variaveis.sort((a, b) => a.posicao - b.posicao);
    // {{1}}..{{n}} sem buraco: o Motor preenche por posição.
    if (variaveis.some((v, i) => v.posicao !== i + 1)) continue;
    const c = t.cadencia && typeof t.cadencia === "object" ? (t.cadencia as Record<string, unknown>) : null;
    const cadencia = c && Number.isInteger(c.etapa) && Number.isFinite(Number(c.horas_apos_contato))
      ? { etapa: Number(c.etapa), horas_apos_contato: Number(c.horas_apos_contato) }
      : null;
    const corpo = texto(t.corpo ?? t.texto, 1024) || null;
    vistos.add(nome);
    saida.push({ nome, categoria: t.categoria, idioma, uso, descricao: texto(t.descricao, 300), cadencia, variaveis, corpo });
  }
  return saida.sort((a, b) =>
    ORDEM_USO.indexOf(a.uso) - ORDEM_USO.indexOf(b.uso) || (a.cadencia?.etapa ?? 0) - (b.cadencia?.etapa ?? 0));
}

/** Rótulo de uma variável: "{{3}} Data da reunião". */
export function rotuloVariavel(v: Pick<VariavelCatalogo, "posicao" | "nome" | "descricao">): string {
  return `{{${v.posicao}}} ${NOME_VARIAVEL_LABEL[v.nome] ?? v.descricao}`;
}

// ------------------------------------------------------------------ campanha a partir do catálogo
/**
 * Variáveis sugeridas para a campanha, uma por {{n}} do template: nome → primeiro nome, empresa →
 * empresa; advogado e link → texto fixo (o mesmo para todos); data e horário → coluna da planilha.
 */
export function variaveisPadraoDoTemplate(t: TemplateCatalogo): VariavelTemplate[] {
  return t.variaveis.map((v) => {
    if (v.campo_lead === "primeiro_nome") return { tipo: "primeiro_nome", valor: "" };
    if (v.campo_lead === "empresa") return { tipo: "empresa", valor: "" };
    if (v.nome === "advogado" || v.nome === "link") return { tipo: "fixo", valor: "" };
    return { tipo: "extra", valor: v.nome };
  });
}

// ------------------------------------------------------------------ importação guiada pelo template
export type FonteVariavel = TipoVariavel | "desconhecida";
export interface VariavelCampanha {
  numero: number; // {{n}}
  fonte: FonteVariavel;
  valor: string; // chave do extra ou texto fixo
  temPadrao: boolean; // item { campo, padrao }: o Motor usa o padrão quando vazio
}

/** `variaveis_mapeamento` gravado no Motor (string ou { campo, padrao }) → lista legível. */
export function lerMapeamentoCampanha(mapeamento: unknown): VariavelCampanha[] {
  if (!Array.isArray(mapeamento)) return [];
  return mapeamento.map((item, i) => {
    const campo = typeof item === "string" ? item : item && typeof item === "object" ? String((item as { campo?: unknown }).campo ?? "") : "";
    const padrao = item && typeof item === "object" ? (item as { padrao?: unknown }).padrao : undefined;
    const temPadrao = typeof padrao === "string" && padrao.trim() !== "";
    const numero = i + 1;
    if (campo.startsWith("fixo:")) return { numero, fonte: "fixo", valor: campo.slice(5), temPadrao: true };
    if (campo.startsWith("extras.")) return { numero, fonte: "extra", valor: campo.slice(7), temPadrao };
    if (["nome", "primeiro_nome", "empresa", "segmento", "telefone"].includes(campo)) return { numero, fonte: campo as TipoVariavel, valor: "", temPadrao };
    return { numero, fonte: "desconhecida", valor: campo, temPadrao };
  });
}

export interface ExigenciasImportacao {
  /** Colunas fixas que o template usa (nome, empresa, segmento), com os {{n}} que dependem delas. */
  campos: { campo: CampoLead; variaveis: number[]; obrigatorio: boolean }[];
  /** Colunas extras exigidas (`extras.<chave>`), com o rótulo da variável no catálogo. */
  extras: { chave: string; variaveis: number[]; rotulo: string; obrigatorio: boolean }[];
}

/**
 * O que a planilha precisa ter para o template da campanha: o Motor falha o envio de um lead com
 * variável vazia (ErroMapeamento), então a prévia já aponta essas linhas.
 */
export function exigenciasDaCampanha(
  campanha: Pick<CampanhaOutbound, "variaveis_mapeamento" | "template_nome">,
  catalogo: TemplateCatalogo[] = [],
): ExigenciasImportacao {
  const template = catalogo.find((t) => t.nome === campanha.template_nome) ?? null;
  const campos: ExigenciasImportacao["campos"] = [];
  const extras: ExigenciasImportacao["extras"] = [];
  for (const v of lerMapeamentoCampanha(campanha.variaveis_mapeamento)) {
    const campo: CampoLead | null = v.fonte === "nome" || v.fonte === "primeiro_nome" ? "nome"
      : v.fonte === "empresa" ? "empresa" : v.fonte === "segmento" ? "segmento" : null;
    if (campo) {
      const atual = campos.find((c) => c.campo === campo);
      if (atual) {
        atual.variaveis.push(v.numero);
        atual.obrigatorio ||= !v.temPadrao;
      } else campos.push({ campo, variaveis: [v.numero], obrigatorio: !v.temPadrao });
    } else if (v.fonte === "extra" && v.valor) {
      const doCatalogo = template?.variaveis.find((x) => x.posicao === v.numero);
      const atual = extras.find((x) => x.chave === v.valor);
      if (atual) {
        atual.variaveis.push(v.numero);
        atual.obrigatorio ||= !v.temPadrao;
      } else {
        extras.push({
          chave: v.valor,
          variaveis: [v.numero],
          rotulo: doCatalogo ? NOME_VARIAVEL_LABEL[doCatalogo.nome] ?? doCatalogo.descricao : `Coluna "${v.valor}"`,
          obrigatorio: !v.temPadrao,
        });
      }
    }
  }
  return { campos, extras };
}

/** Coluna sugerida para cada extra exigido: cabeçalho com a mesma chave (ou que começa com ela). */
export function detectarColunasVariaveis(cabecalho: string[], exigencias: ExigenciasImportacao): Record<string, number | null> {
  const chaves = cabecalho.map(chaveExtra);
  const r: Record<string, number | null> = {};
  for (const x of exigencias.extras) {
    let i = chaves.findIndex((k) => k === x.chave);
    if (i < 0) i = chaves.findIndex((k) => k.startsWith(x.chave));
    r[x.chave] = i >= 0 && !colunaSensivel(chaves[i]) ? i : null;
  }
  return r;
}

const nVars = (ns: number[]) => ns.map((n) => `{{${n}}}`).join(", ");

/** Primeira variável obrigatória sem valor na linha (ou null). */
function faltaVariavel(exig: ExigenciasImportacao, campo: (c: CampoLead) => string, extra: (chave: string) => string | null): string | null {
  for (const c of exig.campos) {
    if (c.obrigatorio && !campo(c.campo)) return `sem ${CAMPO_LEAD_LABEL[c.campo].toLowerCase()} (${nVars(c.variaveis)})`;
  }
  for (const x of exig.extras) {
    if (!x.obrigatorio) continue;
    const v = extra(x.chave);
    if (v === null) return `coluna de ${nVars(x.variaveis)} não escolhida`;
    if (!v) return `sem ${x.rotulo.toLowerCase()} (${nVars(x.variaveis)})`;
  }
  return null;
}

// ------------------------------------------------------------------ envio individual (POST /templates/enviar)
export interface EnvioTemplate {
  template: string;
  telefone: string; // E.164 (55 + DDD + 9 dígitos)
  variaveis: Record<string, string>;
}
export type ErrosEnvio = Partial<Record<"template" | "telefone" | "variaveis" | `var_${string}`, string>>;

const CHAVES_ENVIO = ["template", "telefone", "variaveis"];
export const MAX_VARIAVEL_ENVIO = 1024; // limite de parâmetro da Meta

/**
 * Validação estrita do envio individual (navegador E rota do servidor): só as 3 chaves, template com
 * nome válido, celular brasileiro, variáveis conhecidas (as do template, se o catálogo for dado), até
 * 1.024 caracteres, sem quebra de linha e sem CPF/CNPJ (`contemDocumento`, LGPD). Vazias saem (o Motor
 * completa nome e empresa pelo lead).
 */
export function validarEnvioTemplate(
  dados: unknown,
  opcoes: { template?: TemplateCatalogo | null; contemDocumento?: (t: string) => boolean; leadEncontrado?: boolean } = {},
): { ok: true; envio: EnvioTemplate } | { ok: false; erros: ErrosEnvio } {
  const erros: ErrosEnvio = {};
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return { ok: false, erros: { template: "Pedido inválido." } };
  const d = dados as Record<string, unknown>;
  const estranhas = Object.keys(d).filter((k) => !CHAVES_ENVIO.includes(k));
  if (estranhas.length) return { ok: false, erros: { template: `Campos não aceitos: ${estranhas.slice(0, 5).join(", ")}.` } };

  const template = typeof d.template === "string" ? d.template.trim() : "";
  if (!NOME_TEMPLATE_RE.test(template)) erros.template = "Escolha um template do catálogo.";
  else if (opcoes.template && opcoes.template.nome !== template) erros.template = "Template diferente do escolhido.";

  const tel = normalizarTelefoneE164(typeof d.telefone === "string" || typeof d.telefone === "number" ? d.telefone : null);
  if (!tel.ok) erros.telefone = `Telefone inválido: ${MOTIVO_TELEFONE_LABEL[tel.motivo]}.`;

  const variaveis: Record<string, string> = {};
  const brutas = d.variaveis ?? {};
  if (!brutas || typeof brutas !== "object" || Array.isArray(brutas)) erros.variaveis = "Variáveis inválidas.";
  else {
    const entradas = Object.entries(brutas as Record<string, unknown>);
    if (entradas.length > 10) erros.variaveis = "Variáveis demais.";
    for (const [k, v] of entradas) {
      if (!NOME_VARIAVEL_RE.test(k)) {
        erros.variaveis = `Variável desconhecida: ${k.slice(0, 32)}.`;
        continue;
      }
      if (opcoes.template && !opcoes.template.variaveis.some((x) => x.nome === k)) {
        erros.variaveis = `O template não tem a variável "${k}".`;
        continue;
      }
      if (typeof v !== "string") {
        erros[`var_${k}`] = "Use texto.";
        continue;
      }
      const valor = v.replace(/\s+/g, " ").trim();
      if (!valor) continue;
      if (valor.length > MAX_VARIAVEL_ENVIO) erros[`var_${k}`] = `No máximo ${MAX_VARIAVEL_ENVIO} caracteres.`;
      else if (opcoes.contemDocumento?.(valor)) erros[`var_${k}`] = "Não envie CPF ou CNPJ pelo WhatsApp (LGPD).";
      else if (k === "link" && !/^https:\/\/[^\s<>"]+$/i.test(valor)) erros[`var_${k}`] = "Use um link https://.";
      else variaveis[k] = valor;
    }
  }
  // Com o catálogo: variáveis sem campo do lead são obrigatórias; nome/empresa só se o número não é lead.
  if (opcoes.template) {
    for (const v of opcoes.template.variaveis) {
      const opcional = v.campo_lead !== null && opcoes.leadEncontrado === true;
      if (!variaveis[v.nome] && !opcional && !erros[`var_${v.nome}`]) {
        erros[`var_${v.nome}`] = v.campo_lead ? "Obrigatório (o número não é lead de campanha)." : "Obrigatório.";
      }
    }
  }
  if (Object.keys(erros).length) return { ok: false, erros };
  return { ok: true, envio: { template, telefone: (tel as { telefone: string }).telefone, variaveis } };
}

/**
 * Prévia do envio. Com o texto aprovado (`corpo`), troca {{n}} pelos valores; sem ele (o Motor hoje não
 * manda o corpo), mostra a finalidade do template e o que vai em cada {{n}}. `exata` diz qual dos dois.
 */
export function previaTemplate(
  t: TemplateCatalogo,
  valores: Record<string, string>,
  automaticos: Record<string, string> = {},
): { exata: boolean; texto: string; linhas: { rotulo: string; valor: string; pendente: boolean }[] } {
  const valorDe = (v: VariavelCatalogo) => valores[v.nome]?.trim() || automaticos[v.nome]?.trim() || "";
  const linhas = t.variaveis.map((v) => {
    const valor = valorDe(v);
    return { rotulo: rotuloVariavel(v), valor: valor || (v.campo_lead ? "(do lead, pelo Motor)" : "(preencher)"), pendente: !valor && !v.campo_lead };
  });
  if (t.corpo) {
    const texto = t.corpo.replace(/\{\{(\d{1,2})\}\}/g, (m, n) => {
      const v = t.variaveis.find((x) => x.posicao === Number(n));
      return v ? valorDe(v) || `[${NOME_VARIAVEL_LABEL[v.nome] ?? v.nome}]` : m;
    });
    return { exata: true, texto, linhas };
  }
  return { exata: false, texto: t.descricao, linhas };
}

// ------------------------------------------------------------------ histórico (GET /historico e banco)
export type AutorMensagem = "lead" | "ia" | "operador" | "campanha" | "cadencia" | "crm";
export const AUTOR_MENSAGEM_INFO: Record<AutorMensagem, { label: string; lado: "esquerda" | "direita"; classe: string }> = {
  lead: { label: "Lead", lado: "esquerda", classe: "bg-white text-slate-800 ring-slate-200" },
  ia: { label: "Cláudia (IA)", lado: "direita", classe: "bg-violet-50 text-violet-950 ring-violet-200" },
  operador: { label: "Equipe (pelo Motor)", lado: "direita", classe: "bg-emerald-50 text-emerald-950 ring-emerald-200" },
  campanha: { label: "Campanha (1º contato)", lado: "direita", classe: "bg-navy-50 text-navy-950 ring-navy-200" },
  cadencia: { label: "Follow-up automático", lado: "direita", classe: "bg-navy-50 text-navy-950 ring-navy-200" },
  crm: { label: "Template enviado pelo CRM", lado: "direita", classe: "bg-amber-50 text-amber-950 ring-amber-200" },
};
export function infoAutor(autor: string | null | undefined, direcao: string) {
  if (autor && autor in AUTOR_MENSAGEM_INFO) return AUTOR_MENSAGEM_INFO[autor as AutorMensagem];
  return direcao === "entrada" ? AUTOR_MENSAGEM_INFO.lead : { label: "Escritório", lado: "direita" as const, classe: "bg-slate-50 text-slate-800 ring-slate-200" };
}

export const ORIGEM_AVISO_LABEL: Record<string, string> = {
  resposta_lead: "O lead respondeu à campanha",
  agente_ia: "A Cláudia (IA) qualificou e encaminhou",
  falha_agente_ia: "A IA não conseguiu atender: encaminhado para a equipe",
  reenvio_manual: "Reenviado manualmente pelo Motor",
};

export interface MensagemHistorico {
  direcao: "entrada" | "saida";
  autor: AutorMensagem | null;
  template_nome: string | null;
  conteudo: string;
  quando: string | null;
}

export interface HistoricoMotor {
  lead: {
    id: string;
    nome: string;
    empresa: string | null;
    segmento: string | null;
    status: string;
    campanha_nome: string | null;
    template_campanha: string | null;
    respondido_em: string | null;
  };
  atendimento: { ia_pausada: boolean; ia_pausada_motivo: string | null; resumo_qualificacao: string | null; enviado_crm: boolean };
  cadencia: { etapa: number; ultimo_envio_em: string | null; encerrada_motivo: string | null; proximo_template: string | null };
  mensagens: MensagemHistorico[];
}

const AUTORES = Object.keys(AUTOR_MENSAGEM_INFO);
const str = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : null);

/**
 * Resposta do GET /historico → só o que a tela usa. A rota do servidor aplica isto antes de devolver:
 * dados_extras (colunas livres da planilha), wamid e ids internos do Motor não chegam ao navegador.
 */
export function resumirHistoricoMotor(json: unknown): HistoricoMotor | null {
  if (!json || typeof json !== "object") return null;
  const j = json as Record<string, unknown>;
  const l = (j.lead && typeof j.lead === "object" ? j.lead : null) as Record<string, unknown> | null;
  if (!l || typeof l.id !== "string") return null;
  const a = (j.atendimento && typeof j.atendimento === "object" ? j.atendimento : {}) as Record<string, unknown>;
  const c = (j.cadencia && typeof j.cadencia === "object" ? j.cadencia : {}) as Record<string, unknown>;
  const mensagens: MensagemHistorico[] = [];
  for (const m of Array.isArray(j.mensagens) ? j.mensagens.slice(-500) : []) {
    if (!m || typeof m !== "object") continue;
    const x = m as Record<string, unknown>;
    if ((x.direcao !== "entrada" && x.direcao !== "saida") || typeof x.conteudo !== "string") continue;
    mensagens.push({
      direcao: x.direcao,
      autor: AUTORES.includes(x.autor as string) ? (x.autor as AutorMensagem) : null,
      template_nome: str(x.template_nome, 512),
      conteudo: x.conteudo.slice(0, 4096),
      quando: str(x.created_at, 40),
    });
  }
  return {
    lead: {
      id: l.id.slice(0, 64),
      nome: str(l.nome, 200) ?? "",
      empresa: str(l.empresa, 200),
      segmento: str(l.segmento, 120),
      status: str(l.status, 40) ?? "",
      campanha_nome: str(l.campanha_nome, 120),
      template_campanha: str(l.campanha_template_nome, 512),
      respondido_em: str(l.respondido_em, 40),
    },
    atendimento: {
      ia_pausada: a.ia_pausada === true,
      ia_pausada_motivo: str(a.ia_pausada_motivo, 200),
      resumo_qualificacao: str(a.resumo_qualificacao, 4000),
      enviado_crm: a.enviado_crm === true,
    },
    cadencia: {
      etapa: Number.isInteger(c.etapa) ? Number(c.etapa) : 0,
      ultimo_envio_em: str(c.ultimo_envio_em, 40),
      encerrada_motivo: str(c.encerrada_motivo, 40),
      proximo_template: str(c.proximo_template, 512),
    },
    mensagens,
  };
}
