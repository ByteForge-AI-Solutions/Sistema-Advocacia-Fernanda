/**
 * DIAS & FERNANDES | Formulários externos de qualificação (/f/[slug]) | v14
 *
 * Chamada pela página pública do CRM, sem login. POST JSON (validarPedidoFormulario):
 *   { acao: "carregar", slug }                         → definição pública (sem pontos nem regras)
 *   { acao: "visita", slug, sessao, origem }           → conta a visita (UTMs, gclid, fbclid)
 *   { acao: "progresso", sessao, etapa }               → abandono etapa a etapa (só a etapa)
 *   { acao: "enviar", sessao, respostas, fbp?, adv? }  → qualifica no banco (crm_form_enviar); se
 *        qualificado: ficha no CRM, CAPI "Lead" (com test_event_code se configurado), Google
 *        Sheets (se ativo) e link do WhatsApp com o código de referência.
 *
 * Link individual (v16): "adv" ou "advogado_slug" no corpo, ou ?adv= na URL da função. O banco só
 *   aceita slug de advogado ou sócio ativo; sem link, vale o advogado padrão do formulário.
 *
 * Qualificação (v18): "qualificacao" { idade, razao_social, cidade, eh_responsavel, numero_processo, ... }
 *   (ou os mesmos campos soltos no corpo) vai para crm_form_enviar(p_qualificacao), que normaliza e grava
 *   idade, status, horário e o bloco legível no resumo. Ficha nova com responsável: resumo do lead no
 *   WhatsApp do advogado (Cloud API; template WHATSAPP_TEMPLATE_FICHA_LEAD com 6 variáveis, senão texto).
 *   Sem o relato do caso. Falha no aviso não muda a resposta ao lead.
 *
 * Público: supabase functions deploy submeter-formulario-campanha --no-verify-jwt
 * Proteções: CORS/Origin só do CRM (CRM_ORIGENS), corpo de até 32 KB, limite por IP e por ação
 * (inclusive para pedidos válidos: o endpoint não tem login), pedido inválido conta falha por IP.
 * Tudo no banco passa por RPCs da service_role; a anon não toca em tabela nenhuma.
 * CAPI e planilha: allowlist de host, prazo inteiro, sem log, sem resposta da plataforma ao cliente.
 * Secrets: CRM_ORIGENS, WHATSAPP_ESCRITORIO (número padrão), META_CAPI_ACCESS_TOKEN (opcional,
 * reserva quando o token não foi gravado pelo CRM) e META_GRAPH_VERSION (opcional).
 * Aviso ao advogado (v18, opcionais): META_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID (os mesmos do aviso de
 * reunião), WHATSAPP_TEMPLATE_FICHA_LEAD, WHATSAPP_TEMPLATE_IDIOMA e CRM_URL (link https do CRM).
 */
import { bloqueado, ipDe, registrarFalha } from "../_shared/limite-falhas.ts";
import { corpoGrandeDemais, lerCorpoLimitado } from "../_shared/rede-segura.ts";
import { enviarPlanilha, linhaPlanilha, linkWhatsapp, montarEventoLeadSite, slugAdvogadoValido, urlDaPagina, validarPedidoFormulario } from "../_shared/formularios.ts";
import { VERSAO_GRAPH, buscarAds } from "../disparar-conversao-ads/ads.ts";
import { type AvisoLead, WHATSAPP, corpoAvisoLead, linkCrm } from "../_shared/ficha-lead.ts";

const MAX_PEDIDO = 32_768;
const LIMITES: Record<string, number> = { carregar: 60, visita: 20, progresso: 120, enviar: 10 };
const MAX_CHAVES = 20_000;

function env(chave: string): string {
  return Deno.env.get(chave)?.trim() || "";
}

function origensPermitidas(): string[] {
  return (env("CRM_ORIGENS") || "http://localhost:3000").split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
}
function cabecalhos(req: Request): Record<string, string> {
  const origem = req.headers.get("origin") ?? "";
  const base: Record<string, string> = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, x-client-info, authorization",
    "Access-Control-Max-Age": "600",
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  if (origensPermitidas().includes(origem)) base["Access-Control-Allow-Origin"] = origem;
  return base;
}
function responder(req: Request, status: number, corpo: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { ...cabecalhos(req), ...extra } });
}

