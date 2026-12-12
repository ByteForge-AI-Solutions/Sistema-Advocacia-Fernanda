/**
 * DIAS & FERNANDES | Agenda para a IA da Prospecção Outbound ("Cláudia", Motor Outbound) | v24
 *
 *   GET  ?area_caso=&advogado_id=&telefone=&dias=&duracao_minutos=&por_dia=  → próximos horários livres
 *   POST { lead_id, telefone, nome, empresa, area_caso, advogado_id, data_hora_inicio, duracao_minutos,
 *          resumo_conversa, dados_extras }                                    → marca a reunião
 *
 * O CRM (Next) expõe as duas como /api/outbound/horarios-disponiveis e /api/outbound/agendar-reuniao e
 * repassa para cá; a chave de servidor fica só aqui. Autenticação: x-outbound-webhook-token =
 * OUTBOUND_WEBHOOK_TOKEN (o MESMO do receber-lead-outbound; 32+ caracteres, senão 503), conferido antes do
 * limite por IP.
 *
 * Mesmo caminho do atendimento receptivo (nada novo para Google nem WhatsApp):
 *   - horários: crm_slot_motivo (grade, almoço, ausência, feriado e agenda; v15), pela RPC crm_outbound_horarios;
 *   - reunião: INSERT em agenda_advogados com a ficha (como o dfu_confirmar do bot), pela RPC
 *     crm_outbound_agendar_reuniao. Os gatilhos de sempre fazem o resto: bloqueio estrito e sobreposição
 *     (23505 → "ocupado"), Google Calendar (agenda_google_fila → worker do n8n, só para quem ligou a conta)
 *     e aviso no WhatsApp do advogado (crm_notificacoes_reuniao → notificar-reuniao-advogado).
 *   - depois de marcar, acorda os dois workers (melhor esforço: o cron de cada um processa de qualquer jeito).
 *
 * Fuso: tudo o que sai vai no horário de Brasília (-03:00), o mesmo da grade; horário sem fuso que entra é de
 * Brasília. Horário com fuso explícito vale pelo instante (sem conversão dupla).
 *
 *   supabase functions deploy outbound-agenda --no-verify-jwt
 * Secrets: OUTBOUND_WEBHOOK_TOKEN (obrigatório), OUTBOUND_AREA_PADRAO (opcional), NOTIFICACOES_TOKEN,
 * N8N_GOOGLE_SYNC_URL + N8N_WEBHOOK_SECRET (opcionais, só para acordar os workers na hora).
 */
import { bloqueado, ipDe, registrarFalha } from "../_shared/limite-falhas.ts";
import { corpoGrandeDemais, lerCorpoLimitado } from "../_shared/rede-segura.ts";
import { areaPadraoDe } from "../receber-lead-outbound/payload.ts";
import { agruparPorDia, formatarSlot, FUSO, respostaDeMotivo, validarAgendamento, validarConsulta } from "./regras.ts";

const MAX_PEDIDO = 64 * 1024;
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
function baseSupabase(): string {
  const url = env("SUPABASE_URL");
  if (!url.startsWith("https://") || !env("SUPABASE_SERVICE_ROLE_KEY")) throw new Error("backend_config_incomplete");
  return url.replace(/\/$/, "");
}

async function rpc(fn: string, corpo: Record<string, unknown>, ms = 15_000): Promise<Record<string, unknown> | null> {
  const chave = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${baseSupabase()}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "content-type": "application/json" },
    body: JSON.stringify(corpo),
    redirect: "error",
    signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) throw new Error(`db_http_${r.status}`);
  const t = await r.text();
  return t ? (JSON.parse(t) as Record<string, unknown>) : null;
}

/** Acorda os workers que já existem (aviso de reunião e Google Calendar). Falha aqui não desfaz a reunião. */
async function acordarWorkers(google: boolean): Promise<void> {
  const tarefas: Promise<unknown>[] = [];
  const tokenAviso = env("NOTIFICACOES_TOKEN");
  if (tokenAviso.length >= MIN_TOKEN) {
    tarefas.push(fetch(`${baseSupabase()}/functions/v1/notificar-reuniao-advogado`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-notificacao-token": tokenAviso },
      body: JSON.stringify({ acao: "processar" }),
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    }));
  }
  if (google && env("N8N_GOOGLE_SYNC_URL").startsWith("https://") && env("N8N_WEBHOOK_SECRET")) {
    tarefas.push(fetch(env("N8N_GOOGLE_SYNC_URL"), {
      method: "POST",
      headers: { "content-type": "application/json", "X-DFU-Internal-Secret": env("N8N_WEBHOOK_SECRET") },
      body: JSON.stringify({ origem: "outbound-agenda" }),
      redirect: "error", // o segredo interno não segue para outro endereço
      signal: AbortSignal.timeout(4_500),
    }));
  }
  await Promise.allSettled(tarefas);
}

