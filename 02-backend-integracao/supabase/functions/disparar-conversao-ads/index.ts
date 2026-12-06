/**
 * DIAS & FERNANDES | Disparo de conversões offline (Meta CAPI + Google Ads) | v13
 *
 * Esvazia a fila crm_conversoes_ads: lead qualificado e contrato fechado de quem veio de anúncio.
 *   POST { acao: "processar" }  → envia até 50 eventos (orçamento de 40 s) e devolve contagens.
 *   POST { acao: "status" }     → quais integrações estão prontas e QUAIS secrets faltam (só os
 *                                 nomes; nenhum valor de segredo sai daqui).
 *
 * Quem chama (autenticação ANTES de qualquer limite por IP):
 *   - agendador (pg_cron/n8n) com o cabeçalho x-disparo-token = ADS_DISPARO_TOKEN;
 *   - o CRM com o JWT de um sócio ou marketing_digital (cargo conferido no banco).
 * Implante sem o verify_jwt do gateway (a função confere sozinha):
 *   supabase functions deploy disparar-conversao-ads --no-verify-jwt
 *
 * Secrets: ADS_DISPARO_TOKEN (32+ caracteres; mais curto, o agendador é recusado); META_CAPI_ACCESS_TOKEN (+ META_GRAPH_VERSION, META_TEST_EVENT_CODE
 * opcionais); GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET,
 * GOOGLE_ADS_REFRESH_TOKEN, GOOGLE_ADS_API_VERSION (+ GOOGLE_ADS_LOGIN_CUSTOMER_ID opcional).
 * Plataforma sem secret ou desligada na tela: o evento vira 'ignorado_sem_configuracao' e pode
 * ser reprocessado depois pelo CRM.
 *
 * Nada de dado pessoal no que é enviado (ver ads.ts) nem em log; erro gravado é só um código.
 */
import { bloqueado, ipDe, registrarFalha } from "../_shared/limite-falhas.ts";
import { corpoGrandeDemais, lerCorpoLimitado } from "../_shared/rede-segura.ts";
import {
  VERSAO_GOOGLE_ADS,
  VERSAO_GRAPH,
  acaoGoogle,
  buscarAds,
  idadeEmDias,
  montarConversaoGoogle,
  montarEventoMeta,
  resultadoHttp,
  type ConfigAds,
  type ConversaoFila,
  type Resultado,
} from "./ads.ts";

const ORCAMENTO_MS = 40_000;
const LOTE = 50;
const MAX_PEDIDO = 1_024;
const CHAMADAS_POR_MINUTO = 6;
const MAX_RESPOSTA = 64_000;
const CARGOS_PERMITIDOS = new Set(["socio", "marketing_digital"]);
const SECRETS_META = ["META_CAPI_ACCESS_TOKEN"];
const SECRETS_GOOGLE = ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET",
  "GOOGLE_ADS_REFRESH_TOKEN", "GOOGLE_ADS_API_VERSION"];

function env(chave: string): string {
  return Deno.env.get(chave)?.trim() || "";
}
/** v21: token interno curto não vale (configuração fraca = agendador recusado). Gere com `openssl rand -hex 32`. */
const MIN_TOKEN = 32;
function fixedTimeEquals(a: string, b: string): boolean {
  if (!a || !b || b.length < MIN_TOKEN || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
const tempoRestante = (prazo: number, teto: number) => Math.max(1_000, Math.round(Math.min(teto, prazo - Date.now())));

// ---------------------------------------------------------------- CORS (só o CRM)

function origensPermitidas(): string[] {
  const lista = env("CRM_ORIGENS") || "http://localhost:3000";
  return lista.split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
}
function cabecalhosCors(req: Request): Record<string, string> {
  const origem = req.headers.get("origin") ?? "";
  const base: Record<string, string> = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Expose-Headers": "retry-after",
    "Access-Control-Max-Age": "600",
  };
  if (origensPermitidas().includes(origem)) base["Access-Control-Allow-Origin"] = origem;
  return base;
}
function responder(req: Request, status: number, corpo: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { ...cabecalhosCors(req), "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "x-content-type-options": "nosniff", ...extra },
  });
}

// ---------------------------------------------------------------- banco (service_role)

