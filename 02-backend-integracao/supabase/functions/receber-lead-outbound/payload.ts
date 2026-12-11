/**
 * Contrato do aviso do Motor Outbound (`PayloadHandoffCrm`, `supabase/functions/_shared/crm.ts` do Motor):
 *
 *   POST <crm_webhook_url>
 *   x-outbound-webhook-token: <crm_webhook_token>
 *   { "nome", "telefone" (55 + DDD + 9 dígitos), "empresa" | null, "segmento" | null,
 *     "campanha_nome", "primeira_resposta", "dados_extras": { ... },
 *     // v23 (Motor com agente de IA "Cláudia"):
 *     "lead_id" (uuid), "origem" (resposta_lead | agente_ia | falha_agente_ia | reenvio_manual),
 *     "resumo_qualificacao" | null,
 *     "historico": [ { "direcao", "autor" (lead | ia | operador | campanha | cadencia | crm) | null,
 *                      "template_nome" | null, "conteudo", "created_at" } ] }
 *
 * O histórico é tolerante item a item: mensagem fora do contrato é descartada (ou perde só o campo
 * inválido), nunca derruba o aviso — perder o lead é pior que perder uma linha da conversa. Ficam as
 * últimas MAX_HISTORICO mensagens; textos longos são cortados. O banco limpa CPF/CNPJ de novo.
 *
 * Funções puras (testáveis no Node). Chaves desconhecidas são ignoradas, para uma versão nova do Motor
 * não derrubar o repasse; os tipos das chaves conhecidas são conferidos. `dados_extras` (colunas livres
 * da planilha) não é repassado ao banco (LGPD), exceto `area_juridica`, se for uma das 6 áreas canônicas,
 * e (v24) `tipo_caso`, se for um dos TIPOS_CASO (o CRM põe os dois em cada lead na importação).
 */
export const AREAS_JURIDICAS = ["trabalhista", "empresarial", "civil", "cartorario_reurb", "previdenciario", "tributario"] as const;
export type AreaJuridica = (typeof AREAS_JURIDICAS)[number];

/** v24: tipo de caso da campanha. Mesma lista do CHECK da v24 e de TIPOS_CASO (CRM, outbound-regras.ts). */
export const TIPOS_CASO = ["tributario_execucao_fiscal", "trabalhista", "civel", "previdenciario", "empresarial", "cartorario_reurb", "outro"] as const;
export type TipoCaso = (typeof TIPOS_CASO)[number];
export function ehTipoCaso(v: unknown): v is TipoCaso {
  return typeof v === "string" && (TIPOS_CASO as readonly string[]).includes(v);
}

export const AUTORES_MENSAGEM = ["lead", "ia", "operador", "campanha", "cadencia", "crm"] as const;
export type AutorMensagem = (typeof AUTORES_MENSAGEM)[number];
export const ORIGENS_AVISO = ["resposta_lead", "agente_ia", "falha_agente_ia", "reenvio_manual"] as const;
export type OrigemAviso = (typeof ORIGENS_AVISO)[number];

export const MAX_HISTORICO = 300;
const MAX_CONTEUDO = 4096;
const MAX_RESUMO = 4000;

export interface MensagemHistorico {
  direcao: "entrada" | "saida";
  autor: AutorMensagem | null;
  template_nome: string | null;
  conteudo: string;
  created_at: string | null;
}

export interface LeadOutbound {
  nome: string;
  telefone: string;
  empresa: string | null;
  segmento: string | null;
  campanha_nome: string;
  primeira_resposta: string;
  // v23
  lead_id: string | null;
  origem: OrigemAviso | null;
  resumo_qualificacao: string | null;
  historico: MensagemHistorico[];
}

export type ResultadoPayload =
  | { ok: true; lead: LeadOutbound; area: AreaJuridica; tipoCaso: TipoCaso | null }
  | { ok: false; erro: string };

