// Testes de segurança das Edge Functions da v14/v15 (handlers reais, Deno e fetch simulados).
// Uso: node --test 02-backend-integracao/supabase/functions/_shared/seguranca-formularios.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { registrarFalha } from "./limite-falhas.ts";

type Handler = (req: Request) => Promise<Response>;
const ENV: Record<string, string> = {
  SUPABASE_URL: "https://projeto-teste.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "chave-servico-ficticia",
  CRM_ORIGENS: "https://crm.exemplo.com.br",
  WHATSAPP_ESCRITORIO: "5566999990000",
  NOTIFICACOES_TOKEN: "token-notificacao-ficticio-0123456789",
  META_ACCESS_TOKEN: "token-whatsapp-ficticio",
  WHATSAPP_PHONE_NUMBER_ID: "123456789012345",
};
const TOKEN_CAPI = "EAABtokenCapiFicticio0000000001234";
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
const rpc = (nome: string, resp: Response | (() => Response)): Rota => (u) =>
  u.endsWith(`/rest/v1/rpc/${nome}`) ? (typeof resp === "function" ? resp() : resp.clone()) : undefined;

await import("../submeter-formulario-campanha/index.ts");
await import("../notificar-reuniao-advogado/index.ts");
const [formulario, notificar] = handlers;

const CRM = ENV.CRM_ORIGENS;
const SESSAO = "sessao_ficticia_0123456789abcdefghijk";
const PERG = "0b6a0e9e-0000-4000-8000-000000000001";
const post = (corpo: unknown, h: Record<string, string> = {}) => formulario(new Request("https://edge/submeter-formulario-campanha", {
  method: "POST", body: JSON.stringify(corpo),
  headers: { "content-type": "application/json", origin: CRM, "cf-connecting-ip": "198.51.100.40", "user-agent": "Mozilla/5.0 (teste)", ...h },
}));

const ENVIO_QUALIFICADO = {
  ok: true, status: "qualificado", repetido: false, ref: "AB12CD", nome: "Maria Lead", event_id: "formlead_0123456789abcdef0123456789abcdef",
  slug: "divida-receita", criado_em: "2026-12-02T12:00:00Z", redirecionar: true, whatsapp_destino: null,
  mensagem_whatsapp: "Olá! Sou {nome}. [Ref: {ref}]", mensagem: "Obrigado!",
  capi: { pixel_id: "111111111111", escopo_token: "global", test_event_code: "TEST12345", fbclid: "IwAR-1", criado_em: "2026-12-02T11:59:00Z" },
  sheets_url: "https://script.google.com/macros/s/AKfycbx_teste_1234567890abcdef/exec",
  utm: { source: "facebook", medium: "cpc", campaign: "camp-x", content: null }, telefone: "5566998765432",
};

test("formulário: origem fora do CRM 403 sem CORS; pedido inválido 400→429; banco só por RPC com redirect error", async () => {
  rotas = [rpc("crm_form_publico", json(200, { id: "x", perguntas: [] }))];
  saidas.length = 0;
  const fora = await post({ acao: "carregar", slug: "divida-receita" }, { origin: "https://site-malicioso.example", "cf-connecting-ip": "198.51.100.41" });
  assert.equal(fora.status, 403);
  assert.equal(fora.headers.get("access-control-allow-origin"), null);
  assert.equal(saidas.length, 0);
  for (let i = 0; i < 21; i++) await post({ acao: "carregar", slug: "../x" }, { "cf-connecting-ip": "198.51.100.42" });
  assert.equal((await post({ acao: "carregar", slug: "../x" }, { "cf-connecting-ip": "198.51.100.42" })).status, 429);
  const ok = await post({ acao: "carregar", slug: "divida-receita" }, { "cf-connecting-ip": "198.51.100.43" });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), CRM);
  assert.ok(saidas.every((s) => s.init.redirect === "error"));
});

test("formulário: limite por IP também para pedidos válidos (20 visitas/min)", async () => {
  rotas = [rpc("crm_form_visita", json(200, true))];
  const st: number[] = [];
  for (let i = 0; i < 21; i++) st.push((await post({ acao: "visita", slug: "divida-receita", sessao: SESSAO, origem: { utm_source: "google" } },
    { "cf-connecting-ip": "198.51.100.50" })).status);
  assert.deepEqual(st.slice(0, 20), Array(20).fill(200));
  assert.equal(st[20], 429);
});

