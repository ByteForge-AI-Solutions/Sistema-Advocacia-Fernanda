// Testes da Edge outbound-agenda (v24, fuso de Brasília desde a v26): fuso, contrato com a IA do Motor, token, limites e RPCs.
// Handler real com Deno e fetch simulados. Dados fictícios.
// Uso: node --test 02-backend-integracao/supabase/functions/outbound-agenda/outbound-agenda.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { agruparPorDia, FUSO, formatarSlot, inicioParaUtc, isoBrasilia, respostaDeMotivo, validarAgendamento, validarConsulta } from "./regras.ts";

type Handler = (req: Request) => Promise<Response>;
const TOKEN = "token-outbound-ficticio-0123456789abcdef";
const ENV: Record<string, string> = {
  SUPABASE_URL: "https://projeto-teste.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "chave-servico-ficticia",
  OUTBOUND_WEBHOOK_TOKEN: TOKEN,
  NOTIFICACOES_TOKEN: "token-aviso-ficticio-0123456789abcdef0",
  N8N_GOOGLE_SYNC_URL: "https://n8n.exemplo.com/webhook/google",
  N8N_WEBHOOK_SECRET: "segredo-interno-ficticio",
};
let handler: Handler | null = null;
(globalThis as unknown as { Deno: unknown }).Deno = {
  env: { get: (k: string) => ENV[k] },
  serve: (h: Handler) => {
    handler = h;
  },
};
const ADV = "0b6a0e9e-0000-4000-8000-0000000000a1";
const SLOTS = [
  { inicio: "2026-12-14T12:00:00+00:00", fim: "2026-12-14T12:30:00+00:00" },
  { inicio: "2026-12-14T15:00:00+00:00", fim: "2026-12-14T15:30:00+00:00" },
  { inicio: "2026-12-15T12:00:00+00:00", fim: "2026-12-15T12:30:00+00:00" },
];
let respostaHorarios: () => Response = () =>
  new Response(JSON.stringify({ ok: true, advogado_id: ADV, advogado_nome: "Advogado Teste", area: "tributario", tipo_caso: "tributario_execucao_fiscal", slots: SLOTS }));
let respostaAgendar: () => Response = () =>
  new Response(JSON.stringify({
    ok: true, duplicado: false, nova_ficha: true, ficha_id: "f1", agenda_id: "a1", advogado_id: ADV, advogado_nome: "Advogado Teste",
    inicio: "2026-12-14T12:00:00+00:00", fim: "2026-12-14T12:30:00+00:00", area: "tributario", tipo_caso: "tributario_execucao_fiscal",
    link_reuniao: null, aviso_whatsapp: "pendente", google_calendar: "na_fila",
  }));
const saidas: { url: string; init: RequestInit }[] = [];
globalThis.fetch = (async (entrada: URL | string | Request, init: RequestInit = {}) => {
  const url = entrada instanceof Request ? entrada.url : String(entrada);
  saidas.push({ url, init });
  if (url.endsWith("/rest/v1/rpc/crm_outbound_horarios")) return respostaHorarios();
  if (url.endsWith("/rest/v1/rpc/crm_outbound_agendar_reuniao")) return respostaAgendar();
  if (url.endsWith("/functions/v1/notificar-reuniao-advogado")) return new Response("{}", { status: 200 });
  if (url === ENV.N8N_GOOGLE_SYNC_URL) return new Response("{}", { status: 200 });
  throw new Error(`fetch inesperado: ${url}`);
}) as typeof fetch;

await import("./index.ts");

const get = (q: string, h: Record<string, string> = {}, ip = "198.51.100.20") =>
  handler!(new Request(`https://edge/outbound-agenda?${q}`, { headers: { "x-outbound-webhook-token": TOKEN, "cf-connecting-ip": ip, ...h } }));
const post = (corpo: unknown, h: Record<string, string> = {}, ip = "198.51.100.21") =>
  handler!(new Request("https://edge/outbound-agenda", {
    method: "POST",
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    headers: { "content-type": "application/json", "x-outbound-webhook-token": TOKEN, "cf-connecting-ip": ip, ...h },
  }));