/** Pedidos válidos por IP e ação, em janela de 1 minuto (o endpoint é público). */
const usos = new Map<string, number[]>();
function espera(chave: string, limite: number, agora = Date.now()): number {
  const recentes = (usos.get(chave) ?? []).filter((t) => agora - t < 60_000);
  if (recentes.length >= limite) {
    usos.set(chave, recentes);
    return Math.max(1, Math.ceil((recentes[0] + 60_000 - agora) / 1_000));
  }
  recentes.push(agora);
  usos.delete(chave);
  usos.set(chave, recentes);
  for (const k of usos.keys()) {
    if (usos.size <= MAX_CHAVES) break;
    usos.delete(k);
  }
  return 0;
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

const MOTIVOS: Record<string, string> = {
  resposta_obrigatoria: "Responda a pergunta obrigatória.",
  nome_invalido: "Confira o nome informado.",
  telefone_invalido: "Informe um celular com DDD (WhatsApp).",
  opcao_invalida: "Escolha uma das opções.",
  resposta_longa: "Resposta longa demais.",
  respostas_invalidas: "Respostas inválidas.",
  sessao_invalida: "Sessão expirada. Recarregue a página.",
  formulario_fora_do_ar: "Este formulário não está mais no ar.",
  limite: "Muitos envios agora. Tente de novo em alguns minutos.",
};

interface ResultadoEnvio {
  ok: boolean;
  motivo?: string;
  pergunta?: number;
  status?: string;
  repetido?: boolean;
  ref?: string | null;
  nome?: string | null;
  event_id?: string | null;
  slug?: string;
  criado_em?: string;
  redirecionar?: boolean;
  whatsapp_destino?: string | null;
  mensagem_whatsapp?: string;
  mensagem?: string;
  capi?: { pixel_id: string | null; escopo_token: string; test_event_code: string | null; fbclid: string | null; criado_em: string } | null;
  sheets_url?: string | null;
  utm?: Record<string, string | null>;
  telefone?: string | null;
  status_qualificacao?: string | null;
  notificar?: AvisoLead | null;
}

/** Resumo do lead no WhatsApp do advogado responsável (v18). Sem credencial ou número: não envia. */
async function avisarAdvogado(req: Request, r: ResultadoEnvio): Promise<void> {
  const a = r.notificar;
  const token = env("META_ACCESS_TOKEN");
  const numero = env("WHATSAPP_PHONE_NUMBER_ID");
  const versao = env("META_GRAPH_VERSION") || "v23.0";
  if (!a || !WHATSAPP.test(a.whatsapp ?? "") || !token || !/^[0-9]{5,25}$/.test(numero) || !VERSAO_GRAPH.test(versao)) return;
  const crm = linkCrm(env("CRM_URL").replace(/\/$/, "") || req.headers.get("origin"), a.ficha_id);
  const corpo = corpoAvisoLead(a, { nome: r.nome ?? null, telefone: r.telefone ?? null }, crm,
    env("WHATSAPP_TEMPLATE_FICHA_LEAD") || null, env("WHATSAPP_TEMPLATE_IDIOMA") || "pt_BR");
  const resp = await buscarAds(`https://graph.facebook.com/${versao}/${numero}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(corpo),
  }, 8_000);
  await resp.body?.cancel().catch(() => {});
}

/** CAPI e planilha depois de gravar: falha aqui não muda a resposta ao lead (o lead já está salvo). */
async function integracoes(req: Request, r: ResultadoEnvio, fbp: string | null): Promise<void> {
  const tarefas: Promise<unknown>[] = [];
  if (r.capi?.pixel_id && r.event_id) {
    tarefas.push((async () => {
      const token = ((await rpc("crm_segredo_ler", { p_escopo: r.capi!.escopo_token })) as string | null) || env("META_CAPI_ACCESS_TOKEN");
      const versao = env("META_GRAPH_VERSION") || "v23.0";
      if (!token || !VERSAO_GRAPH.test(versao) || !/^[0-9]{5,20}$/.test(r.capi!.pixel_id!)) return;
      const corpo = montarEventoLeadSite({
        eventId: r.event_id!, eventTime: Math.floor(Date.now() / 1000), sourceUrl: urlDaPagina(req.headers.get("origin"), r.slug ?? ""),
        ip: ipDe(req), userAgent: req.headers.get("user-agent"), fbclid: r.capi!.fbclid, fbp,
        primeiraVisitaMs: Date.parse(r.capi!.criado_em) || Date.now(), testCode: r.capi!.test_event_code,
      });
      const resp = await buscarAds(`https://graph.facebook.com/${versao}/${r.capi!.pixel_id}/events`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(corpo),
      }, 8_000);
      await resp.body?.cancel().catch(() => {});
    })());
  }
  if (r.sheets_url) tarefas.push(enviarPlanilha(r.sheets_url, linhaPlanilha(r), 8_000));
  if (r.notificar) tarefas.push(avisarAdvogado(req, r));
  await Promise.allSettled(tarefas);
}

