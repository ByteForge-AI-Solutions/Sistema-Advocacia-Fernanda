// Regras puras dos formulários (v14) e do aviso de reunião (v15), sem rede. Dados fictícios.
// Uso: node --test 02-backend-integracao/supabase/functions/_shared/formularios.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { fbcDe, linhaPlanilha, linkWhatsapp, montarEventoLeadSite, planilhaPermitida, urlDaPagina, validarPedidoFormulario } from "./formularios.ts";
import { corpoWhatsapp, montarMensagem, ONDE_REUNIAO_IA, quando, quandoBrasilia, variaveisAviso } from "../notificar-reuniao-advogado/mensagem.ts";

const SESSAO = "sessao_ficticia_0123456789abcdefghijk";
const PERG = "0b6a0e9e-0000-4000-8000-000000000001";

test("Pedido do formulário: corpo estrito por ação", () => {
  assert.deepEqual(validarPedidoFormulario({ acao: "carregar", slug: "divida-receita" }), { acao: "carregar", slug: "divida-receita" });
  assert.ok("erro" in validarPedidoFormulario({ acao: "carregar", slug: "../../etc" }));
  assert.ok("erro" in validarPedidoFormulario({ acao: "carregar", slug: "ok-slug", extra: 1 }));
  assert.ok("erro" in validarPedidoFormulario({ acao: "visita", slug: "ok-slug", sessao: SESSAO, origem: { telefone: "5566999990000" } }), "origem só com UTM/clids");
  assert.ok("erro" in validarPedidoFormulario({ acao: "progresso", sessao: "curta", etapa: 1 }));
  assert.ok("erro" in validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { nao_uuid: "x" } }));
  assert.ok("erro" in validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: 1 } }));
  assert.ok("erro" in validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "x".repeat(3001) } }));
  const ok = validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, fbp: "fb.1.1764594309000.1234567890" });
  assert.ok(!("erro" in ok) && ok.acao === "enviar" && ok.fbp === "fb.1.1764594309000.1234567890");
  const fbpRuim = validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, fbp: "<script>" });
  assert.ok(!("erro" in fbpRuim) && fbpRuim.acao === "enviar" && fbpRuim.fbp === null && fbpRuim.adv === null);
  // v16: link individual do advogado (adv ou advogado_slug), mesmo formato do CHECK do banco.
  const comAdv = validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, adv: "caio-pereira-melo" });
  assert.ok(!("erro" in comAdv) && comAdv.acao === "enviar" && comAdv.adv === "caio-pereira-melo");
  const comSlug = validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, advogado_slug: "karolina-kedma-araujo" });
  assert.ok(!("erro" in comSlug) && comSlug.acao === "enviar" && comSlug.adv === "karolina-kedma-araujo");
  for (const ruim of ["Caio", "../admin", "caio;drop", "x".repeat(81), 123])
    assert.ok("erro" in validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, adv: ruim }), String(ruim));
});

test("CAPI do formulário: Lead de site só com ids técnicos; test_event_code quando configurado", () => {
  const corpo = montarEventoLeadSite({
    eventId: "formlead_0123456789abcdef0123456789abcdef", eventTime: 1796130309, sourceUrl: "https://crm.exemplo.com.br/f/divida",
    ip: "203.0.113.7", userAgent: "Mozilla/5.0", fbclid: "IwAR-teste_1", fbp: "fb.1.1764594309000.123456", primeiraVisitaMs: 1796130000000,
    testCode: "TEST12345",
  });
  const e = (corpo.data as Record<string, unknown>[])[0];
  assert.equal(e.event_name, "Lead");
  assert.equal(e.action_source, "website");
  assert.deepEqual(Object.keys(e.user_data as object).sort(), ["client_ip_address", "client_user_agent", "fbc", "fbp"]);
  assert.equal((e.user_data as Record<string, string>).fbc, "fb.1.1796130000000.IwAR-teste_1");
  assert.equal(corpo.test_event_code, "TEST12345");
  assert.ok(!JSON.stringify(corpo).match(/Maria|5566|tribut|relato/i), "sem nome, telefone, área ou relato");
  assert.equal("test_event_code" in montarEventoLeadSite({ ...{ eventId: "x", eventTime: 1, sourceUrl: null, ip: null, userAgent: null,
    fbclid: null, fbp: null, primeiraVisitaMs: 0 }, testCode: "javascript:1" }), false);
  assert.equal(fbcDe("<x>", 1), null);
  assert.equal(urlDaPagina("https://crm.exemplo.com.br", "divida"), "https://crm.exemplo.com.br/f/divida");
  assert.equal(urlDaPagina("http://inseguro", "divida"), null);
});

