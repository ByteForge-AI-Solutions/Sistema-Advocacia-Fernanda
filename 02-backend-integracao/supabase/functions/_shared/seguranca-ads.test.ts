// Testes de segurança das Edge Functions de marketing (v13), sem rede e sem Deno: o Deno.serve e
// o Deno.env são simulados e o handler real é chamado. Mesmo padrão de seguranca-edge.test.ts
// (cada arquivo roda em processo próprio no node --test). Dados fictícios.
// Uso: node --test 02-backend-integracao/supabase/functions/_shared/seguranca-ads.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { registrarFalha } from "./limite-falhas.ts";

type Handler = (req: Request) => Promise<Response>;
const ENV: Record<string, string> = {
  SUPABASE_URL: "https://projeto-teste.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "chave-servico-ficticia",
  SUPABASE_ANON_KEY: "chave-anon-ficticia",
  META_APP_SECRET: "segredo-meta-ficticio",
  META_VERIFY_TOKEN: "token-verificacao-ficticio",
  CRM_ORIGENS: "https://crm.exemplo.com.br",
  LANDING_ORIGENS: "https://lp.exemplo.com.br",
  ADS_DISPARO_TOKEN: "token-disparo-ficticio-0123456789",
  META_CAPI_ACCESS_TOKEN: "token-capi-ficticio",
  GOOGLE_ADS_DEVELOPER_TOKEN: "dev-token-ficticio",
  GOOGLE_ADS_CLIENT_ID: "cliente-ficticio",
  GOOGLE_ADS_CLIENT_SECRET: "segredo-cliente-ficticio",
  GOOGLE_ADS_REFRESH_TOKEN: "refresh-ficticio",
  GOOGLE_ADS_API_VERSION: "v22",
};
const SEGREDOS = ["chave-servico-ficticia", "token-disparo-ficticio-0123456789", "token-capi-ficticio", "dev-token-ficticio",
  "segredo-cliente-ficticio", "refresh-ficticio"];
const handlers: Handler[] = [];
(globalThis as unknown as { Deno: unknown }).Deno = {
  env: { get: (k: string) => ENV[k] },
  serve: (h: Handler) => {
    handlers.push(h);
  },
};

type Rota = (url: string, init: RequestInit) => Response | undefined;
let rotas: Rota[] = [];
const saidas: { url: string; init: RequestInit }[] = [];
globalThis.fetch = (async (entrada: URL | string | Request, init: RequestInit = {}) => {
  const url = entrada instanceof Request ? entrada.url : String(entrada);
  saidas.push({ url, init });
  for (const r of rotas) {
    const resp = r(url, init);
    if (resp) return resp;
  }
  throw new Error(`fetch inesperado: ${url}`);
}) as typeof fetch;
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
const corpoDe = (s: { init: RequestInit }) => JSON.parse(String(s.init.body ?? "null"));
const hosts = () => [...new Set(saidas.map((s) => new URL(s.url).hostname))].sort();

await import("../meta-webhook/index.ts");
await import("../registrar-clique-ads/index.ts");
await import("../disparar-conversao-ads/index.ts");
const [meta, clique, disparo] = handlers;

// ---------------------------------------------------------------- meta-webhook: captura da origem

async function assinar(corpo: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(ENV.META_APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(corpo)));
  return "sha256=" + Array.from(s, (b) => b.toString(16).padStart(2, "0")).join("");
}
const evento = (mensagem: Record<string, unknown>) => JSON.stringify({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ value: { contacts: [{ profile: { name: "Fulano Cliente" } }], messages: [{ from: "5566999990000", id: "wamid.ads", ...mensagem }] } }] }],
});
const postMeta = async (corpo: string) =>
  meta(new Request("https://edge/meta-webhook", { method: "POST", body: corpo, headers: { "x-hub-signature-256": await assinar(corpo), "cf-connecting-ip": "157.240.1.1" } }));