const PEDIDO = {
  lead_id: "0b6a0e9e-0000-4000-8000-0000000000b1",
  telefone: "+55 (65) 99999-1234",
  nome: "Maria Souza",
  empresa: "Empresa Exemplo Ltda",
  area_caso: "tributario_execucao_fiscal",
  data_hora_inicio: "2026-12-14T09:00",
  duracao_minutos: 30,
  resumo_conversa: "Lead com execução fiscal; quer reunião.",
  dados_extras: { campanha_nome: "Execução fiscal — dezembro", link_reuniao: "https://meet.google.com/abc-defg-hij", cpf_socio: "não vai" },
};

test("fuso: Brasília é -03:00; horário sem fuso é lido como Brasília", () => {
  assert.equal(FUSO, "America/Sao_Paulo");
  assert.equal(isoBrasilia(new Date("2026-12-14T12:00:00Z")), "2026-12-14T09:00:00-03:00");
  assert.equal(isoBrasilia(new Date("2026-12-15T02:30:00Z")), "2026-12-14T23:30:00-03:00", "data de Brasília, não a do UTC");
  assert.equal(inicioParaUtc("2026-12-14T09:00"), "2026-12-14T12:00:00.000Z");
  assert.equal(inicioParaUtc("2026-12-14 09:00:00"), "2026-12-14T12:00:00.000Z");
  assert.equal(inicioParaUtc("2026-12-14T09:00:00-03:00"), "2026-12-14T12:00:00.000Z", "fuso explícito vence");
  assert.equal(inicioParaUtc("2026-12-14T12:00:00Z"), "2026-12-14T12:00:00.000Z");
  // Início oferecido antes da padronização (-04:00): é o mesmo instante, sem conversão dupla nem deslocamento.
  assert.equal(inicioParaUtc("2026-12-14T08:00:00-04:00"), "2026-12-14T12:00:00.000Z");
  assert.equal(formatarSlot(inicioParaUtc("2026-12-14T08:00:00-04:00")!, "2026-12-14T12:30:00Z").inicio, "2026-12-14T09:00:00-03:00");
  for (const ruim of ["2026-02-31T08:00", "amanhã às 8", "2026-12-14", "2026-12-14T25:00", 1765713600000, null]) {
    assert.equal(inicioParaUtc(ruim), null, String(ruim));
  }
});

test("slots formatados para a IA: data, dia da semana, hora e texto em Brasília", () => {
  const s = formatarSlot(SLOTS[0].inicio, SLOTS[0].fim);
  assert.equal(s.inicio, "2026-12-14T09:00:00-03:00");
  assert.equal(s.fim, "2026-12-14T09:30:00-03:00");
  assert.equal(s.inicio_utc, "2026-12-14T12:00:00.000Z", "o instante gravado não muda");
  assert.equal(s.data, "2026-12-14");
  assert.equal(s.hora, "09:00");
  assert.equal(s.duracao_minutos, 30);
  assert.equal(s.dia_semana, "segunda-feira");
  assert.equal(s.exibicao, "segunda-feira, 14/12 às 09:00 (horário de Brasília)");
  // Virada do dia: 23:30 de Brasília é 02:30 UTC do dia seguinte; data, dia da semana e hora seguem Brasília.
  const noite = formatarSlot("2026-12-15T02:30:00Z", "2026-12-15T03:00:00Z");
  assert.deepEqual([noite.data, noite.dia_semana, noite.hora, noite.hora_fim], ["2026-12-14", "segunda-feira", "23:30", "00:00"]);
  assert.equal(noite.exibicao, "segunda-feira, 14/12 às 23:30 (horário de Brasília)");
  const dias = agruparPorDia(SLOTS.map((x) => formatarSlot(x.inicio, x.fim)));
  assert.deepEqual(dias.map((d) => [d.data, d.horarios.length]), [["2026-12-14", 2], ["2026-12-15", 1]]);
});

test("consulta: parâmetros validados e padrões (5 dias, 4 por dia)", () => {
  const ok = validarConsulta(new URLSearchParams("area_caso=trabalhista&duracao_minutos=45"));
  assert.ok(ok.ok && ok.args.p_area === "trabalhista" && ok.args.p_duracao === 45 && ok.args.p_dias === 5 && ok.args.p_por_dia === 4);
  const tel = validarConsulta(new URLSearchParams("telefone=%2B55%2065%2099999-1234"));
  assert.ok(tel.ok && tel.args.p_telefone === "5565999991234" && tel.args.p_area === null);
  for (const q of ["", "area_caso=penal", "advogado_id=1", "telefone=123", "area_caso=civil&dias=0", "area_caso=civil&duracao_minutos=10", "area_caso=civil&por_dia=x"]) {
    assert.equal(validarConsulta(new URLSearchParams(q)).ok, false, q);
  }
});

