// Testes da Edge receber-lead-outbound (v22 + histórico da IA v23): contrato do Motor Outbound, token, limites e RPC.
// Handler real com Deno e fetch simulados. Dados fictícios.
// Uso: node --test 02-backend-integracao/supabase/functions/receber-lead-outbound/receber-lead-outbound.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_HISTORICO, areaPadraoDe, normalizarHistorico, validarPayload } from "./payload.ts";

type Handler = (req: Request) => Promise<Response>;
const TOKEN = "token-outbound-ficticio-0123456789abcdef";
const ENV: Record<string, string> = {
  SUPABASE_URL: "https://projeto-teste.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "chave-servico-ficticia",
  OUTBOUND_WEBHOOK_TOKEN: TOKEN,
};
let handler: Handler | null = null;
(globalThis as unknown as { Deno: unknown }).Deno = {
  env: { get: (k: string) => ENV[k] },
  serve: (h: Handler) => {
    handler = h;
  },
};
let respostaRpc: () => Response = () => new Response(JSON.stringify({ ok: true, ficha_id: "x", nova: true }), { status: 200 });
const saidas: { url: string; init: RequestInit }[] = [];
globalThis.fetch = (async (entrada: URL | string | Request, init: RequestInit = {}) => {
  const url = entrada instanceof Request ? entrada.url : String(entrada);
  saidas.push({ url, init });
  if (url.endsWith("/rest/v1/rpc/crm_outbound_receber_lead")) return respostaRpc();
  if (url.endsWith("/rest/v1/rpc/crm_outbound_tipo_caso_definir")) return new Response("true", { status: 200 });
  throw new Error(`fetch inesperado: ${url}`);
}) as typeof fetch;

await import("./index.ts");

// Exatamente o que o enviarParaCrm do Motor manda.
const PAYLOAD_MOTOR = {
  nome: "Maria Souza",
  telefone: "5565999991234",
  empresa: "Empresa Exemplo Ltda",
  segmento: "Comércio",
  campanha_nome: "Execução fiscal — dezembro",
  primeira_resposta: "Olá, quero saber mais",
  dados_extras: { cidade: "Cuiabá" },
};
const post = (corpo: unknown, h: Record<string, string> = {}, ip = "198.51.100.10") =>
  handler!(new Request("https://edge/receber-lead-outbound", {
    method: "POST",
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    headers: { "content-type": "application/json", "x-outbound-webhook-token": TOKEN, "cf-connecting-ip": ip, ...h },
  }));

test("payload: aceita o contrato do Motor e ignora chaves novas", () => {
  const r = validarPayload({ ...PAYLOAD_MOTOR, campo_futuro: 1 }, "tributario");
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.lead.telefone, "5565999991234");
    assert.equal(r.area, "tributario");
    assert.equal("dados_extras" in r.lead, false, "dados_extras não vai ao banco");
  }
  const nulos = validarPayload({ ...PAYLOAD_MOTOR, empresa: null, segmento: null }, "civil");
  assert.ok(nulos.ok && nulos.lead.empresa === null && nulos.area === "civil");
});

test("payload: recusa telefone fora do padrão, tipos errados e textos longos", () => {
  assert.equal(validarPayload({ ...PAYLOAD_MOTOR, telefone: "556533334444" }, "tributario").ok, false);
  assert.equal(validarPayload({ ...PAYLOAD_MOTOR, telefone: undefined }, "tributario").ok, false);
  assert.equal(validarPayload({ ...PAYLOAD_MOTOR, nome: 123 }, "tributario").ok, false);
  assert.equal(validarPayload({ ...PAYLOAD_MOTOR, primeira_resposta: "x".repeat(4097) }, "tributario").ok, false);
  assert.equal(validarPayload({ ...PAYLOAD_MOTOR, dados_extras: [1] }, "tributario").ok, false);
  assert.equal(validarPayload([PAYLOAD_MOTOR], "tributario").ok, false);
});

test("payload: área por dados_extras.area_juridica só se for canônica; padrão por secret", () => {
  const r = validarPayload({ ...PAYLOAD_MOTOR, dados_extras: { area_juridica: "Trabalhista" } }, "tributario");
  assert.ok(r.ok && r.area === "trabalhista");
  const x = validarPayload({ ...PAYLOAD_MOTOR, dados_extras: { area_juridica: "penal" } }, "tributario");
  assert.ok(x.ok && x.area === "tributario");
  assert.equal(areaPadraoDe("CIVIL"), "civil");
  assert.equal(areaPadraoDe("qualquer"), "tributario");
  assert.equal(areaPadraoDe(undefined), "tributario");
});