test("meta-webhook: anúncio CTWA grava a mensagem e DEPOIS registra a origem só com ids (sem texto nem nome)", async () => {
  rotas = [
    (u) => (u.endsWith("/rpc/dfu_receber") ? json(200, { processar_ia: false }) : undefined),
    (u) => (u.endsWith("/rpc/crm_ads_registrar_contato") ? json(200, "registrado") : undefined),
  ];
  saidas.length = 0;
  const r = await postMeta(evento({ type: "text", text: { body: "Olá, recebi uma execução fiscal" },
    referral: { ctwa_clid: "ARAkLk-ctwa_1", source_id: "120210000000001", source_type: "ad", headline: "Dívida com a Receita?" } }));
  assert.equal(r.status, 200);
  assert.deepEqual(saidas.map((s) => s.url.split("/rpc/")[1]), ["dfu_receber", "crm_ads_registrar_contato"]);
  const origem = corpoDe(saidas[1]);
  assert.deepEqual(origem, { p_telefone: "5566999990000", p_ctwa_clid: "ARAkLk-ctwa_1", p_ad_id: "120210000000001",
    p_headline: "Dívida com a Receita?", p_ref_code: null });
  assert.ok(!JSON.stringify(origem).includes("execução") && !JSON.stringify(origem).includes("Fulano"));
  assert.ok(saidas.every((s) => s.init.redirect === "error"));
});

test("meta-webhook: [Ref: XXXXXX] no texto liga o clique do Google; falha da origem não muda o 200", async () => {
  rotas = [
    (u) => (u.endsWith("/rpc/dfu_receber") ? json(200, { processar_ia: false }) : undefined),
    (u) => (u.endsWith("/rpc/crm_ads_registrar_contato") ? json(500, { message: "function does not exist" }) : undefined),
  ];
  saidas.length = 0;
  const r = await postMeta(evento({ id: "wamid.ref", type: "text", text: { body: "Oi! [Ref: AB2CD3]" } }));
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "EVENT_RECEIVED");
  assert.equal(corpoDe(saidas[1]).p_ref_code, "AB2CD3");
  rotas = [(u) => (u.endsWith("/rpc/dfu_receber") ? json(200, { processar_ia: false }) : undefined)];
  saidas.length = 0;
  assert.equal((await postMeta(evento({ id: "wamid.comum", type: "text", text: { body: "Bom dia" } }))).status, 200);
  assert.equal(saidas.length, 1, "mensagem sem anúncio não chama a RPC de origem");
});

// ---------------------------------------------------------------- registrar-clique-ads

const LP = "https://lp.exemplo.com.br";
const postClique = (corpo: unknown, opcoes: { origem?: string; ip?: string; bruto?: string } = {}) =>
  clique(new Request("https://edge/registrar-clique-ads", {
    method: "POST",
    body: opcoes.bruto ?? JSON.stringify(corpo),
    headers: { "content-type": "application/json", origin: opcoes.origem ?? LP, "cf-connecting-ip": opcoes.ip ?? "198.51.100.10" },
  }));

test("registrar-clique-ads: só a landing configurada (CORS/Origin); sem LANDING_ORIGENS não grava nada", async () => {
  rotas = [(u) => (u.endsWith("/rpc/crm_ads_criar_ponte") ? json(200, true) : undefined)];
  saidas.length = 0;
  const fora = await postClique({ gclid: "EAIaIQ-1" }, { origem: "https://site-malicioso.example", ip: "198.51.100.11" });
  assert.equal(fora.status, 403);
  assert.equal(fora.headers.get("access-control-allow-origin"), null);
  const pre = await clique(new Request("https://edge/registrar-clique-ads", { method: "OPTIONS", headers: { origin: LP } }));
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), LP);
  const salvo = ENV.LANDING_ORIGENS;
  ENV.LANDING_ORIGENS = "*";
  assert.equal((await postClique({ gclid: "EAIaIQ-1" }, { origem: "https://qualquer.example", ip: "198.51.100.12" })).status, 503, "curinga não vale");
  ENV.LANDING_ORIGENS = salvo;
  assert.equal(saidas.length, 0);
});