test("formulário qualificado: CAPI com test_event_code e token no cabeçalho; planilha sem respostas; link do WhatsApp", async () => {
  rotas = [
    rpc("crm_form_enviar", json(200, ENVIO_QUALIFICADO)),
    rpc("crm_segredo_ler", json(200, TOKEN_CAPI)),
    (u) => (u.startsWith("https://graph.facebook.com/") ? json(200, { events_received: 1 }) : undefined),
    (u) => (u.startsWith("https://script.google.com/") ? new Response(null, { status: 302, headers: { location: "https://script.googleusercontent.com/x" } }) : undefined),
  ];
  saidas.length = 0;
  const r = await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria Lead" }, fbp: "fb.1.1764594309000.1234567890" },
    { "cf-connecting-ip": "198.51.100.60" });
  assert.equal(r.status, 200);
  const j = (await r.json()) as { status: string; whatsappUrl: string; eventId: string };
  assert.equal(j.status, "qualificado");
  assert.equal(j.eventId, ENVIO_QUALIFICADO.event_id, "o Pixel do navegador deduplica com a CAPI");
  assert.equal(j.whatsappUrl, `https://wa.me/5566999990000?text=${encodeURIComponent("Olá! Sou Maria. [Ref: AB12CD]")}`);
  const capi = saidas.find((s) => s.url.startsWith("https://graph.facebook.com/"))!;
  assert.equal(capi.url, "https://graph.facebook.com/v23.0/111111111111/events");
  assert.equal((capi.init.headers as Record<string, string>).Authorization, `Bearer ${TOKEN_CAPI}`);
  const corpoCapi = JSON.parse(String(capi.init.body));
  assert.equal(corpoCapi.test_event_code, "TEST12345");
  assert.ok(!/Maria|5566998765432|camp-x/.test(String(capi.init.body)), "CAPI sem nome, telefone ou campanha");
  const planilha = saidas.find((s) => s.url.startsWith("https://script.google.com/"))!;
  assert.equal(planilha.init.redirect, "manual", "o 302 do Apps Script não é seguido");
  assert.ok(!saidas.some((s) => s.url.includes("googleusercontent")));
  assert.deepEqual(Object.keys(JSON.parse(String(planilha.init.body))).sort(),
    ["data", "formulario", "nome", "status", "telefone", "utm_campaign", "utm_content", "utm_medium", "utm_source"]);
  const textoResposta = JSON.stringify(j);
  assert.ok(!textoResposta.includes(TOKEN_CAPI) && !textoResposta.includes("TEST12345"), "token e código de teste nunca voltam ao navegador");
  const hosts = [...new Set(saidas.map((s) => new URL(s.url).hostname))].sort();
  assert.deepEqual(hosts, ["graph.facebook.com", "projeto-teste.supabase.co", "script.google.com"]);
});

test("formulário: link individual do advogado (corpo ou ?adv=) vai ao banco; formato inválido = 400 sem chamar o banco", async () => {
  const corpoRpc = () => JSON.parse(String(saidas.find((s) => s.url.endsWith("/rpc/crm_form_enviar"))!.init.body));
  rotas = [rpc("crm_form_enviar", json(200, { ok: true, status: "desqualificado", repetido: false, redirecionar: false, mensagem: "x", capi: null, sheets_url: null }))];
  saidas.length = 0;
  await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, adv: "caio-pereira-melo" }, { "cf-connecting-ip": "198.51.100.70" });
  assert.equal(corpoRpc().p_advogado_slug, "caio-pereira-melo");
  saidas.length = 0;
  await formulario(new Request("https://edge/submeter-formulario-campanha?adv=karolina-kedma-araujo", {
    method: "POST", body: JSON.stringify({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }),
    headers: { "content-type": "application/json", origin: CRM, "cf-connecting-ip": "198.51.100.71" },
  }));
  assert.equal(corpoRpc().p_advogado_slug, "karolina-kedma-araujo");
  saidas.length = 0;
  await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }, { "cf-connecting-ip": "198.51.100.72" });
  assert.equal(corpoRpc().p_advogado_slug, null, "sem link: o banco usa o advogado padrão do formulário");
  saidas.length = 0;
  const ruim = await formulario(new Request("https://edge/submeter-formulario-campanha?adv=../../admin", {
    method: "POST", body: JSON.stringify({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }),
    headers: { "content-type": "application/json", origin: CRM, "cf-connecting-ip": "198.51.100.73" },
  }));
  assert.equal(ruim.status, 400);
  assert.equal(saidas.length, 0, "slug inválido nem chega ao banco");
});