test("Google Sheets: só Web App do Apps Script (anti-SSRF) e linha sem respostas, com proteção de fórmula", () => {
  assert.ok(planilhaPermitida("https://script.google.com/macros/s/AKfycbx_teste_1234567890abcdef/exec"));
  for (const u of ["https://script.google.com.evil.com/macros/s/AKfycbx_teste_1234567890abcdef/exec",
    "http://script.google.com/macros/s/AKfycbx_teste_1234567890abcdef/exec", "https://script.google.com/macros/s/curto/exec",
    "https://script.google.com/macros/s/AKfycbx_teste_1234567890abcdef/exec?x=1", "https://169.254.169.254/latest", null]) {
    assert.equal(planilhaPermitida(u), false, String(u));
  }
  const linha = linhaPlanilha({ criado_em: "2026-12-02", slug: "divida", status: "qualificado", nome: "=HYPERLINK(\"x\")", telefone: "5566998765432",
    utm: { source: "google", medium: null, campaign: "+camp", content: null } });
  assert.deepEqual(Object.keys(linha).sort(), ["data", "formulario", "nome", "status", "telefone", "utm_campaign", "utm_content", "utm_medium", "utm_source"]);
  assert.equal(linha.nome, "'=HYPERLINK(\"x\")");
  assert.equal(linha.utm_campaign, "'+camp");
});

test("Link do WhatsApp: número validado e mensagem com {nome} e {ref}", () => {
  const url = linkWhatsapp("55 (66) 99999-0000", "Olá! Sou {nome}. [Ref: {ref}]", "Maria Lead", "AB12CD");
  assert.equal(url, `https://wa.me/5566999990000?text=${encodeURIComponent("Olá! Sou Maria. [Ref: AB12CD]")}`);
  assert.equal(linkWhatsapp("123", "x", null, null), null);
  assert.equal(linkWhatsapp(null, "x", null, null), null);
});

const AVISO = {
  advogado_nome: "Caio Pereira Melo", inicio: "2026-12-14T14:00:00Z", fim: "2026-12-14T15:00:00Z",
  cliente_nome: "Cliente\nTeste", cliente_telefone: "5566900000000", area: "tributario", canal: "google_meet",
  local_ou_link: "https://meet.google.com/abc-defg-hij",
};

test("Aviso de reunião: quando (dia da semana e horário de Brasília), cliente, área e onde", () => {
  assert.equal(quando(AVISO.inicio, AVISO.fim), "segunda-feira, 14/12/2026, das 11:00 às 12:00");
  const texto = montarMensagem(AVISO);
  for (const trecho of ["Olá, Caio!", "Quando: segunda-feira, 14/12/2026, das 11:00 às 12:00", "Cliente: Cliente Teste — +55 (66) 90000-0000",
    "Área / assunto: Direito Tributário", "Onde: Google Meet / Videoconferência — https://meet.google.com/abc-defg-hij"]) {
    assert.ok(texto.includes(trecho), `falta: ${trecho}`);
  }
  const vars = variaveisAviso(AVISO);
  assert.equal(vars.length, 5);
  assert.ok(vars.every((v) => !/[\n\t]/.test(v)), "variáveis de template sem quebra de linha (exigência da Meta)");
  assert.equal(variaveisAviso({ ...AVISO, canal: "presencial", local_ou_link: "Rua A, 10" })[4], "Presencial no escritório — Rua A, 10");
});