const TELEFONE_E164_BR = /^55[1-9][0-9]9[0-9]{8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEMPLATE = /^[a-z0-9_]{1,512}$/;
const DATA_ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

export function ehAreaJuridica(v: unknown): v is AreaJuridica {
  return typeof v === "string" && (AREAS_JURIDICAS as readonly string[]).includes(v);
}

function texto(v: unknown, max: number, campo: string, obrigatorio: boolean): string | null {
  if (v === null || v === undefined) {
    if (obrigatorio) throw new Error(`${campo} ausente`);
    return null;
  }
  if (typeof v !== "string") throw new Error(`${campo} deve ser texto`);
  if (v.length > max) throw new Error(`${campo} longo demais`);
  return v;
}

export function validarPayload(corpo: unknown, areaPadrao: AreaJuridica): ResultadoPayload {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return { ok: false, erro: "Corpo deve ser um objeto JSON." };
  const c = corpo as Record<string, unknown>;
  try {
    const telefoneBruto = typeof c.telefone === "number" ? String(c.telefone) : texto(c.telefone, 32, "telefone", true)!;
    const telefone = telefoneBruto.replace(/\D/g, "");
    if (!TELEFONE_E164_BR.test(telefone)) return { ok: false, erro: "telefone fora do padrão 55 + DDD + 9 dígitos" };

    const nome = texto(c.nome, 200, "nome", true)!;
    const empresa = texto(c.empresa, 200, "empresa", false);
    const segmento = texto(c.segmento, 120, "segmento", false);
    const campanha_nome = texto(c.campanha_nome, 120, "campanha_nome", false) ?? "";
    const primeira_resposta = texto(c.primeira_resposta, 4096, "primeira_resposta", false) ?? "";

    let area: AreaJuridica = areaPadrao;
    let tipoCaso: TipoCaso | null = null;
    const extras = c.dados_extras;
    if (extras !== null && extras !== undefined) {
      if (typeof extras !== "object" || Array.isArray(extras)) return { ok: false, erro: "dados_extras deve ser um objeto" };
      const pedida = (extras as Record<string, unknown>).area_juridica;
      if (typeof pedida === "string" && ehAreaJuridica(pedida.trim().toLowerCase())) area = pedida.trim().toLowerCase() as AreaJuridica;
      const tipo = (extras as Record<string, unknown>).tipo_caso;
      if (typeof tipo === "string" && ehTipoCaso(tipo.trim().toLowerCase())) tipoCaso = tipo.trim().toLowerCase() as TipoCaso;
    }
    const lead_id = texto(c.lead_id, 64, "lead_id", false);
    if (lead_id !== null && !UUID.test(lead_id)) return { ok: false, erro: "lead_id deve ser um uuid" };
    // Origem nova de uma versão futura do Motor não derruba o aviso: só não é gravada.
    const origemBruta = texto(c.origem, 64, "origem", false);
    const origem = (ORIGENS_AVISO as readonly string[]).includes(origemBruta ?? "") ? (origemBruta as OrigemAviso) : null;
    if (c.resumo_qualificacao !== null && c.resumo_qualificacao !== undefined && typeof c.resumo_qualificacao !== "string") {
      return { ok: false, erro: "resumo_qualificacao deve ser texto" };
    }
    const resumo_qualificacao = typeof c.resumo_qualificacao === "string" && c.resumo_qualificacao.trim()
      ? c.resumo_qualificacao.trim().slice(0, MAX_RESUMO)
      : null;
    if (c.historico !== null && c.historico !== undefined && !Array.isArray(c.historico)) return { ok: false, erro: "historico deve ser uma lista" };
    const historico = normalizarHistorico(Array.isArray(c.historico) ? c.historico : []);

    return {
      ok: true,
      lead: { nome, telefone, empresa, segmento, campanha_nome, primeira_resposta, lead_id, origem, resumo_qualificacao, historico },
      area,
      tipoCaso,
    };
  } catch (e) {
    return { ok: false, erro: (e as Error).message };
  }
}

/**
 * Conversa do Motor → só as mensagens no contrato. Autor fora da lista vira null (a direção decide);
 * template e data inválidos viram null; sem direção válida ou sem texto, a mensagem sai. Mantém as
 * últimas MAX_HISTORICO (as mais recentes importam mais para quem vai atender).
 */
export function normalizarHistorico(itens: unknown[]): MensagemHistorico[] {
  const saida: MensagemHistorico[] = [];
  for (const bruto of itens) {
    if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) continue;
    const m = bruto as Record<string, unknown>;
    const autor = (AUTORES_MENSAGEM as readonly unknown[]).includes(m.autor) ? (m.autor as AutorMensagem) : null;
    const direcao = autor === "lead" ? "entrada" : autor ? "saida" : m.direcao === "entrada" || m.direcao === "saida" ? m.direcao : null;
    if (!direcao || typeof m.conteudo !== "string" || !m.conteudo.trim()) continue;
    const template_nome = typeof m.template_nome === "string" && TEMPLATE.test(m.template_nome) ? m.template_nome : null;
    let created_at: string | null = null;
    if (typeof m.created_at === "string" && m.created_at.length <= 40 && DATA_ISO.test(m.created_at) && !Number.isNaN(Date.parse(m.created_at))) {
      created_at = m.created_at;
    }
    saida.push({ direcao, autor, template_nome, conteudo: m.conteudo.slice(0, MAX_CONTEUDO), created_at });
  }
  return saida.slice(-MAX_HISTORICO);
}

/** Área padrão das fichas outbound (secret OUTBOUND_AREA_PADRAO). Valor inválido ou vazio: tributário. */
export function areaPadraoDe(valor: string | undefined): AreaJuridica {
  const v = (valor ?? "").trim().toLowerCase();
  return ehAreaJuridica(v) ? v : "tributario";
}