async function horarios(req: Request): Promise<Response> {
  const v = validarConsulta(new URL(req.url).searchParams);
  if (!v.ok) return responder(422, { ok: false, motivo: "parametro_invalido", mensagem: v.erro });
  const r = await rpc("crm_outbound_horarios", { ...v.args });
  if (!r?.ok) {
    const m = respostaDeMotivo(r);
    return responder(m.status, m.corpo);
  }
  const slots = (Array.isArray(r.slots) ? r.slots : [])
    .filter((s): s is { inicio: string; fim: string } => typeof s?.inicio === "string" && typeof s?.fim === "string")
    .map((s) => formatarSlot(s.inicio, s.fim));
  return responder(200, {
    ok: true,
    fuso: FUSO,
    advogado_id: r.advogado_id ?? null,
    advogado_nome: r.advogado_nome ?? null,
    area: r.area ?? null,
    tipo_caso: r.tipo_caso ?? null,
    total: slots.length,
    horarios: slots,
    dias: agruparPorDia(slots),
    instrucao: slots.length
      ? "Ofereça ao lead de 2 a 3 opções (campo exibicao) e envie o escolhido em data_hora_inicio (campo inicio)."
      : "Sem horário livre nos próximos dias: avise que a equipe vai entrar em contato para combinar.",
  });
}

async function agendar(req: Request): Promise<Response> {
  if (corpoGrandeDemais(req, MAX_PEDIDO)) return responder(413, { ok: false, mensagem: "Pedido grande demais." });
  let corpo: unknown;
  try {
    corpo = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(new Response(req.body), MAX_PEDIDO)));
  } catch {
    return responder(400, { ok: false, motivo: "json_invalido", mensagem: "JSON inválido." });
  }
  const v = validarAgendamento(corpo);
  if (!v.ok) return responder(422, { ok: false, motivo: "parametro_invalido", mensagem: v.erro });
  const r = await rpc("crm_outbound_agendar_reuniao", { p: v.pedido, p_area_padrao: areaPadraoDe(env("OUTBOUND_AREA_PADRAO")) });
  if (!r?.ok) {
    const m = respostaDeMotivo(r);
    return responder(m.status, m.corpo, m.status === 429 ? { "retry-after": "600" } : {});
  }
  if (!r.duplicado) await acordarWorkers(r.google_calendar === "na_fila");
  const slot = typeof r.inicio === "string" && typeof r.fim === "string" ? formatarSlot(r.inicio, r.fim) : null;
  return responder(r.duplicado ? 200 : 201, {
    ok: true,
    duplicado: r.duplicado === true,
    nova_ficha: r.nova_ficha === true,
    ficha_id: r.ficha_id ?? null,
    agenda_id: r.agenda_id ?? null,
    advogado_id: r.advogado_id ?? null,
    advogado_nome: r.advogado_nome ?? null,
    fuso: FUSO,
    inicio: slot?.inicio ?? null,
    fim: slot?.fim ?? null,
    exibicao: slot?.exibicao ?? null,
    area: r.area ?? null,
    tipo_caso: r.tipo_caso ?? null,
    link_reuniao: r.link_reuniao ?? null,
    aviso_whatsapp: r.aviso_whatsapp ?? null,
    google_calendar: r.google_calendar ?? null,
  });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "GET" && req.method !== "POST") return responder(405, { ok: false, mensagem: "Método não permitido." });
  const token = env("OUTBOUND_WEBHOOK_TOKEN");
  // Sem token forte, a função fica fechada: ela marca reuniões e cria fichas com a chave de servidor.
  if (token.length < MIN_TOKEN) return responder(503, { ok: false, mensagem: "Integração não configurada." });
  const ip = ipDe(req);
  // Token conferido ANTES do limite por IP: o Motor legítimo nunca é barrado por IP forjado.
  if (!fixedTimeEquals(req.headers.get("x-outbound-webhook-token") ?? "", token)) {
    registrarFalha(ip);
    return bloqueado(ip) ? responder(429, { ok: false, mensagem: "Muitas tentativas." }, { "retry-after": "60" }) : responder(401, { ok: false, mensagem: "Token inválido." });
  }
  try {
    return req.method === "GET" ? await horarios(req) : await agendar(req);
  } catch {
    return responder(503, { ok: false, motivo: "indisponivel_temporario", mensagem: "Não foi possível consultar a agenda agora." });
  }
});
