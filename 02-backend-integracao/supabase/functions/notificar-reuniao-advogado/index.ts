/**
 * DIAS & FERNANDES | Aviso de reunião no WhatsApp pessoal do advogado | v15
 *
 * Esvazia a fila crm_notificacoes_reuniao (alimentada por gatilho a cada reunião marcada,
 * confirmada ou remarcada, no CRM ou pelo bot). Chamada pelo agendador (pg_cron/n8n) a cada
 * minuto: POST { "acao": "processar" } com o cabeçalho x-notificacao-token.
 *   supabase functions deploy notificar-reuniao-advogado --no-verify-jwt
 *
 * Envio pela WhatsApp Cloud API (graph.facebook.com). Mensagem iniciada pela empresa fora da
 * janela de 24 h exige TEMPLATE aprovado: configure WHATSAPP_TEMPLATE_AVISO_REUNIAO (5 variáveis,
 * ver mensagem.ts). Sem template, vai como texto (só entrega se o advogado falou com o número do
 * escritório nas últimas 24 h).
 * Secrets: NOTIFICACOES_TOKEN (32+ caracteres; mais curto, a função recusa tudo), META_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, META_GRAPH_VERSION
 * (opcional), WHATSAPP_TEMPLATE_AVISO_REUNIAO e WHATSAPP_TEMPLATE_IDIOMA (opcionais).
 * Falha de envio nunca afeta a reunião (já gravada); erro gravado é só um código.
 */
import { bloqueado, ipDe, registrarFalha } from "../_shared/limite-falhas.ts";
import { corpoGrandeDemais, lerCorpoLimitado } from "../_shared/rede-segura.ts";
import { VERSAO_GRAPH, buscarAds, resultadoHttp } from "../disparar-conversao-ads/ads.ts";
import { corpoWhatsapp, type DadosAviso } from "./mensagem.ts";

const ORCAMENTO_MS = 40_000;
const LOTE = 20;
const MAX_PEDIDO = 1_024;

function env(chave: string): string {
  return Deno.env.get(chave)?.trim() || "";
}
/** v21: token curto não vale (configuração fraca = função fechada). Gere com `openssl rand -hex 32`. */
const MIN_TOKEN = 32;
function fixedTimeEquals(a: string, b: string): boolean {
  if (!a || !b || b.length < MIN_TOKEN || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
function responder(status: number, corpo: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corpo), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra },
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

interface Aviso extends DadosAviso {
  id: string;
  whatsapp: string | null;
  agenda_ativa: boolean;
}

type Resultado = "enviado" | "erro" | "reagendar" | "sem_whatsapp_configurado";

async function enviar(a: Aviso, prazo: number): Promise<[Resultado, string | null]> {
  if (!a.agenda_ativa) return ["erro", "reuniao_alterada"];
  if (!a.whatsapp || !/^55[1-9][0-9]9?[0-9]{8}$/.test(a.whatsapp)) return ["sem_whatsapp_configurado", null];
  const token = env("META_ACCESS_TOKEN");
  const numero = env("WHATSAPP_PHONE_NUMBER_ID");
  const versao = env("META_GRAPH_VERSION") || "v23.0";
  if (!token || !/^[0-9]{5,25}$/.test(numero) || !VERSAO_GRAPH.test(versao)) return ["erro", "whatsapp_api_sem_configuracao"];
  try {
    const r = await buscarAds(`https://graph.facebook.com/${versao}/${numero}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(corpoWhatsapp(a.whatsapp, a, env("WHATSAPP_TEMPLATE_AVISO_REUNIAO") || null, env("WHATSAPP_TEMPLATE_IDIOMA") || "pt_BR")),
    }, Math.max(1_000, Math.min(10_000, prazo - Date.now())));
    await r.body?.cancel().catch(() => {});
    const res = resultadoHttp(r.status);
    return [res, res === "enviado" ? null : `whatsapp_http_${r.status}`];
  } catch {
    return ["reagendar", "whatsapp_indisponivel"];
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return responder(405, { erro: "Método não permitido." });
  if (corpoGrandeDemais(req, MAX_PEDIDO)) return responder(413, { erro: "Pedido grande demais." });
  const ip = ipDe(req);
  // Token conferido ANTES do limite por IP: o agendador legítimo nunca é barrado por IP forjado.
  if (!fixedTimeEquals(req.headers.get("x-notificacao-token") ?? "", env("NOTIFICACOES_TOKEN"))) {
    registrarFalha(ip);
    return bloqueado(ip) ? responder(429, { erro: "Muitas tentativas." }, { "retry-after": "60" }) : responder(401, { erro: "Token inválido." });
  }
  let corpo: unknown;
  try {
    corpo = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(new Response(req.body), MAX_PEDIDO)));
  } catch {
    return responder(400, { erro: "JSON inválido." });
  }
  const c = corpo as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || Object.keys(c).some((k) => k !== "acao") || c.acao !== "processar") {
    return responder(400, { erro: 'Use { "acao": "processar" }.' });
  }
  const prazo = Date.now() + ORCAMENTO_MS;
  const resumo = { processados: 0, enviados: 0, erros: 0, semWhatsapp: 0, reagendados: 0 };
  try {
    const lote = ((await rpc("crm_notificacoes_retirar", { p_limite: LOTE })) ?? []) as Aviso[];
    for (const a of lote) {
      if (Date.now() > prazo - 2_000) break; // o resto volta sozinho quando a reserva (5 min) expira
      const [res, erro] = await enviar(a, prazo);
      await rpc("crm_notificacoes_concluir", { p_id: a.id, p_resultado: res, p_erro: erro });
      resumo.processados++;
      if (res === "enviado") resumo.enviados++;
      else if (res === "erro") resumo.erros++;
      else if (res === "reagendar") resumo.reagendados++;
      else resumo.semWhatsapp++;
    }
    return responder(200, resumo);
  } catch {
    return responder(503, { erro: "Não foi possível concluir agora." });
  }
});