Deno.serve(async (req: Request) => {
  const ip = ipDe(req);
  const origemOk = origensPermitidas().includes(req.headers.get("origin") ?? "");
  const recusar = (status: number, erro: string) => {
    registrarFalha(ip);
    return bloqueado(ip)
      ? responder(req, 429, { erro: "Muitas tentativas. Aguarde um minuto." }, { "retry-after": "60" })
      : responder(req, status, { erro });
  };
  if (req.method === "OPTIONS") return origemOk ? new Response(null, { status: 204, headers: cabecalhos(req) }) : recusar(403, "Origem não permitida.");
  if (req.method !== "POST") return responder(req, 405, { erro: "Método não permitido." });
  if (!origemOk) return recusar(403, "Origem não permitida.");
  if (corpoGrandeDemais(req, MAX_PEDIDO)) return recusar(413, "Pedido grande demais.");

  let corpo: unknown;
  try {
    corpo = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(new Response(req.body), MAX_PEDIDO)));
  } catch {
    return recusar(400, "Pedido inválido.");
  }
  const p = validarPedidoFormulario(corpo);
  if ("erro" in p) return recusar(400, p.erro);
  // Link individual também pela URL da função (?adv=slug). Formato inválido = pedido inválido.
  const advUrl = new URL(req.url).searchParams.get("adv");
  if (advUrl !== null && !slugAdvogadoValido(advUrl)) return recusar(400, "Link do advogado inválido.");

  const aguarde = espera(`${ip}:${p.acao}`, LIMITES[p.acao]);
  if (aguarde) return responder(req, 429, { erro: "Muitas tentativas. Aguarde.", aguardeSegundos: aguarde }, { "retry-after": String(aguarde) });

  try {
    if (p.acao === "carregar") {
      const def = await rpc("crm_form_publico", { p_slug: p.slug });
      return def ? responder(req, 200, def) : responder(req, 404, { erro: "Formulário não encontrado." });
    }
    if (p.acao === "visita") {
      const ok = await rpc("crm_form_visita", { p_slug: p.slug, p_sessao: p.sessao, p_origem: p.origem });
      return responder(req, 200, { ok: ok === true });
    }
    if (p.acao === "progresso") {
      await rpc("crm_form_progresso", { p_sessao: p.sessao, p_etapa: p.etapa });
      return responder(req, 200, { ok: true });
    }
    // v18: p_qualificacao só quando veio (banco ainda na v16 continua aceitando a chamada de 3 argumentos).
    const args: Record<string, unknown> = { p_sessao: p.sessao, p_respostas: p.respostas, p_advogado_slug: p.adv ?? advUrl };
    if (p.qualificacao) args.p_qualificacao = p.qualificacao;
    const r = (await rpc("crm_form_enviar", args)) as ResultadoEnvio | null;
    if (!r?.ok) {
      return responder(req, r?.motivo === "limite" ? 429 : 400,
        { erro: MOTIVOS[r?.motivo ?? ""] ?? "Não foi possível enviar.", pergunta: r?.pergunta ?? null });
    }
    if (r.status === "qualificado" && !r.repetido) await integracoes(req, r, p.fbp);
    const whatsapp = r.redirecionar
      ? linkWhatsapp(r.whatsapp_destino || env("WHATSAPP_ESCRITORIO"), r.mensagem_whatsapp ?? "Olá! [Ref: {ref}]", r.nome ?? null, r.ref ?? null)
      : null;
    return responder(req, 200, {
      status: r.status, mensagem: r.mensagem ?? "", whatsappUrl: whatsapp,
      // Mesmo event_id da CAPI: o Pixel do navegador usa para a Meta não contar o lead duas vezes.
      eventId: r.status === "qualificado" ? r.event_id : null,
    });
  } catch {
    return responder(req, 503, { erro: "Serviço indisponível. Tente de novo em instantes." });
  }
});