async function db(caminho: string, corpo?: unknown): Promise<unknown> {
  const url = env("SUPABASE_URL");
  const chave = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url.startsWith("https://") || !chave) throw new Error("backend_config_incomplete");
  const r = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${caminho}`, {
    method: corpo === undefined ? "GET" : "POST",
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "content-type": "application/json" },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`db_http_${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

async function lerConfig(): Promise<ConfigAds | null> {
  const linhas = (await db("crm_integracoes_ads?select=meta_pixel_id,meta_waba_id,meta_ativo,google_customer_id," +
    "google_conversion_action_id,google_conversion_action_lead_id,google_ativo,enviar_valor&id=eq.true")) as ConfigAds[] | null;
  return linhas?.[0] ?? null;
}

const concluir = (id: string, resultado: Resultado, erro: string | null) =>
  db("rpc/crm_conversoes_concluir", { p_id: id, p_resultado: resultado, p_erro: erro });

// ---------------------------------------------------------------- quem está chamando

interface Usuario {
  id: string;
  cargo: string;
}
async function identificar(jwt: string): Promise<Usuario | null> {
  const url = env("SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY");
  if (!url.startsWith("https://") || !anon) throw new Error("backend_config_incomplete");
  const rpc = (fn: string) =>
    fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: anon, Authorization: `Bearer ${jwt}`, "content-type": "application/json" },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
  const [rc, ri] = await Promise.all([rpc("crm_cargo_atual"), rpc("advogado_atual_id")]);
  if (!rc.ok || !ri.ok) return null;
  const cargo = await rc.json().catch(() => null);
  const id = await ri.json().catch(() => null);
  if (typeof cargo !== "string" || typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  return { id, cargo };
}

const chamadas = new Map<string, number[]>();
function esperaDoLimite(usuario: string, agora = Date.now()): number {
  const recentes = (chamadas.get(usuario) ?? []).filter((t) => agora - t < 60_000);
  if (chamadas.size > 1_000) for (const [k, v] of chamadas) if (v.every((t) => agora - t >= 60_000)) chamadas.delete(k);
  if (recentes.length >= CHAMADAS_POR_MINUTO) {
    chamadas.set(usuario, recentes);
    return Math.max(1, Math.ceil((recentes[0] + 60_000 - agora) / 1_000));
  }
  recentes.push(agora);
  chamadas.set(usuario, recentes);
  return 0;
}

// ---------------------------------------------------------------- envio

const faltando = (nomes: string[]) => nomes.filter((n) => !env(n));

async function descartar(r: Response): Promise<void> {
  await r.body?.cancel().catch(() => {});
}

async function enviarMeta(c: ConversaoFila, cfg: ConfigAds, prazo: number): Promise<[Resultado, string | null]> {
  const token = env("META_CAPI_ACCESS_TOKEN");
  if (!cfg.meta_ativo || !cfg.meta_pixel_id || !cfg.meta_waba_id || !token) return ["ignorado_sem_configuracao", "meta_sem_configuracao"];
  if (idadeEmDias(c.criado_em) > 7) return ["erro", "meta_evento_expirado"]; // a CAPI recusa eventos com mais de 7 dias
  const versao = env("META_GRAPH_VERSION") || "v23.0";
  if (!VERSAO_GRAPH.test(versao)) return ["erro", "meta_versao_invalida"];
  try {
    const r = await buscarAds(`https://graph.facebook.com/${versao}/${encodeURIComponent(cfg.meta_pixel_id)}/events`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(montarEventoMeta(c, cfg, env("META_TEST_EVENT_CODE"))),
    }, tempoRestante(prazo, 10_000));
    await descartar(r);
    const res = resultadoHttp(r.status);
    return [res, res === "enviado" ? null : `meta_http_${r.status}`];
  } catch {
    return ["reagendar", "meta_indisponivel"];
  }
}

type TokenGoogle = { ok: string } | { falha: [Resultado, string] };

async function obterTokenGoogle(prazo: number): Promise<TokenGoogle> {
  try {
    const r = await buscarAds("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env("GOOGLE_ADS_CLIENT_ID"), client_secret: env("GOOGLE_ADS_CLIENT_SECRET"),
        refresh_token: env("GOOGLE_ADS_REFRESH_TOKEN"), grant_type: "refresh_token",
      }).toString(),
    }, tempoRestante(prazo, 8_000));
    if (!r.ok) {
      await descartar(r);
      return { falha: [resultadoHttp(r.status), `google_oauth_http_${r.status}`] };
    }
    const j = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(r, MAX_RESPOSTA))) as { access_token?: unknown };
    return typeof j.access_token === "string" ? { ok: j.access_token } : { falha: ["erro", "google_oauth_sem_token"] };
  } catch {
    return { falha: ["reagendar", "google_oauth_indisponivel"] };
  }
}

async function enviarGoogle(c: ConversaoFila, cfg: ConfigAds, prazo: number, token: () => Promise<TokenGoogle>): Promise<[Resultado, string | null]> {
  if (!cfg.google_ativo || !acaoGoogle(c, cfg) || faltando(SECRETS_GOOGLE).length) return ["ignorado_sem_configuracao", "google_sem_configuracao"];
  const versao = env("GOOGLE_ADS_API_VERSION");
  if (!VERSAO_GOOGLE_ADS.test(versao)) return ["ignorado_sem_configuracao", "google_versao_invalida"];
  const t = await token();
  if ("falha" in t) return t.falha;
  const login = env("GOOGLE_ADS_LOGIN_CUSTOMER_ID").replace(/\D/g, "");
  try {
    const r = await buscarAds(`https://googleads.googleapis.com/${versao}/customers/${cfg.google_customer_id}:uploadClickConversions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${t.ok}`,
        "developer-token": env("GOOGLE_ADS_DEVELOPER_TOKEN"),
        "content-type": "application/json",
        ...(/^[0-9]{10}$/.test(login) ? { "login-customer-id": login } : {}),
      },
      body: JSON.stringify(montarConversaoGoogle(c, cfg)),
    }, tempoRestante(prazo, 10_000));
    if (!r.ok) {
      await descartar(r);
      return [resultadoHttp(r.status), `google_http_${r.status}`];
    }
    const j = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(r, MAX_RESPOSTA))) as { partialFailureError?: unknown };
    return j.partialFailureError ? ["erro", "google_falha_parcial"] : ["enviado", null];
  } catch {
    return ["reagendar", "google_indisponivel"];
  }
}

