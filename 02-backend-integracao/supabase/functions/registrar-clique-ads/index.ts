/**
 * DIAS & FERNANDES | Registro de clique de anúncio (landing page → WhatsApp) | v13
 *
 * A landing page do Google Ads chama este endpoint ANTES de abrir o WhatsApp:
 *   POST { gclid, utm_source?, utm_medium?, utm_campaign?, utm_content? }
 *   → 200 { ref: "AB2CD3", mensagem: "[Ref: AB2CD3]", expiraEm }
 * A landing põe a "mensagem" no texto pré-preenchido do wa.me. Quando o cliente envia, o
 * meta-webhook acha o código e liga o gclid/UTMs ao telefone (crm_ads_registrar_contato).
 * Se este endpoint falhar, a landing deve abrir o WhatsApp mesmo assim (o lead entra sem origem).
 *
 * Público (sem JWT): supabase functions deploy registrar-clique-ads --no-verify-jwt
 *
 * Proteções:
 *  - CORS e Origin só das landing pages em LANDING_ORIGENS (sem a lista: 503, nada é gravado);
 *  - corpo estrito (validarClique) e de no máximo 2 KB;
 *  - pedido inválido conta falha por IP (403/400 → 429 depois de 20);
 *  - endpoint sem autenticação: o limite por IP vale também para pedidos válidos (10 por minuto),
 *    e o mapa em memória tem teto de entradas;
 *  - nada de dado pessoal: só gclid e UTMs, que expiram em 24 h. Sem log do corpo.
 */
import { gerarRefCode, validarClique } from "../_shared/atribuicao.ts";
import { bloqueado, ipDe, registrarFalha } from "../_shared/limite-falhas.ts";
import { corpoGrandeDemais, lerCorpoLimitado } from "../_shared/rede-segura.ts";

const MAX_CORPO = 2_048;
const REGISTROS_POR_MINUTO = 10;
const MAX_IPS = 10_000;

function env(chave: string): string {
  return Deno.env.get(chave)?.trim() || "";
}

function origensPermitidas(): string[] {
  return env("LANDING_ORIGENS").split(",").map((o) => o.trim().replace(/\/$/, "")).filter((o) => o.startsWith("https://"));
}
function cabecalhos(req: Request): Record<string, string> {
  const origem = req.headers.get("origin") ?? "";
  const base: Record<string, string> = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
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

/** Registros válidos por IP (janela de 1 minuto). Devolve os segundos de espera (0 = liberado). */
const registros = new Map<string, number[]>();
function esperaDoIp(ip: string, agora = Date.now()): number {
  const recentes = (registros.get(ip) ?? []).filter((t) => agora - t < 60_000);
  if (recentes.length >= REGISTROS_POR_MINUTO) {
    registros.set(ip, recentes);
    return Math.max(1, Math.ceil((recentes[0] + 60_000 - agora) / 1_000));
  }
  recentes.push(agora);
  registros.delete(ip);
  registros.set(ip, recentes);
  if (registros.size > MAX_IPS) {
    for (const k of registros.keys()) {
      if (registros.size <= MAX_IPS) break;
      registros.delete(k);
    }
  }
  return 0;
}

async function criarPonte(ref: string, d: Record<string, string | null>): Promise<boolean> {
  const url = env("SUPABASE_URL");
  const chave = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url.startsWith("https://") || !chave) throw new Error("backend_config_incomplete");
  const r = await fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/crm_ads_criar_ponte`, {
    method: "POST",
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "content-type": "application/json" },
    body: JSON.stringify({
      p_ref: ref, p_gclid: d.gclid, p_utm_source: d.utm_source, p_utm_medium: d.utm_medium,
      p_utm_campaign: d.utm_campaign, p_utm_content: d.utm_content,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(6_000),
  });
  if (!r.ok) throw new Error(`db_http_${r.status}`);
  return (await r.json()) === true;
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
  if (origensPermitidas().length === 0) return responder(req, 503, { erro: "Serviço não configurado." });
  if (!origemOk) return recusar(403, "Origem não permitida.");
  if (corpoGrandeDemais(req, MAX_CORPO)) return recusar(413, "Pedido grande demais.");

  let corpo: unknown;
  try {
    corpo = JSON.parse(new TextDecoder().decode(await lerCorpoLimitado(new Response(req.body), MAX_CORPO)));
  } catch {
    return recusar(400, "JSON inválido.");
  }
  const v = validarClique(corpo);
  if ("erro" in v) return recusar(400, v.erro);

  const espera = esperaDoIp(ip);
  if (espera) return responder(req, 429, { erro: "Muitos registros. Aguarde.", aguardeSegundos: espera }, { "retry-after": String(espera) });

  try {
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      const ref = gerarRefCode();
      if (await criarPonte(ref, { ...v.dados })) {
        return responder(req, 200, { ref, mensagem: `[Ref: ${ref}]`, expiraEm: new Date(Date.now() + 86_400_000).toISOString() });
      }
    }
    return responder(req, 503, { erro: "Tente de novo." });
  } catch {
    return responder(req, 503, { erro: "Serviço indisponível." });
  }
});