test("webhook: grava pelo RPC (redirect error) e devolve 200 ao Motor", async () => {
  saidas.length = 0;
  const r = await post(PAYLOAD_MOTOR);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, nova: true });
  assert.equal(saidas.length, 1);
  assert.equal(saidas[0].init.redirect, "error");
  const enviado = JSON.parse(String(saidas[0].init.body));
  assert.equal(enviado.p_area, "tributario");
  assert.equal(enviado.p_lead.telefone, "5565999991234");
  assert.equal(enviado.p_lead.dados_extras, undefined);
});

test("webhook: token errado 401 (sem tocar no banco) e 429 após 20 falhas; o token certo passa mesmo do IP bloqueado", async () => {
  saidas.length = 0;
  const ip = "198.51.100.20";
  assert.equal((await post(PAYLOAD_MOTOR, { "x-outbound-webhook-token": "errado" }, ip)).status, 401);
  for (let i = 0; i < 20; i++) await post(PAYLOAD_MOTOR, { "x-outbound-webhook-token": "x".repeat(40) }, ip);
  assert.equal((await post(PAYLOAD_MOTOR, { "x-outbound-webhook-token": "errado" }, ip)).status, 429);
  assert.equal(saidas.length, 0);
  assert.equal((await post(PAYLOAD_MOTOR, {}, ip)).status, 200, "requisição autêntica nunca é barrada pelo IP");
});

test("webhook: sem token configurado (ou curto) a função fica fechada", async () => {
  const original = ENV.OUTBOUND_WEBHOOK_TOKEN;
  try {
    delete ENV.OUTBOUND_WEBHOOK_TOKEN;
    assert.equal((await post(PAYLOAD_MOTOR, { "x-outbound-webhook-token": "" })).status, 503);
    ENV.OUTBOUND_WEBHOOK_TOKEN = "curto";
    assert.equal((await post(PAYLOAD_MOTOR, { "x-outbound-webhook-token": "curto" })).status, 503);
  } finally {
    ENV.OUTBOUND_WEBHOOK_TOKEN = original;
  }
});

test("webhook: método, tamanho, JSON e payload inválidos", async () => {
  assert.equal((await handler!(new Request("https://edge/receber-lead-outbound", { method: "GET" }))).status, 405);
  const grande = 2 * 1024 * 1024 + 1;
  assert.equal((await post("x".repeat(grande), { "content-length": String(grande) })).status, 413);
  assert.equal((await post("{nao é json")).status, 400);
  assert.equal((await post({ ...PAYLOAD_MOTOR, telefone: "123" })).status, 422);
});

test("webhook: limite do banco vira 429; banco fora do ar vira 503 (o Motor reenvia depois)", async () => {
  try {
    respostaRpc = () => new Response(JSON.stringify({ ok: false, motivo: "limite" }), { status: 200 });
    assert.equal((await post(PAYLOAD_MOTOR)).status, 429);
    respostaRpc = () => new Response("{}", { status: 500 });
    const r = await post(PAYLOAD_MOTOR);
    assert.equal(r.status, 503);
    assert.equal(JSON.stringify(await r.json()).includes("db_http"), false, "sem detalhe interno na resposta");
  } finally {
    respostaRpc = () => new Response(JSON.stringify({ ok: true, ficha_id: "x", nova: true }), { status: 200 });
  }
});

// v23: aviso do Motor com o agente de IA (Cláudia) — exatamente o montarPayloadHandoff do Motor.
const PAYLOAD_IA = {
  ...PAYLOAD_MOTOR,
  lead_id: "4f8b2c1a-9d3e-4a5b-8c7d-6e5f4a3b2c1d",
  origem: "agente_ia",
  resumo_qualificacao: "Dívida na PGFN, decisor, quer parcelar.",
  historico: [
    { direcao: "saida", autor: "campanha", template_nome: "execucao_fiscal_contato_v8", conteudo: "[Template execucao_fiscal_contato_v8]", created_at: "2026-12-09T12:00:00.000Z" },
    { direcao: "entrada", autor: "lead", template_nome: null, conteudo: "Olá, quero saber mais", created_at: "2026-12-09T12:05:00.000Z" },
    { direcao: "saida", autor: "ia", template_nome: null, conteudo: "Sou a Cláudia. A dívida é federal?", created_at: "2026-12-09T12:05:30.000Z" },
  ],
};