interface Resumo {
  processados: number;
  enviados: number;
  erros: number;
  ignorados: number;
  reagendados: number;
  semConfiguracao: boolean;
}

async function processarFila(): Promise<Resumo> {
  const prazo = Date.now() + ORCAMENTO_MS;
  const resumo: Resumo = { processados: 0, enviados: 0, erros: 0, ignorados: 0, reagendados: 0, semConfiguracao: false };
  const cfg = await lerConfig();
  if (!cfg) {
    resumo.semConfiguracao = true;
    return resumo;
  }
  const lote = ((await db("rpc/crm_conversoes_retirar", { p_limite: LOTE })) ?? []) as ConversaoFila[];
  let tokenGoogle: Promise<TokenGoogle> | null = null; // um token por execução
  const token = () => (tokenGoogle ??= obterTokenGoogle(prazo));
  for (const c of lote) {
    // Sem tempo: o que sobrou volta sozinho para a fila quando a reserva (5 min) expira.
    if (Date.now() > prazo - 2_000) break;
    const [res, erro] = c.plataforma === "meta" ? await enviarMeta(c, cfg, prazo) : await enviarGoogle(c, cfg, prazo, token);
    await concluir(c.id, res, erro);
    resumo.processados++;
    if (res === "enviado") resumo.enviados++;
    else if (res === "erro") resumo.erros++;
    else if (res === "reagendar") resumo.reagendados++;
    else resumo.ignorados++;
  }
  return resumo;
}

async function status(): Promise<Record<string, unknown>> {
  const cfg = await lerConfig();
  return {
    meta: { ativo: !!cfg?.meta_ativo, idsConfigurados: !!(cfg?.meta_pixel_id && cfg?.meta_waba_id), secretsFaltando: faltando(SECRETS_META) },
    google: {
      ativo: !!cfg?.google_ativo,
      idsConfigurados: !!(cfg?.google_customer_id && cfg?.google_conversion_action_id),
      secretsFaltando: faltando(SECRETS_GOOGLE),
    },
    agendadorConfigurado: env("ADS_DISPARO_TOKEN").length >= MIN_TOKEN,
    enviarValor: !!cfg?.enviar_valor,
  };
}

// ---------------------------------------------------------------- entrada

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cabecalhosCors(req) });
  if (req.method !== "POST") return responder(req, 405, { erro: "Método não permitido." });
  if (corpoGrandeDemais(req, MAX_PEDIDO)) return responder(req, 413, { erro: "Pedido grande demais." });
  const ip = ipDe(req);
  // Inválida: conta falha por IP (429 depois de 20). Válida (token ou sessão): nunca barrada pelo IP.
  const recusar = (status: number, erro: string) => {
    registrarFalha(ip);
    return bloqueado(ip)
      ? responder(req, 429, { erro: "Muitas tentativas. Aguarde um minuto.", aguardeSegundos: 60 }, { "retry-after": "60" })
      : responder(req, status, { erro });
  };

  const token = req.headers.get("x-disparo-token") ?? "";
  let usuario: Usuario | null = null;
  if (token) {
    if (!fixedTimeEquals(token, env("ADS_DISPARO_TOKEN"))) return recusar(401, "Token inválido.");
  } else {
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    try {
      usuario = jwt && jwt.length < 8_192 ? await identificar(jwt) : null;
    } catch {
      return responder(req, 503, { erro: "Serviço indisponível." });
    }
    if (!usuario) return recusar(401, "Sessão inválida. Entre de novo no CRM.");
    if (!CARGOS_PERMITIDOS.has(usuario.cargo)) return recusar(403, "Disponível apenas para sócios e marketing digital.");
  }

  let corpo: unknown;
  try {
    corpo = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(new Response(req.body), MAX_PEDIDO)));
  } catch {
    return responder(req, 400, { erro: "JSON inválido." });
  }
  const c = corpo as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || Object.keys(c).some((k) => k !== "acao") || (c.acao !== "processar" && c.acao !== "status")) {
    return responder(req, 400, { erro: 'Use { "acao": "processar" } ou { "acao": "status" }.' });
  }

  if (usuario) {
    const espera = esperaDoLimite(usuario.id);
    if (espera) return responder(req, 429, { erro: `Aguarde ${espera} s.`, aguardeSegundos: espera }, { "retry-after": String(espera) });
  }

  try {
    return responder(req, 200, c.acao === "status" ? await status() : await processarFila());
  } catch {
    // Reservas não concluídas voltam para a fila em 5 min. Sem detalhe interno na resposta.
    return responder(req, 503, { erro: "Não foi possível concluir agora. Tente de novo em alguns minutos." });
  }
});
