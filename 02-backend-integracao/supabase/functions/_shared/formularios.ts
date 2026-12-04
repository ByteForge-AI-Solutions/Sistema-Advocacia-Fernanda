/**
 * Formulários externos (v14): regras puras da Edge submeter-formulario-campanha (testáveis sem rede).
 *
 * - validarPedidoFormulario: corpo estrito por ação; campo desconhecido = erro.
 * - montarEventoLeadSite: evento "Lead" da Conversions API (action_source = website). Só ids
 *   técnicos (IP, navegador, fbc/fbp) e o event_id do envio; NUNCA nome, telefone, área, respostas.
 * - planilhaPermitida / enviarPlanilha: só Web App do Google Apps Script (anti-SSRF). O Apps Script
 *   responde 302 para googleusercontent depois de executar: a resposta 3xx conta como entregue e o
 *   redirecionamento NUNCA é seguido (redirect "manual").
 * - linhaPlanilha: nome, telefone, status, formulário e UTMs. As respostas não vão (podem trazer
 *   relato do caso).
 * - linkWhatsapp: wa.me com a mensagem do formulário ({nome}, {ref}).
 * - enviar (v18): "qualificacao" (objeto) ou os mesmos campos soltos no corpo (idade, razao_social...),
 *   só da lista fechada de ficha-lead.ts. O banco normaliza de novo.
 */
import { CAMPOS_QUALIFICACAO, validarQualificacao } from "./ficha-lead.ts";

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const SESSAO = /^[A-Za-z0-9_-]{32,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_CLIQUE = /^[A-Za-z0-9._-]+$/;
const CAMPOS_ORIGEM = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "gclid", "fbclid", "ctwa_clid"] as const;

export type PedidoFormulario =
  | { acao: "carregar"; slug: string }
  | { acao: "visita"; slug: string; sessao: string; origem: Record<string, string> }
  | { acao: "progresso"; sessao: string; etapa: number }
  | { acao: "enviar"; sessao: string; respostas: Record<string, string>; fbp: string | null; adv: string | null;
      qualificacao: Record<string, string> | null };

/** Slug do advogado do link individual (?adv=): mesmo formato do CHECK de advogados.slug. */
export function slugAdvogadoValido(v: unknown): v is string {
  return typeof v === "string" && v.length >= 2 && v.length <= 80 && SLUG.test(v);
}

const so = (o: Record<string, unknown>, chaves: string[]) => Object.keys(o).every((k) => chaves.includes(k));

export function validarPedidoFormulario(corpo: unknown): PedidoFormulario | { erro: string } {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return { erro: "Pedido inválido." };
  const c = corpo as Record<string, unknown>;
  const slugOk = typeof c.slug === "string" && c.slug.length >= 3 && c.slug.length <= 60 && SLUG.test(c.slug);
  const sessaoOk = typeof c.sessao === "string" && SESSAO.test(c.sessao);
  switch (c.acao) {
    case "carregar":
      return so(c, ["acao", "slug"]) && slugOk ? { acao: "carregar", slug: c.slug as string } : { erro: "Pedido inválido." };
    case "visita": {
      if (!so(c, ["acao", "slug", "sessao", "origem"]) || !slugOk || !sessaoOk) return { erro: "Pedido inválido." };
      const o = c.origem ?? {};
      if (typeof o !== "object" || Array.isArray(o) || !so(o as Record<string, unknown>, [...CAMPOS_ORIGEM])) return { erro: "Origem inválida." };
      const origem: Record<string, string> = {};
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        if (typeof v === "string" && v.length > 0 && v.length <= 500) origem[k] = v;
      }
      return { acao: "visita", slug: c.slug as string, sessao: c.sessao as string, origem };
    }
    case "progresso":
      return so(c, ["acao", "sessao", "etapa"]) && sessaoOk && Number.isInteger(c.etapa) && (c.etapa as number) >= 0 && (c.etapa as number) <= 31
        ? { acao: "progresso", sessao: c.sessao as string, etapa: c.etapa as number }
        : { erro: "Pedido inválido." };
    case "enviar": {
      if (!so(c, ["acao", "sessao", "respostas", "fbp", "adv", "advogado_slug", "qualificacao", ...CAMPOS_QUALIFICACAO]) || !sessaoOk) {
        return { erro: "Pedido inválido." };
      }
      const advBruto = c.adv ?? c.advogado_slug ?? null;
      if (advBruto !== null && !slugAdvogadoValido(advBruto)) return { erro: "Link do advogado inválido." };
      const r = c.respostas;
      if (!r || typeof r !== "object" || Array.isArray(r)) return { erro: "Respostas inválidas." };
      const entradas = Object.entries(r as Record<string, unknown>);
      if (entradas.length === 0 || entradas.length > 30) return { erro: "Respostas inválidas." };
      const respostas: Record<string, string> = {};
      for (const [k, v] of entradas) {
        if (!UUID.test(k) || typeof v !== "string" || v.length > 3000) return { erro: "Respostas inválidas." };
        respostas[k] = v;
      }
      const fbp = typeof c.fbp === "string" && /^fb\.[0-9]\.[0-9]{10,16}\.[0-9]{5,25}$/.test(c.fbp) ? c.fbp : null;
      // v18: campos soltos (idade, razao_social...) entram no mesmo objeto; o objeto "qualificacao" vence.
      const soltos = Object.fromEntries(CAMPOS_QUALIFICACAO.filter((k) => k in c).map((k) => [k, c[k]]));
      const obj = c.qualificacao ?? null;
      if (obj !== null && (typeof obj !== "object" || Array.isArray(obj))) return { erro: "Qualificação inválida." };
      const q = validarQualificacao({ ...soltos, ...((obj as Record<string, unknown> | null) ?? {}) });
      if (q && "erro" in q) return { erro: q.erro };
      return { acao: "enviar", sessao: c.sessao as string, respostas, fbp, adv: advBruto, qualificacao: q };
    }
    default:
      return { erro: "Ação desconhecida." };
  }
}

