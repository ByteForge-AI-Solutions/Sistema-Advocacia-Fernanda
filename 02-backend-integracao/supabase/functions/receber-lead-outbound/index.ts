/**
 * DIAS & FERNANDES | Lead da Prospecção Outbound (Motor Outbound WhatsApp) | v22
 *
 * O Motor Outbound faz um POST aqui, UMA vez por lead, quando um lead prospectado responde no WhatsApp
 * (campanha com handoff_automatico). A ficha nasce sem responsável na fila da equipe, com o selo
 * "Prospecção Outbound", e a resposta fica no histórico (RPC crm_outbound_receber_lead, migração v22).
 * O atendimento receptivo (bot n8n, dfu_*, conversas_memoria) não é tocado.
 *
 *   supabase secrets set OUTBOUND_WEBHOOK_TOKEN=$(openssl rand -hex 32)
 *   supabase functions deploy receber-lead-outbound --no-verify-jwt
 *
 * No /admin do Motor, cadastre a URL https://<PROJECT_REF>.supabase.co/functions/v1/receber-lead-outbound
 * e o MESMO token (vai no cabeçalho x-outbound-webhook-token).
 * Secrets: OUTBOUND_WEBHOOK_TOKEN (obrigatório, 32+ caracteres: sem ele, ou mais curto, a função recusa
 * tudo, como os demais webhooks desde a v21) e OUTBOUND_AREA_PADRAO (opcional; padrão "tributario").
 *
 * v23: o aviso traz também lead_id, origem, resumo_qualificacao e o histórico completo da conversa
 * (agente de IA "Cláudia"); a RPC grava a conversa em crm_outbound_mensagens e o resumo em
 * crm_outbound_leads (migração 20261210_v23_outbound_historico_ia.sql).
 *
 * v24: se o lead traz o tipo de caso da campanha (o CRM o põe em cada lead na importação), a ficha recebe
 * o selo na fila (crm_outbound_tipo_caso_definir; falha aqui não derruba o aviso: a ficha já foi gravada).
 *
 * Respostas: 200 = gravado (o Motor marca enviado_crm); 4xx/5xx = o Motor desfaz a marca e o lead pode
 * ser reenviado pelo próprio Motor ("reenviar_crm").
 */
import { bloqueado, ipDe, registrarFalha } from "../_shared/limite-falhas.ts";
import { corpoGrandeDemais, lerCorpoLimitado } from "../_shared/rede-segura.ts";
import { areaPadraoDe, validarPayload } from "./payload.ts";

// v23: o aviso traz a conversa inteira (até 300 mensagens de até 4.096 caracteres).
const MAX_PEDIDO = 2 * 1024 * 1024;
const MIN_TOKEN = 32;

function env(chave: string): string {
  return Deno.env.get(chave)?.trim() || "";
}
function fixedTimeEquals(a: string, b: string): boolean {
  if (!a || !b || b.length < MIN_TOKEN || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
function responder(status: number, corpo: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra },
  });
}

async function rpc(fn: string, corpo: Record<string, unknown>): Promise<unknown> {
  const url = env("SUPABASE_URL");
  const chave = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url.startsWith("https://") || !chave) throw new Error("backend_config_incomplete");
  const r = await fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "content-type": "application/json" },
    body: JSON.stringify(corpo),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`db_http_${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return responder(405, { erro: "Método não permitido." });
  const token = env("OUTBOUND_WEBHOOK_TOKEN");
  // Sem token forte configurado, a função fica fechada: o webhook cria fichas com a chave de servidor.
  if (token.length < MIN_TOKEN) return responder(503, { erro: "Webhook não configurado." });
  if (corpoGrandeDemais(req, MAX_PEDIDO)) return responder(413, { erro: "Pedido grande demais." });
  const ip = ipDe(req);
  // Token conferido ANTES do limite por IP: o Motor legítimo nunca é barrado por IP forjado.
  if (!fixedTimeEquals(req.headers.get("x-outbound-webhook-token") ?? "", token)) {
    registrarFalha(ip);
    return bloqueado(ip) ? responder(429, { erro: "Muitas tentativas." }, { "retry-after": "60" }) : responder(401, { erro: "Token inválido." });
  }

  let corpo: unknown;
  try {
    corpo = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(new Response(req.body), MAX_PEDIDO)));
  } catch {
    return responder(400, { erro: "JSON inválido." });
  }
  const v = validarPayload(corpo, areaPadraoDe(env("OUTBOUND_AREA_PADRAO")));
  if (!v.ok) return responder(422, { erro: v.erro });

  try {
    const r = (await rpc("crm_outbound_receber_lead", { p_lead: v.lead, p_area: v.area })) as
      | { ok: true; nova: boolean; ficha_id?: string }
      | { ok: false; motivo: string }
      | null;
    if (r?.ok) {
      if (v.tipoCaso && r.ficha_id) await rpc("crm_outbound_tipo_caso_definir", { p_ficha: r.ficha_id, p_tipo: v.tipoCaso }).catch(() => null);
      return responder(200, { ok: true, nova: r.nova });
    }
    const motivo = r && !r.ok ? r.motivo : "sem_resposta";
    if (motivo === "limite") return responder(429, { erro: "Limite de leads por hora atingido." }, { "retry-after": "600" });
    if (motivo === "telefone_invalido") return responder(422, { erro: "telefone inválido" });
    return responder(500, { erro: "Configuração inválida no CRM." });
  } catch {
    return responder(503, { erro: "Não foi possível gravar agora." });
  }
});