test("agendamento: contrato da IA, dados_extras só com o necessário (LGPD)", () => {
  const r = validarAgendamento({ ...PEDIDO, campo_futuro: 1 });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.pedido.telefone, "5565999991234");
  assert.equal(r.pedido.data_hora_inicio, "2026-12-14T12:00:00.000Z");
  assert.equal(r.pedido.link_reuniao, "https://meet.google.com/abc-defg-hij");
  assert.equal(r.pedido.campanha_nome, "Execução fiscal — dezembro");
  assert.equal(JSON.stringify(r.pedido).includes("cpf_socio"), false, "o resto de dados_extras não segue");
  const doExtra = validarAgendamento({ ...PEDIDO, area_caso: undefined, dados_extras: { tipo_caso: "previdenciario" } });
  assert.ok(doExtra.ok && doExtra.pedido.area_caso === "previdenciario");
  const ruins: Record<string, unknown>[] = [
    { telefone: "6599991234" }, { nome: "" }, { lead_id: "x" }, { advogado_id: "1" }, { area_caso: "penal" },
    { data_hora_inicio: "amanhã" }, { duracao_minutos: 10 }, { duracao_minutos: "30" }, { dados_extras: [] },
    { link_reuniao: "http://inseguro.com" }, { empresa: "x".repeat(201) }, { resumo_conversa: 1 },
  ];
  for (const r2 of ruins) assert.equal(validarAgendamento({ ...PEDIDO, ...r2 }).ok, false, JSON.stringify(r2));
  assert.equal(validarAgendamento([]).ok, false);
});

test("motivos do banco viram status HTTP úteis para a IA", () => {
  assert.equal(respostaDeMotivo({ ok: false, motivo: "ocupado" }).status, 409);
  assert.equal(respostaDeMotivo({ ok: false, motivo: "indisponivel", detalhe: "almoco" }).corpo.detalhe, "almoco");
  const dono = respostaDeMotivo({ ok: false, motivo: "advogado_diferente_do_responsavel", advogado_id: ADV });
  assert.ok(dono.status === 409 && dono.corpo.advogado_id === ADV);
  assert.equal(respostaDeMotivo({ ok: false, motivo: "limite" }).status, 429);
  assert.equal(respostaDeMotivo({ ok: false, motivo: "horario_invalido" }).status, 422);
  assert.equal(respostaDeMotivo(null).status, 500);
});

test("handler: token antes de tudo; sem token forte a função fica fechada", async () => {
  assert.equal((await get("area_caso=civil", { "x-outbound-webhook-token": "errado" }, "203.0.113.1")).status, 401);
  assert.equal((await post(PEDIDO, { "x-outbound-webhook-token": "" }, "203.0.113.1")).status, 401);
  for (let i = 0; i < 25; i++) await get("area_caso=civil", { "x-outbound-webhook-token": "errado" }, "203.0.113.2");
  assert.equal((await get("area_caso=civil", { "x-outbound-webhook-token": "errado" }, "203.0.113.2")).status, 429);
  saidas.length = 0;
  assert.equal((await get("area_caso=civil", {}, "203.0.113.2")).status, 200, "token certo nunca é barrado pelo IP");
  assert.equal((await handler!(new Request("https://edge/outbound-agenda", { method: "PUT" }))).status, 405);
  const antigo = ENV.OUTBOUND_WEBHOOK_TOKEN;
  ENV.OUTBOUND_WEBHOOK_TOKEN = "curto";
  assert.equal((await get("area_caso=civil", { "x-outbound-webhook-token": "curto" })).status, 503);
  ENV.OUTBOUND_WEBHOOK_TOKEN = antigo;
});