test("registrar-clique-ads: devolve código curto e grava só gclid/UTMs; telefone ou campo extra = 400", async () => {
  rotas = [(u) => (u.endsWith("/rpc/crm_ads_criar_ponte") ? json(200, true) : undefined)];
  saidas.length = 0;
  const r = await postClique({ gclid: "EAIaIQ-gclid_1", utm_source: "google", utm_campaign: "execucao-fiscal" }, { ip: "198.51.100.20" });
  assert.equal(r.status, 200);
  const j = (await r.json()) as { ref: string; mensagem: string };
  assert.match(j.ref, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(j.mensagem, `[Ref: ${j.ref}]`);
  assert.equal(r.headers.get("access-control-allow-origin"), LP);
  assert.deepEqual(corpoDe(saidas[0]), { p_ref: j.ref, p_gclid: "EAIaIQ-gclid_1", p_utm_source: "google", p_utm_medium: null,
    p_utm_campaign: "execucao-fiscal", p_utm_content: null });
  assert.ok(saidas.every((s) => s.init.redirect === "error"));
  assert.equal((await postClique({ gclid: "EAIaIQ", telefone: "5566999990000" }, { ip: "198.51.100.21" })).status, 400);
  assert.equal((await postClique(null, { bruto: "x".repeat(3000), ip: "198.51.100.22" })).status, 400);
});

test("registrar-clique-ads: código repetido sorteia outro; inválidos 400→429; válidos limitados a 10/min por IP", async () => {
  let primeira = true;
  rotas = [(u) => {
    if (!u.endsWith("/rpc/crm_ads_criar_ponte")) return undefined;
    const ok = !primeira;
    primeira = false;
    return json(200, ok);
  }];
  saidas.length = 0;
  assert.equal((await postClique({ gclid: "EAIaIQ-2" }, { ip: "198.51.100.30" })).status, 200);
  assert.equal(saidas.length, 2, "1º código já existia: tenta outro");
  for (let i = 0; i < 20; i++) await postClique({ gclid: "inválido!" }, { ip: "198.51.100.31" });
  assert.equal((await postClique({ gclid: "inválido!" }, { ip: "198.51.100.31" })).status, 429);
  rotas = [(u) => (u.endsWith("/rpc/crm_ads_criar_ponte") ? json(200, true) : undefined)];
  const status: number[] = [];
  for (let i = 0; i < 11; i++) status.push((await postClique({ gclid: `EAIaIQ-${i}` }, { ip: "198.51.100.32" })).status);
  assert.deepEqual(status.slice(0, 10), Array(10).fill(200));
  assert.equal(status[10], 429);
});

// ---------------------------------------------------------------- disparar-conversao-ads

const CFG = {
  meta_pixel_id: "123456789012", meta_waba_id: "987654321098", meta_ativo: true, google_customer_id: "1234567890",
  google_conversion_action_id: "555", google_conversion_action_lead_id: null, google_ativo: true, enviar_valor: false,
};
const agora = new Date().toISOString();
const LOTE = [
  { id: "aaaaaaaa-0000-4000-8000-000000000001", plataforma: "meta", click_id: "ARAkLk-ctwa_1", evento: "Lead", valor_conversao: null,
    event_id: "lead_0123456789abcdef0123456789abcdef", criado_em: agora, nome_cliente: "Fulano Cliente", telefone: "5566999990000" },
  { id: "aaaaaaaa-0000-4000-8000-000000000002", plataforma: "google", click_id: "EAIaIQ-gclid_1", evento: "ContractClosed", valor_conversao: 5000,
    event_id: "contractclosed_0123456789abcdef0123456789abcdef", criado_em: agora, resumo_fatos: "Relato do caso" },
];
let concluidos: { p_id: string; p_resultado: string; p_erro: string | null }[] = [];
function rotasDisparo(opcoes: { cargo?: string | null; id?: string; lote?: unknown[]; meta?: number; google?: number; cfg?: unknown } = {}) {
  concluidos = [];
  rotas = [
    (u) => (u.endsWith("/rpc/crm_cargo_atual") ? json(200, opcoes.cargo ?? null) : undefined),
    (u) => (u.endsWith("/rpc/advogado_atual_id") ? json(200, opcoes.cargo ? (opcoes.id ?? "bbbbbbbb-0000-4000-8000-000000000001") : null) : undefined),
    (u) => (u.includes("/rest/v1/crm_integracoes_ads?") ? json(200, [opcoes.cfg ?? CFG]) : undefined),
    (u) => (u.endsWith("/rpc/crm_conversoes_retirar") ? json(200, opcoes.lote ?? LOTE) : undefined),
    (u, init) => {
      if (!u.endsWith("/rpc/crm_conversoes_concluir")) return undefined;
      concluidos.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    },
    (u) => (u.startsWith("https://graph.facebook.com/") ? json(opcoes.meta ?? 200, { events_received: 1 }) : undefined),
    (u) => (u === "https://oauth2.googleapis.com/token" ? json(200, { access_token: "token-google-temporario" }) : undefined),
    (u) => (u.startsWith("https://googleads.googleapis.com/") ? json(opcoes.google ?? 200, { results: [{}] }) : undefined),
  ];
  saidas.length = 0;
}
const postDisparo = (corpo: unknown, h: Record<string, string> = {}) =>
  disparo(new Request("https://edge/disparar-conversao-ads", {
    method: "POST", body: JSON.stringify(corpo),
    headers: { "content-type": "application/json", origin: ENV.CRM_ORIGENS, "cf-connecting-ip": "203.0.113.90", ...h },
  }));

test("disparo: sem token nem sessão 401; token errado 401→429; token certo passa mesmo com o IP bloqueado", async () => {
  rotasDisparo();
  assert.equal((await postDisparo({ acao: "processar" }, { "cf-connecting-ip": "203.0.113.91" })).status, 401);
  for (let i = 0; i < 21; i++) await postDisparo({ acao: "processar" }, { "x-disparo-token": "errado", "cf-connecting-ip": "203.0.113.92" });
  assert.equal((await postDisparo({ acao: "processar" }, { "x-disparo-token": "errado", "cf-connecting-ip": "203.0.113.92" })).status, 429);
  rotasDisparo();
  const r = await postDisparo({ acao: "processar" }, { "x-disparo-token": ENV.ADS_DISPARO_TOKEN, "cf-connecting-ip": "203.0.113.92" });
  assert.equal(r.status, 200, "agendador legítimo não é barrado pelo IP forjado");
});

test("disparo (v21): ADS_DISPARO_TOKEN curto não autentica o agendador e o status avisa que não está configurado", async () => {
  const salvo = ENV.ADS_DISPARO_TOKEN;
  try {
    for (const fraco of ["123", "token-curto-de-31-caracteres-xx"]) {
      ENV.ADS_DISPARO_TOKEN = fraco;
      rotasDisparo();
      const r = await postDisparo({ acao: "processar" }, { "x-disparo-token": fraco, "cf-connecting-ip": "203.0.113.95" });
      assert.equal(r.status, 401, `token fraco aceito: ${fraco}`);
    }
    rotasDisparo({ cargo: "socio", id: "cccccccc-0000-4000-8000-000000000009" });
    const j = (await (await postDisparo({ acao: "status" }, { authorization: "Bearer jwt", "cf-connecting-ip": "203.0.113.96" })).json()) as
      { agendadorConfigurado: boolean };
    assert.equal(j.agendadorConfigurado, false, "token curto aparece como não configurado na tela");
  } finally {
    ENV.ADS_DISPARO_TOKEN = salvo;
  }
});

test("disparo: advogado/estagiário/desenvolvedor 403; marketing e sócio veem o status sem nenhum valor de segredo", async () => {
  for (const cargo of ["advogado", "estagiario", "desenvolvedor"]) {
    rotasDisparo({ cargo });
    assert.equal((await postDisparo({ acao: "status" }, { authorization: "Bearer jwt", "cf-connecting-ip": "203.0.113.100" })).status, 403, cargo);
  }
  for (const [cargo, id] of [["marketing_digital", "cccccccc-0000-4000-8000-000000000001"], ["socio", "cccccccc-0000-4000-8000-000000000002"]]) {
    rotasDisparo({ cargo, id });
    const r = await postDisparo({ acao: "status" }, { authorization: "Bearer jwt", "cf-connecting-ip": "203.0.113.101" });
    assert.equal(r.status, 200, cargo);
    const texto = await r.text();
    for (const s of SEGREDOS) assert.ok(!texto.includes(s), `status vazou segredo (${cargo})`);
    assert.equal(r.headers.get("access-control-allow-origin"), ENV.CRM_ORIGENS);
  }
  const salvo = ENV.META_CAPI_ACCESS_TOKEN;
  delete ENV.META_CAPI_ACCESS_TOKEN;
  rotasDisparo({ cargo: "socio", id: "cccccccc-0000-4000-8000-000000000003" });
  const j = (await (await postDisparo({ acao: "status" }, { authorization: "Bearer jwt", "cf-connecting-ip": "203.0.113.102" })).json()) as
    { meta: { secretsFaltando: string[] } };
  assert.deepEqual(j.meta.secretsFaltando, ["META_CAPI_ACCESS_TOKEN"], "mostra só o NOME do secret que falta");
  ENV.META_CAPI_ACCESS_TOKEN = salvo;
});

test("disparo: Meta e Google recebem só ids; tokens no cabeçalho (nunca na URL); só hosts permitidos; redirect error", async () => {
  rotasDisparo();
  const r = await postDisparo({ acao: "processar" }, { "x-disparo-token": ENV.ADS_DISPARO_TOKEN, "cf-connecting-ip": "203.0.113.110" });
  assert.equal(r.status, 200);
  const resumo = (await r.json()) as { enviados: number; processados: number };
  assert.equal(resumo.enviados, 2);
  assert.deepEqual(concluidos.map((c) => c.p_resultado), ["enviado", "enviado"]);
  assert.deepEqual(hosts(), ["googleads.googleapis.com", "graph.facebook.com", "oauth2.googleapis.com", "projeto-teste.supabase.co"]);
  assert.ok(saidas.every((s) => s.init.redirect === "error"), "toda saída com redirect: error");
  const capi = saidas.find((s) => s.url.startsWith("https://graph.facebook.com/"))!;
  assert.equal(capi.url, "https://graph.facebook.com/v23.0/123456789012/events");
  assert.equal((capi.init.headers as Record<string, string>).Authorization, `Bearer ${ENV.META_CAPI_ACCESS_TOKEN}`);
  const ads = saidas.find((s) => s.url.startsWith("https://googleads.googleapis.com/"))!;
  assert.equal(ads.url, "https://googleads.googleapis.com/v22/customers/1234567890:uploadClickConversions");
  assert.equal((ads.init.headers as Record<string, string>)["developer-token"], ENV.GOOGLE_ADS_DEVELOPER_TOKEN);
  for (const s of saidas.filter((x) => !x.url.includes("supabase.co"))) {
    const corpo = String(s.init.body ?? "");
    for (const pii of ["Fulano", "5566999990000", "Relato"]) assert.ok(!corpo.includes(pii), `dado pessoal em ${s.url}`);
    for (const seg of SEGREDOS) assert.ok(!s.url.includes(seg), "segredo na URL");
  }
  assert.ok(!String(ads.init.body).includes("conversionValue"), "valor só com enviar_valor ligado");
});

test("disparo: desligado/sem secret = ignorado sem chamar fora; Meta 500 tenta depois; 400 vira erro com código", async () => {
  rotasDisparo({ cfg: { ...CFG, meta_ativo: false, google_ativo: false } });
  await postDisparo({ acao: "processar" }, { "x-disparo-token": ENV.ADS_DISPARO_TOKEN });
  assert.deepEqual(concluidos.map((c) => c.p_resultado), ["ignorado_sem_configuracao", "ignorado_sem_configuracao"]);
  assert.deepEqual(hosts(), ["projeto-teste.supabase.co"], "nada sai para Meta/Google");

  rotasDisparo({ meta: 500, google: 400 });
  await postDisparo({ acao: "processar" }, { "x-disparo-token": ENV.ADS_DISPARO_TOKEN });
  assert.deepEqual(concluidos.map((c) => [c.p_resultado, c.p_erro]), [["reagendar", "meta_http_500"], ["erro", "google_http_400"]]);

  const antigo = [{ ...LOTE[0], criado_em: new Date(Date.now() - 8 * 86_400_000).toISOString() }];
  rotasDisparo({ lote: antigo });
  await postDisparo({ acao: "processar" }, { "x-disparo-token": ENV.ADS_DISPARO_TOKEN });
  assert.deepEqual(concluidos.map((c) => c.p_erro), ["meta_evento_expirado"]);
  assert.ok(!saidas.some((s) => s.url.includes("facebook")), "evento vencido nem é enviado");
});

test("disparo: corpo com campo extra 400; corpo grande 413; falha do banco vira 503 genérico", async () => {
  rotasDisparo();
  const extra = await postDisparo({ acao: "processar", url: "http://169.254.169.254/" }, { "x-disparo-token": ENV.ADS_DISPARO_TOKEN });
  assert.equal(extra.status, 400);
  const grande = await disparo(new Request("https://edge/disparar-conversao-ads", { method: "POST", body: "x", headers: { "content-length": "50000" } }));
  assert.equal(grande.status, 413);
  rotas = [(u) => (u.includes("supabase.co") ? json(500, { message: "permission denied for table crm_conversoes_ads", hint: "segredo" }) : undefined)];
  const falha = await postDisparo({ acao: "processar" }, { "x-disparo-token": ENV.ADS_DISPARO_TOKEN });
  assert.equal(falha.status, 503);
  const texto = await falha.text();
  assert.ok(!/permission|segredo|db_http|stack|supabase\.co/i.test(texto), `vazou: ${texto}`);
});

test("disparo: sessão válida não é barrada por IP com falhas; sócio limitado a 6 chamadas por minuto", async () => {
  const ip = "203.0.113.120";
  for (let i = 0; i < 25; i++) registrarFalha(ip);
  rotasDisparo({ cargo: "socio", id: "cccccccc-0000-4000-8000-000000000004" });
  const status: number[] = [];
  for (let i = 0; i < 7; i++) status.push((await postDisparo({ acao: "status" }, { authorization: "Bearer jwt", "cf-connecting-ip": ip })).status);
  assert.deepEqual(status, [200, 200, 200, 200, 200, 200, 429]);
});
