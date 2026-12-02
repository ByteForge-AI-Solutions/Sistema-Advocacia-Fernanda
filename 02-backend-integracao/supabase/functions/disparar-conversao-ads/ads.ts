/**
 * Montagem dos eventos e chamada segura às APIs de anúncios (v13). Funções puras/testáveis.
 *
 * O que sai para fora é SÓ: click_id (ctwa_clid ou gclid), event_id (hash), horário do evento,
 * nome do evento e, se a configuração permitir, o valor do contrato. As funções recebem um tipo
 * estreito (ConversaoFila) — não há como passar nome, telefone, relato, área ou mensagem.
 *
 * Anti-SSRF: buscarAds só chama HTTPS em HOSTS_ADS, com redirect "error" e prazo em ms inteiros.
 */

export const HOSTS_ADS = new Set(["graph.facebook.com", "googleads.googleapis.com", "oauth2.googleapis.com"]);

export interface ConversaoFila {
  id: string;
  plataforma: "meta" | "google";
  click_id: string;
  evento: "Lead" | "ContractClosed";
  valor_conversao: number | string | null;
  event_id: string;
  criado_em: string;
}

export interface ConfigAds {
  meta_pixel_id: string | null;
  meta_waba_id: string | null;
  meta_ativo: boolean;
  google_customer_id: string | null;
  google_conversion_action_id: string | null;
  google_conversion_action_lead_id: string | null;
  google_ativo: boolean;
  enviar_valor: boolean;
}

/**
 * Eventos da Conversions API para Business Messaging (WhatsApp). Confira no Gerenciador de
 * Eventos com META_TEST_EVENT_CODE antes de ligar em produção.
 */
export const EVENTO_META: Record<ConversaoFila["evento"], string> = {
  Lead: "QualifiedLead",
  ContractClosed: "Purchase",
};

export const VERSAO_GRAPH = /^v\d{1,2}\.\d$/;
export const VERSAO_GOOGLE_ADS = /^v\d{2}$/;

function valorEnviavel(c: ConversaoFila, cfg: ConfigAds): number | null {
  if (!cfg.enviar_valor || c.valor_conversao === null) return null;
  const v = Number(c.valor_conversao);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
}

export function segundosUnix(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

export function idadeEmDias(iso: string, agora = Date.now()): number {
  return (agora - Date.parse(iso)) / 86_400_000;
}

/** "2026-12-02 14:05:09+00:00" (formato exigido pelo uploadClickConversions). */
export function dataGoogle(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+00:00`;
}

export function montarEventoMeta(c: ConversaoFila, cfg: ConfigAds, codigoTeste = ""): Record<string, unknown> {
  const valor = valorEnviavel(c, cfg);
  const evento: Record<string, unknown> = {
    event_name: EVENTO_META[c.evento],
    event_time: segundosUnix(c.criado_em),
    event_id: c.event_id,
    action_source: "business_messaging",
    messaging_channel: "whatsapp",
    user_data: { whatsapp_business_account_id: cfg.meta_waba_id, ctwa_clid: c.click_id },
  };
  // Purchase exige moeda e valor; sem permissão para enviar o valor, vai 0.
  if (c.evento === "ContractClosed") evento.custom_data = { currency: "BRL", value: valor ?? 0 };
  const corpo: Record<string, unknown> = { data: [evento] };
  if (/^TEST[0-9A-Z]{1,20}$/i.test(codigoTeste)) corpo.test_event_code = codigoTeste;
  return corpo;
}

export function acaoGoogle(c: ConversaoFila, cfg: ConfigAds): string | null {
  const acao = c.evento === "Lead" ? (cfg.google_conversion_action_lead_id ?? cfg.google_conversion_action_id) : cfg.google_conversion_action_id;
  return acao && cfg.google_customer_id ? `customers/${cfg.google_customer_id}/conversionActions/${acao}` : null;
}

export function montarConversaoGoogle(c: ConversaoFila, cfg: ConfigAds): Record<string, unknown> {
  const valor = valorEnviavel(c, cfg);
  const conversao: Record<string, unknown> = {
    gclid: c.click_id,
    conversionAction: acaoGoogle(c, cfg),
    conversionDateTime: dataGoogle(c.criado_em),
    orderId: c.event_id, // deduplicação no Google
  };
  if (valor !== null) {
    conversao.conversionValue = valor;
    conversao.currencyCode = "BRL";
  }
  return { conversions: [conversao], partialFailure: true };
}

export function hostAdsPermitido(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && HOSTS_ADS.has(u.hostname) && !u.username && !u.password && !u.port;
  } catch {
    return false;
  }
}

/** Única porta de saída para as APIs de anúncios. */
export async function buscarAds(url: string, init: RequestInit, prazoMs: number): Promise<Response> {
  if (!hostAdsPermitido(url)) throw new Error("destino_nao_permitido");
  return await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(Math.max(1, Math.round(prazoMs))) });
}

export type Resultado = "enviado" | "erro" | "reagendar" | "ignorado_sem_configuracao";

/** 2xx = enviado; limite/indisponível = tenta depois; o resto é erro definitivo (dado ou credencial). */
export function resultadoHttp(status: number): Resultado {
  if (status >= 200 && status < 300) return "enviado";
  if (status === 408 || status === 429 || status >= 500) return "reagendar";
  return "erro";
}