test("handler GET: horários livres no fuso de Brasília, agrupados por dia", async () => {
  saidas.length = 0;
  const r = await get("area_caso=tributario_execucao_fiscal&telefone=5565999991234&duracao_minutos=30");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const j = await r.json();
  assert.equal(j.fuso, "America/Sao_Paulo");
  assert.equal(j.total, 3);
  assert.equal(j.horarios[0].inicio, "2026-12-14T09:00:00-03:00");
  assert.equal(j.horarios[0].exibicao, "segunda-feira, 14/12 às 09:00 (horário de Brasília)");
  assert.equal(/cuiab/i.test(JSON.stringify(j)), false, "nenhuma referência a Cuiabá na resposta");
  assert.equal(j.dias.length, 2);
  const chamada = saidas.find((s) => s.url.endsWith("/rpc/crm_outbound_horarios"))!;
  assert.equal(chamada.init.redirect, "error");
  assert.deepEqual(JSON.parse(String(chamada.init.body)), { p_area: "tributario_execucao_fiscal", p_advogado: null, p_telefone: "5565999991234", p_dias: 5, p_duracao: 30, p_por_dia: 4 });
  assert.equal((await get("area_caso=penal")).status, 422);
  respostaHorarios = () => new Response(JSON.stringify({ ok: false, motivo: "advogado_diferente_do_responsavel", advogado_id: ADV }));
  const dono = await get("advogado_id=0b6a0e9e-0000-4000-8000-0000000000ff&telefone=5565999991234");
  assert.equal(dono.status, 409);
  assert.equal((await dono.json()).advogado_id, ADV);
  respostaHorarios = () => new Response("erro", { status: 500 });
  const fora = await get("area_caso=civil");
  assert.equal(fora.status, 503);
  assert.equal(JSON.stringify(await fora.json()).includes("db_http"), false, "sem detalhe interno");
});

test("handler POST: marca a reunião, acorda aviso e Google; duplicado não acorda de novo", async () => {
  saidas.length = 0;
  const r = await post(PEDIDO);
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.equal(j.inicio, "2026-12-14T09:00:00-03:00");
  assert.equal(j.exibicao, "segunda-feira, 14/12 às 09:00 (horário de Brasília)");
  assert.equal(/cuiab/i.test(JSON.stringify(j)), false, "nenhuma referência a Cuiabá na resposta");
  assert.equal(j.aviso_whatsapp, "pendente");
  const rpcBody = JSON.parse(String(saidas.find((s) => s.url.endsWith("/rpc/crm_outbound_agendar_reuniao"))!.init.body));
  assert.equal(rpcBody.p_area_padrao, "tributario");
  assert.equal(rpcBody.p.data_hora_inicio, "2026-12-14T12:00:00.000Z");
  assert.equal("dados_extras" in rpcBody.p, false);
  const aviso = saidas.find((s) => s.url.endsWith("/functions/v1/notificar-reuniao-advogado"))!;
  assert.equal((aviso.init.headers as Record<string, string>)["x-notificacao-token"], ENV.NOTIFICACOES_TOKEN);
  assert.equal(String(aviso.init.body), '{"acao":"processar"}');
  assert.ok(saidas.some((s) => s.url === ENV.N8N_GOOGLE_SYNC_URL));
  assert.ok(saidas.every((s) => s.init.redirect === "error"), "toda saída com redirect: error");

  saidas.length = 0;
  respostaAgendar = () => new Response(JSON.stringify({ ok: true, duplicado: true, inicio: "2026-12-14T12:00:00+00:00", fim: "2026-12-14T12:30:00+00:00", google_calendar: "desativado" }));
  const dup = await post(PEDIDO);
  assert.equal(dup.status, 200);
  assert.equal((await dup.json()).duplicado, true);
  assert.equal(saidas.length, 1, "só a RPC");

  respostaAgendar = () => new Response(JSON.stringify({ ok: false, motivo: "ocupado" }));
  assert.equal((await post(PEDIDO)).status, 409);
  respostaAgendar = () => new Response(JSON.stringify({ ok: false, motivo: "limite" }));
  const lim = await post(PEDIDO);
  assert.equal(lim.status, 429);
  assert.equal(lim.headers.get("retry-after"), "600");
  assert.equal((await post("{quebrado")).status, 400);
  assert.equal((await post({ ...PEDIDO, telefone: "123" })).status, 422);
  assert.equal((await post("x".repeat(70 * 1024), { "content-length": String(70 * 1024) })).status, 413);
});