test("formulário (v18): qualificação vai ao banco como p_qualificacao; campo fora da lista = 400 sem banco; sem ela, 3 argumentos", async () => {
  const corpoRpc = () => JSON.parse(String(saidas.find((s) => s.url.endsWith("/rpc/crm_form_enviar"))!.init.body));
  rotas = [rpc("crm_form_enviar", json(200, { ok: true, status: "desqualificado", repetido: false, redirecionar: false, mensagem: "x", capi: null, sheets_url: null }))];
  saidas.length = 0;
  await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, idade: 45, razao_social: "Empresa Teste Ltda",
    qualificacao: { numero_processo: "0001234-56.2023.4.03.6100", melhor_horario: "Manhã" } }, { "cf-connecting-ip": "198.51.100.80" });
  assert.deepEqual(corpoRpc().p_qualificacao,
    { idade: "45", razao_social: "Empresa Teste Ltda", numero_processo: "0001234-56.2023.4.03.6100", melhor_horario: "Manhã" });
  saidas.length = 0;
  await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }, { "cf-connecting-ip": "198.51.100.81" });
  assert.ok(!("p_qualificacao" in corpoRpc()), "sem qualificação: mesma chamada da v16 (banco ainda sem a v18 continua funcionando)");
  for (const [i, ruim] of [{ qualificacao: { relato: "x" } }, { qualificacao: { tribunal: "<script>" } }, { qualificacao: ["x"] }, { cpf: "52998224725" }].entries()) {
    saidas.length = 0;
    const r = await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, ...ruim }, { "cf-connecting-ip": `198.51.100.${90 + i}` });
    assert.equal(r.status, 400, JSON.stringify(ruim));
    assert.equal(saidas.length, 0, "pedido com qualificação inválida nem chega ao banco");
  }
});

test("formulário (v18): ficha fica só no CRM; nada vai ao WhatsApp do advogado, mesmo se o banco devolver 'notificar'", async () => {
  const notificar = {
    ficha_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b", whatsapp: "5566991110000", area: "tributario", formulario: "Diagnóstico de dívida",
    qualificacao: { idade: 45, razao_social: "Empresa Teste Ltda", eh_responsavel: "sim", melhor_horario: "manha" },
    status_qualificacao: "qualificado", canal: "meta_ads", campanha: "camp-x", fonte: "facebook",
  };
  for (const [i, n] of [notificar, null].entries()) {
    rotas = [rpc("crm_form_enviar", json(200, { ...ENVIO_QUALIFICADO, capi: null, sheets_url: null, status_qualificacao: "qualificado", notificar: n }))];
    saidas.length = 0;
    const r = await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria Lead" } }, { "cf-connecting-ip": `198.51.100.${85 + i}` });
    assert.equal(r.status, 200);
    const j = (await r.json()) as { status: string; whatsappUrl: string; eventId: string };
    assert.equal(j.status, "qualificado");
    assert.equal(j.whatsappUrl, `https://wa.me/5566999990000?text=${encodeURIComponent("Olá! Sou Maria. [Ref: AB12CD]")}`, "link do lead para o escritório continua");
    assert.ok(!JSON.stringify(j).includes("5566991110000") && !JSON.stringify(j).includes(notificar.ficha_id), "WhatsApp do advogado e id da ficha não voltam ao navegador");
    assert.deepEqual(saidas.map((s) => new URL(s.url).hostname), ["projeto-teste.supabase.co"], "só o banco: nenhuma chamada à Cloud API");
  }
});

test("formulário (v19): diagnóstico tributário vai só em 'respostas'; prioridade/classificação forjadas = 400 sem banco", async () => {
  const corpoRpc = () => JSON.parse(String(saidas.find((s) => s.url.endsWith("/rpc/crm_form_enviar"))!.init.body));
  rotas = [rpc("crm_form_enviar", json(200, { ok: true, status: "desqualificado", repetido: false, redirecionar: false, mensagem: "x", capi: null, sheets_url: null }))];
  saidas.length = 0;
  const respostas = { [PERG]: "Contas bloqueadas ou bens penhorados." };
  assert.equal((await post({ acao: "enviar", sessao: SESSAO, respostas }, { "cf-connecting-ip": "198.51.100.100" })).status, 200);
  assert.deepEqual(corpoRpc().p_respostas, respostas, "a resposta chega ao banco como veio; quem classifica é o banco");
  assert.ok(!("p_qualificacao" in corpoRpc()));
  for (const [i, ruim] of [{ qualificacao: { situacao_divida: "bloqueio_penhora" } }, { prioridade_diagnostico: "alta" },
    { qualificacao: { classificacao_diagnostico: "Alta Prioridade" } }, { prazo_resolucao: "imediato" }].entries()) {
    saidas.length = 0;
    const r = await post({ acao: "enviar", sessao: SESSAO, respostas, ...ruim }, { "cf-connecting-ip": `198.51.100.${101 + i}` });
    assert.equal(r.status, 400, JSON.stringify(ruim));
    assert.equal(saidas.length, 0, "pedido forjado nem chega ao banco");
  }
});