test("Aviso de reunião (v24): reunião da prospecção traz empresa e tipo de caso, ainda com 5 variáveis", () => {
  const vars = variaveisAviso({ ...AVISO, empresa: "Empresa\nExemplo Ltda", tipo_caso: "tributario_execucao_fiscal" });
  assert.equal(vars.length, 5);
  assert.equal(vars[2], "Cliente Teste (Empresa Exemplo Ltda) — +55 (66) 90000-0000");
  assert.equal(vars[3], "Direito Tributário — Tributário / Execução Fiscal");
  assert.equal(variaveisAviso({ ...AVISO, tipo_caso: "outro" })[3], "Direito Tributário", "\"Outro\" não polui a área");
  assert.equal(variaveisAviso({ ...AVISO, tipo_caso: "inventado" })[3], "Direito Tributário");
  assert.ok(montarMensagem({ ...AVISO, empresa: "Empresa Exemplo Ltda" }).includes("Cliente: Cliente Teste (Empresa Exemplo Ltda)"));
});

test("Aviso de reunião (v25/v26): reunião da Cláudia só no horário de Brasília, WhatsApp e instrução de contato", () => {
  const ia = { ...AVISO, empresa: "Empresa Exemplo Ltda", tipo_caso: "tributario_execucao_fiscal", agendado_pela_ia: true };
  const vars = variaveisAviso(ia);
  assert.equal(vars.length, 5, "o template aprovado na Meta continua com 5 variáveis");
  assert.ok(vars.every((v) => !/[\n\t]/.test(v) && !/ {5,}/.test(v)), "variáveis aceitas pela Meta");
  assert.equal(vars[1], "segunda-feira, 14/12/2026, das 11:00 às 12:00, horário de Brasília");
  assert.equal(vars[2], "Cliente Teste (Empresa Exemplo Ltda) — +55 (66) 90000-0000", "telefone do cliente no aviso");
  assert.equal(vars[4], "WhatsApp — entre em contato com o cliente pelo WhatsApp no horário agendado");
  assert.equal(vars[4], ONDE_REUNIAO_IA);
  assert.ok(!vars.join(" ").includes("meet.google.com"), "a preferência Google Meet do advogado não vale para a reunião da IA");
  const texto = montarMensagem(ia);
  assert.ok(texto.includes("Quando: segunda-feira, 14/12/2026, das 11:00 às 12:00, horário de Brasília"));
  assert.equal(/cuiab/i.test(texto), false, "nenhuma referência a Cuiabá no aviso");
  assert.ok(texto.includes("Onde: WhatsApp — entre em contato com o cliente pelo WhatsApp no horário agendado"));
  // Virada do dia: data e horário de Brasília (o instante gravado não muda).
  assert.equal(quandoBrasilia("2026-12-15T02:30:00Z", "2026-12-15T03:00:00Z"),
    "segunda-feira, 14/12/2026, das 23:30 às 00:00, horário de Brasília");
  assert.equal(quandoBrasilia("2026-12-15T03:30:00Z", null), "terça-feira, 15/12/2026, às 00:30, horário de Brasília");
  // Demais reuniões: sem mudança (horário de Brasília e canal/link do advogado).
  for (const comum of [AVISO, { ...AVISO, agendado_pela_ia: false }, { ...AVISO, agendado_pela_ia: null }]) {
    const v = variaveisAviso(comum);
    assert.equal(v[1], "segunda-feira, 14/12/2026, das 11:00 às 12:00");
    assert.equal(v[4], "Google Meet / Videoconferência — https://meet.google.com/abc-defg-hij");
  }
});

test("Aviso de reunião: template aprovado quando configurado; senão texto", () => {
  const t = corpoWhatsapp("5566999001122", AVISO, "aviso_reuniao_advogado");
  assert.equal(t.type, "template");
  assert.equal(((t.template as Record<string, unknown>).components as { parameters: unknown[] }[])[0].parameters.length, 5);
  const txt = corpoWhatsapp("5566999001122", AVISO, null);
  assert.equal(txt.type, "text");
  assert.equal(corpoWhatsapp("5566999001122", AVISO, "Nome Inválido!").type, "text", "nome de template fora do padrão é ignorado");
});