test("v23: aceita lead_id, origem, resumo e histórico e repassa ao banco", async () => {
  const r = validarPayload(PAYLOAD_IA, "tributario");
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.lead.lead_id, PAYLOAD_IA.lead_id);
    assert.equal(r.lead.origem, "agente_ia");
    assert.equal(r.lead.resumo_qualificacao, "Dívida na PGFN, decisor, quer parcelar.");
    assert.equal(r.lead.historico.length, 3);
    assert.deepEqual(r.lead.historico[2], { direcao: "saida", autor: "ia", template_nome: null, conteudo: "Sou a Cláudia. A dívida é federal?", created_at: "2026-12-09T12:05:30.000Z" });
  }
  saidas.length = 0;
  assert.equal((await post(PAYLOAD_IA)).status, 200);
  const enviado = JSON.parse(String(saidas[0].init.body));
  assert.equal(enviado.p_lead.historico.length, 3);
  assert.equal(enviado.p_lead.origem, "agente_ia");
  assert.equal(enviado.p_lead.dados_extras, undefined, "dados_extras continua fora do banco");
});

test("v23: aviso antigo do Motor (sem os campos novos) continua aceito", () => {
  const r = validarPayload(PAYLOAD_MOTOR, "tributario");
  assert.ok(r.ok && r.lead.lead_id === null && r.lead.origem === null && r.lead.resumo_qualificacao === null && r.lead.historico.length === 0);
});

test("v23: tipos errados no topo recusam; itens ruins do histórico são descartados sem derrubar o aviso", () => {
  assert.equal(validarPayload({ ...PAYLOAD_IA, lead_id: "123" }, "tributario").ok, false);
  assert.equal(validarPayload({ ...PAYLOAD_IA, historico: "texto" }, "tributario").ok, false);
  assert.equal(validarPayload({ ...PAYLOAD_IA, resumo_qualificacao: 5 }, "tributario").ok, false);
  const futuro = validarPayload({ ...PAYLOAD_IA, origem: "origem_nova_do_motor" }, "tributario");
  assert.ok(futuro.ok && futuro.lead.origem === null, "origem desconhecida não derruba o aviso");
  const h = normalizarHistorico([
    null, "x", [1],
    { direcao: "entrada", conteudo: "   " },
    { direcao: "lado", conteudo: "sem direção válida" },
    { direcao: "saida", autor: "lead", conteudo: "autor manda na direção", created_at: "ontem" },
    { direcao: "entrada", autor: "hacker", template_nome: "<script>", conteudo: "x".repeat(5000), created_at: "2026-12-09T12:00:00Z" },
  ]);
  assert.equal(h.length, 2);
  assert.deepEqual([h[0].direcao, h[0].autor, h[0].created_at], ["entrada", "lead", null]);
  assert.deepEqual([h[1].direcao, h[1].autor, h[1].template_nome, h[1].conteudo.length], ["entrada", null, null, 4096]);
  const longo = normalizarHistorico(Array.from({ length: MAX_HISTORICO + 20 }, (_, i) => ({ direcao: "entrada", autor: "lead", conteudo: `m${i}` })));
  assert.equal(longo.length, MAX_HISTORICO);
  assert.equal(longo.at(-1)!.conteudo, `m${MAX_HISTORICO + 19}`, "ficam as mensagens mais recentes");
  const resumo = validarPayload({ ...PAYLOAD_IA, resumo_qualificacao: "r".repeat(9000) }, "tributario");
  assert.ok(resumo.ok && resumo.lead.resumo_qualificacao!.length === 4000, "resumo longo é cortado, não recusado");
});

test("v24: tipo de caso da campanha (dados_extras.tipo_caso) vai para a ficha; valor fora da lista é ignorado", async () => {
  const r = validarPayload({ ...PAYLOAD_MOTOR, dados_extras: { area_juridica: "tributario", tipo_caso: "Tributario_Execucao_Fiscal" } }, "civil");
  assert.ok(r.ok && r.tipoCaso === "tributario_execucao_fiscal" && r.area === "tributario");
  const x = validarPayload({ ...PAYLOAD_MOTOR, dados_extras: { tipo_caso: "penal" } }, "tributario");
  assert.ok(x.ok && x.tipoCaso === null);
  assert.ok(validarPayload(PAYLOAD_MOTOR, "tributario").ok);

  saidas.length = 0;
  respostaRpc = () => new Response(JSON.stringify({ ok: true, ficha_id: "f1d2c3b4-0000-4000-8000-000000000001", nova: true }), { status: 200 });
  const res = await post({ ...PAYLOAD_MOTOR, dados_extras: { tipo_caso: "trabalhista", cidade: "Cuiabá" } });
  assert.equal(res.status, 200);
  assert.equal(saidas.length, 2, "grava a ficha e depois o tipo de caso");
  assert.ok(saidas[1].url.endsWith("/rpc/crm_outbound_tipo_caso_definir"));
  assert.deepEqual(JSON.parse(String(saidas[1].init.body)), { p_ficha: "f1d2c3b4-0000-4000-8000-000000000001", p_tipo: "trabalhista" });
  assert.equal(saidas[1].init.redirect, "error");
  assert.equal(String(saidas[0].init.body).includes("Cuiabá"), false, "dados_extras não vai ao banco");
});