test("formulário: planilha fora do Apps Script nunca é chamada (anti-SSRF), mesmo se vier do banco", async () => {
  rotas = [
    rpc("crm_form_enviar", json(200, { ...ENVIO_QUALIFICADO, capi: null, sheets_url: "http://169.254.169.254/latest/meta-data" })),
  ];
  saidas.length = 0;
  const r = await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }, { "cf-connecting-ip": "198.51.100.61" });
  assert.equal(r.status, 200);
  assert.deepEqual(saidas.map((s) => new URL(s.url).hostname), ["projeto-teste.supabase.co"]);
});

test("formulário desqualificado: mensagem cordial, sem WhatsApp, sem CAPI e sem planilha", async () => {
  rotas = [rpc("crm_form_enviar", json(200, { ok: true, status: "desqualificado", repetido: false, redirecionar: false, mensagem: "Obrigado pelas respostas!", capi: null, sheets_url: null }))];
  saidas.length = 0;
  const j = (await (await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }, { "cf-connecting-ip": "198.51.100.62" })).json()) as
    { status: string; whatsappUrl: string | null; eventId: string | null; mensagem: string };
  assert.deepEqual([j.status, j.whatsappUrl, j.eventId, j.mensagem], ["desqualificado", null, null, "Obrigado pelas respostas!"]);
  assert.equal(saidas.length, 1);
});

test("formulário: erro do banco vira mensagem genérica; resposta inválida não vaza detalhe", async () => {
  rotas = [rpc("crm_form_enviar", json(500, { message: "relation crm_formulario_submissoes does not exist", hint: "segredo" }))];
  const r = await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }, { "cf-connecting-ip": "198.51.100.63" });
  assert.equal(r.status, 503);
  assert.ok(!/relation|segredo|supabase/i.test(await r.text()));
  rotas = [rpc("crm_form_enviar", json(200, { ok: false, motivo: "telefone_invalido", pergunta: 4 }))];
  const inv = await post({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } }, { "cf-connecting-ip": "198.51.100.64" });
  assert.equal(inv.status, 400);
  assert.deepEqual(await inv.json(), { erro: "Informe um celular com DDD (WhatsApp).", pergunta: 4 });
});

// ---------------------------------------------------------------- notificar-reuniao-advogado

const AVISO = {
  id: "aaaaaaaa-0000-4000-8000-000000000009", whatsapp: "5566999001122", advogado_nome: "Caio Pereira Melo",
  inicio: "2026-12-14T14:00:00Z", fim: "2026-12-14T15:00:00Z", cliente_nome: "Cliente Teste", cliente_telefone: "5566900000000",
  area: "tributario", canal: "google_meet", local_ou_link: "https://meet.google.com/abc-defg-hij", agenda_ativa: true,
};
let concluidos: { p_id: string; p_resultado: string; p_erro: string | null }[] = [];
function rotasAviso(lote: unknown[], status = 200) {
  concluidos = [];
  rotas = [
    rpc("crm_notificacoes_retirar", json(200, lote)),
    (u, init) => {
      if (!u.endsWith("/rpc/crm_notificacoes_concluir")) return undefined;
      concluidos.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    },
    (u) => (u.startsWith("https://graph.facebook.com/") ? json(status, { messages: [{ id: "wamid.x" }] }) : undefined),
  ];
  saidas.length = 0;
}
const postAviso = (h: Record<string, string>, corpo: unknown = { acao: "processar" }) =>
  notificar(new Request("https://edge/notificar-reuniao-advogado", { method: "POST", body: JSON.stringify(corpo), headers: { "content-type": "application/json", ...h } }));

