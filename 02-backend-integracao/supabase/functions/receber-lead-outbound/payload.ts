/**
 * Contrato do aviso do Motor Outbound (`PayloadHandoffCrm`, `supabase/functions/_shared/crm.ts` do Motor):
 *
 *   POST <crm_webhook_url>
 *   x-outbound-webhook-token: <crm_webhook_token>
 *   { "nome", "telefone" (55 + DDD + 9 dígitos), "empresa" | null, "segmento" | null,
 *     "campanha_nome", "primeira_resposta", "dados_extras": { ... } }
 *
 * Funções puras (testáveis no Node). Chaves desconhecidas são ignoradas, para uma versão nova do Motor
 * não derrubar o repasse; os tipos das chaves conhecidas são conferidos. `dados_extras` (colunas livres
 * da planilha) não é repassado ao banco (LGPD), exceto `area_juridica`, se for uma das 6 áreas canônicas.
 */
export const AREAS_JURIDICAS = ["trabalhista", "empresarial", "civil", "cartorario_reurb", "previdenciario", "tributario"] as const;
export type AreaJuridica = (typeof AREAS_JURIDICAS)[number];

export interface LeadOutbound {
  nome: string;
  telefone: string;
  empresa: string | null;
  segmento: string | null;
  campanha_nome: string;
  primeira_resposta: string;
}

export type ResultadoPayload =
  | { ok: true; lead: LeadOutbound; area: AreaJuridica }
  | { ok: false; erro: string };

const TELEFONE_E164_BR = /^55[1-9][0-9]9[0-9]{8}$/;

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
    const extras = c.dados_extras;
    if (extras !== null && extras !== undefined) {
      if (typeof extras !== "object" || Array.isArray(extras)) return { ok: false, erro: "dados_extras deve ser um objeto" };
      const pedida = (extras as Record<string, unknown>).area_juridica;
      if (typeof pedida === "string" && ehAreaJuridica(pedida.trim().toLowerCase())) area = pedida.trim().toLowerCase() as AreaJuridica;
    }
    return { ok: true, lead: { nome, telefone, empresa, segmento, campanha_nome, primeira_resposta }, area };
  } catch (e) {
    return { ok: false, erro: (e as Error).message };
  }
}

/** Área padrão das fichas outbound (secret OUTBOUND_AREA_PADRAO). Valor inválido ou vazio: tributário. */
export function areaPadraoDe(valor: string | undefined): AreaJuridica {
  const v = (valor ?? "").trim().toLowerCase();
  return ehAreaJuridica(v) ? v : "tributario";
}