export interface DadosLeadSite {
  eventId: string;
  eventTime: number;
  sourceUrl: string | null;
  ip: string | null;
  userAgent: string | null;
  fbclid: string | null;
  fbp: string | null;
  primeiraVisitaMs: number;
  testCode: string | null;
}

/** Formato oficial do fbc: fb.1.<timestamp em ms da 1ª visita>.<fbclid>. */
export function fbcDe(fbclid: string | null, primeiraVisitaMs: number): string | null {
  return fbclid && ID_CLIQUE.test(fbclid) && fbclid.length <= 500 ? `fb.1.${Math.floor(primeiraVisitaMs)}.${fbclid}` : null;
}

export function montarEventoLeadSite(d: DadosLeadSite): Record<string, unknown> {
  const userData: Record<string, string> = {};
  if (d.ip && d.ip !== "desconhecido") userData.client_ip_address = d.ip;
  if (d.userAgent) userData.client_user_agent = d.userAgent.slice(0, 500);
  const fbc = fbcDe(d.fbclid, d.primeiraVisitaMs);
  if (fbc) userData.fbc = fbc;
  if (d.fbp) userData.fbp = d.fbp;
  const evento: Record<string, unknown> = {
    event_name: "Lead",
    event_time: d.eventTime,
    event_id: d.eventId,
    action_source: "website",
    user_data: userData,
  };
  if (d.sourceUrl) evento.event_source_url = d.sourceUrl;
  const corpo: Record<string, unknown> = { data: [evento] };
  if (d.testCode && /^TEST[0-9A-Za-z]{1,20}$/.test(d.testCode)) corpo.test_event_code = d.testCode;
  return corpo;
}

/** URL da página pública sem query string (UTMs e clids não vão para a Meta pela URL). */
export function urlDaPagina(origemCrm: string | null, slug: string): string | null {
  if (!origemCrm || !/^https:\/\/[A-Za-z0-9.-]+(:[0-9]{2,5})?$/.test(origemCrm) || !SLUG.test(slug)) return null;
  return `${origemCrm}/f/${slug}`;
}

const PLANILHA = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,200}\/exec$/;
export function planilhaPermitida(url: string | null | undefined): boolean {
  if (!url || !PLANILHA.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "script.google.com" && !u.port && !u.username && !u.password && !u.search;
  } catch {
    return false;
  }
}

export interface LinhaPlanilha {
  data: string;
  formulario: string;
  status: string;
  nome: string;
  telefone: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content: string;
}

export function linhaPlanilha(r: {
  criado_em?: string; slug?: string; status?: string; nome?: string | null; telefone?: string | null;
  utm?: Record<string, string | null>;
}): LinhaPlanilha {
  // Planilha também é superfície de "CSV injection": neutraliza fórmula no começo da célula.
  const cel = (v: unknown) => {
    const t = typeof v === "string" ? v.slice(0, 150) : "";
    return /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
  };
  return {
    data: cel(r.criado_em), formulario: cel(r.slug), status: cel(r.status), nome: cel(r.nome), telefone: cel(r.telefone),
    utm_source: cel(r.utm?.source), utm_medium: cel(r.utm?.medium), utm_campaign: cel(r.utm?.campaign), utm_content: cel(r.utm?.content),
  };
}

/** Entrega para o Apps Script. 2xx ou 3xx = entregue (o 302 do Google não é seguido). */
export async function enviarPlanilha(url: string, linha: LinhaPlanilha, prazoMs: number): Promise<boolean> {
  if (!planilhaPermitida(url)) throw new Error("destino_nao_permitido");
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(linha),
    redirect: "manual",
    signal: AbortSignal.timeout(Math.max(1, Math.round(prazoMs))),
  });
  await r.body?.cancel().catch(() => {});
  return r.status >= 200 && r.status < 400;
}

export function linkWhatsapp(numero: string | null, modelo: string, nome: string | null, ref: string | null): string | null {
  const n = (numero ?? "").replace(/\D/g, "");
  if (!/^55[1-9][0-9]9?[0-9]{8}$/.test(n)) return null;
  const primeiro = (nome ?? "").trim().split(/\s+/)[0]?.slice(0, 60) ?? "";
  const texto = modelo.replaceAll("{nome}", primeiro).replaceAll("{ref}", ref ?? "").slice(0, 500);
  return `https://wa.me/${n}?text=${encodeURIComponent(texto)}`;
}