test("aviso: token errado 401→429; token certo passa mesmo com IP bloqueado", async () => {
  rotasAviso([]);
  for (let i = 0; i < 21; i++) await postAviso({ "x-notificacao-token": "errado", "cf-connecting-ip": "203.0.113.150" });
  assert.equal((await postAviso({ "x-notificacao-token": "errado", "cf-connecting-ip": "203.0.113.150" })).status, 429);
  for (let i = 0; i < 25; i++) registrarFalha("203.0.113.151");
  assert.equal((await postAviso({ "x-notificacao-token": ENV.NOTIFICACOES_TOKEN, "cf-connecting-ip": "203.0.113.151" })).status, 200);
  assert.equal((await postAviso({ "x-notificacao-token": ENV.NOTIFICACOES_TOKEN }, { acao: "processar", url: "http://x" })).status, 400);
});

test("aviso (v21): NOTIFICACOES_TOKEN curto ou ausente fecha a função (nem o próprio valor autentica)", async () => {
  rotasAviso([AVISO]);
  const salvo = ENV.NOTIFICACOES_TOKEN;
  try {
    for (const fraco of ["123", "token-curto-de-31-caracteres-xx", ""]) {
      ENV.NOTIFICACOES_TOKEN = fraco;
      const r = await postAviso({ "x-notificacao-token": fraco, "cf-connecting-ip": "203.0.113.160" });
      assert.equal(r.status, 401, `token fraco aceito: ${JSON.stringify(fraco)}`);
    }
    assert.equal(concluidos.length, 0);
    assert.ok(!saidas.some((s) => s.url.includes("/rpc/") || s.url.includes("facebook")), "nada sai com token fraco");
  } finally {
    ENV.NOTIFICACOES_TOKEN = salvo;
  }
});

test("aviso: mensagem completa para o WhatsApp do advogado; só graph.facebook.com; token no cabeçalho", async () => {
  rotasAviso([AVISO]);
  const r = await postAviso({ "x-notificacao-token": ENV.NOTIFICACOES_TOKEN });
  assert.equal(r.status, 200);
  assert.deepEqual(concluidos.map((c) => c.p_resultado), ["enviado"]);
  const envio = saidas.find((s) => s.url.startsWith("https://graph.facebook.com/"))!;
  assert.equal(envio.url, "https://graph.facebook.com/v23.0/123456789012345/messages");
  assert.equal(envio.init.redirect, "error");
  assert.equal((envio.init.headers as Record<string, string>).Authorization, `Bearer ${ENV.META_ACCESS_TOKEN}`);
  const corpo = JSON.parse(String(envio.init.body));
  assert.equal(corpo.to, "5566999001122");
  for (const t of ["Quando: segunda-feira, 14/12/2026, das 11:00 às 12:00", "Cliente: Cliente Teste — +55 (66) 90000-0000",
    "Direito Tributário", "Google Meet / Videoconferência — https://meet.google.com/abc-defg-hij"]) {
    assert.ok(corpo.text.body.includes(t), `falta: ${t}`);
  }
  assert.ok(!(await r.text()).includes("Cliente Teste"), "resposta da função sem dado do cliente");
});

test("aviso: sem WhatsApp, reunião remarcada, API fora do ar e sem secrets viram status/código, sem envio indevido", async () => {
  rotasAviso([{ ...AVISO, whatsapp: null }, { ...AVISO, id: "aaaaaaaa-0000-4000-8000-000000000010", agenda_ativa: false }]);
  await postAviso({ "x-notificacao-token": ENV.NOTIFICACOES_TOKEN });
  assert.deepEqual(concluidos.map((c) => [c.p_resultado, c.p_erro]), [["sem_whatsapp_configurado", null], ["erro", "reuniao_alterada"]]);
  assert.ok(!saidas.some((s) => s.url.includes("facebook")));
  rotasAviso([AVISO], 503);
  await postAviso({ "x-notificacao-token": ENV.NOTIFICACOES_TOKEN });
  assert.deepEqual(concluidos.map((c) => [c.p_resultado, c.p_erro]), [["reagendar", "whatsapp_http_503"]]);
  const salvo = ENV.WHATSAPP_PHONE_NUMBER_ID;
  delete ENV.WHATSAPP_PHONE_NUMBER_ID;
  rotasAviso([AVISO]);
  await postAviso({ "x-notificacao-token": ENV.NOTIFICACOES_TOKEN });
  assert.deepEqual(concluidos.map((c) => c.p_erro), ["whatsapp_api_sem_configuracao"]);
  ENV.WHATSAPP_PHONE_NUMBER_ID = salvo;
});
