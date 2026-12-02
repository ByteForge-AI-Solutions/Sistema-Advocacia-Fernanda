/**
 * Origem de marketing (v13): funções puras usadas pelo meta-webhook e pelo registrar-clique-ads.
 *
 * - extrairOrigemMensagem: do JSON de UMA mensagem da Cloud API, só o que identifica o anúncio
 *   (referral.ctwa_clid, referral.source_id, referral.headline) e o código [Ref: XXXXXX] digitado
 *   na mensagem. O texto da mensagem em si nunca sai daqui.
 * - validarClique: corpo estrito da landing page (gclid + UTMs); campo desconhecido = erro.
 * - gerarRefCode: 6 caracteres sem ambiguidade (sem 0/O/1/I), com crypto.getRandomValues.
 */

export interface OrigemMensagem {
  ctwaClid: string | null;
  adId: string | null;
  headline: string | null;
  refCode: string | null;
}

export interface DadosClique {
  gclid: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
}

/** Os limites batem com os CHECKs de crm_atribuicao_leads / crm_ponte_cliques. */
const ID_CLIQUE = /^[A-Za-z0-9._-]+$/;
const MAX_CTWA = 500;
const MAX_GCLID = 300;
const AD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const UTM_PROIBIDO = /[\u0000-\u001F\u007F<>"]/;
const MAX_UTM = 150;
const REF_NO_TEXTO = /\[\s*ref\s*:\s*(?:ref-)?([a-z0-9]{6})\s*\]/i;
export const ALFABETO_REF = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CAMPOS_CLIQUE = ["gclid", "utm_source", "utm_medium", "utm_campaign", "utm_content"] as const;

function idDeClique(v: unknown, max: number): string | null {
  return typeof v === "string" && v.length <= max && ID_CLIQUE.test(v) ? v : null;
}

function textoLimpo(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || null;
}

export function extrairOrigemMensagem(mensagem: unknown): OrigemMensagem | null {
  if (!mensagem || typeof mensagem !== "object") return null;
  const m = mensagem as { type?: unknown; text?: { body?: unknown }; referral?: Record<string, unknown> };
  const ref = m.referral && typeof m.referral === "object" ? m.referral : {};
  const ctwaClid = idDeClique(ref.ctwa_clid, MAX_CTWA);
  const anuncio = (ref.source_type ?? "ad") === "ad";
  const adId = ctwaClid && anuncio && typeof ref.source_id === "string" && AD_ID.test(ref.source_id) ? ref.source_id : null;
  const headline = ctwaClid ? textoLimpo(ref.headline, 200) : null;
  const texto = m.type === "text" && typeof m.text?.body === "string" ? m.text.body.slice(0, 3000) : "";
  const achado = REF_NO_TEXTO.exec(texto);
  const refCode = achado ? achado[1].toUpperCase() : null;
  if (!ctwaClid && !refCode) return null;
  return { ctwaClid, adId, headline, refCode };
}

export function validarClique(corpo: unknown): { dados: DadosClique } | { erro: string } {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return { erro: "Envie um objeto JSON." };
  const c = corpo as Record<string, unknown>;
  const extras = Object.keys(c).filter((k) => !(CAMPOS_CLIQUE as readonly string[]).includes(k));
  if (extras.length) return { erro: "Campo não permitido." };
  const gclid = idDeClique(c.gclid, MAX_GCLID);
  if (!gclid) return { erro: "gclid inválido." };
  const dados: DadosClique = { gclid, utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null };
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content"] as const) {
    const v = c[k];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || v.length > MAX_UTM || UTM_PROIBIDO.test(v)) return { erro: `${k} inválido.` };
    dados[k] = v.trim() || null;
  }
  return { dados };
}

/** 32 símbolos: 256 é múltiplo de 32, então o módulo não enviesa o sorteio. */
export function gerarRefCode(aleatorio: (b: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const bytes = aleatorio(new Uint8Array(6));
  return Array.from(bytes, (b) => ALFABETO_REF[b % ALFABETO_REF.length]).join("");
}
