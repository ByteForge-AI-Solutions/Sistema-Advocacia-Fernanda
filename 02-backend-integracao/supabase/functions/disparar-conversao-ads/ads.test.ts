// Testes das regras de envio de conversões (v13), sem rede. Dados fictícios.
// Uso: node --test 02-backend-integracao/supabase/functions/disparar-conversao-ads/ads.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EVENTO_META,
  acaoGoogle,
  buscarAds,
  dataGoogle,
  hostAdsPermitido,
  montarConversaoGoogle,
  montarEventoMeta,
  resultadoHttp,
  type ConfigAds,
  type ConversaoFila,
} from "./ads.ts";
import { extrairOrigemMensagem, gerarRefCode, validarClique } from "../_shared/atribuicao.ts";

const CFG: ConfigAds = {
  meta_pixel_id: "123456789012", meta_waba_id: "987654321098", meta_ativo: true,
  google_customer_id: "1234567890", google_conversion_action_id: "555", google_conversion_action_lead_id: "444",
  google_ativo: true, enviar_valor: false,
};
const PII = ["Fulano de Tal", "5566999990000", "529.982.247-25", "Relato do caso", "tributario", "execução fiscal da Receita"];
// Linha "suja", como se o banco devolvesse colunas a mais: nada disso pode sair.
const linha = (evento: ConversaoFila["evento"], plataforma: ConversaoFila["plataforma"], valor: number | null = null) => ({
  id: "0b6a0e9e-0000-4000-8000-000000000001", plataforma, click_id: plataforma === "meta" ? "ARAkLk-ctwa_1" : "EAIaIQ-gclid_1",
  evento, valor_conversao: valor, event_id: "lead_0123456789abcdef0123456789abcdef", criado_em: "2026-12-01T13:05:09.000Z",
  nome_cliente: PII[0], telefone: PII[1], cpf: PII[2], resumo_fatos: PII[3], area_identificada: PII[4], mensagem: PII[5],
}) as ConversaoFila;

function chavesProfundas(o: unknown, prefixo = ""): string[] {
  if (!o || typeof o !== "object") return [];
  return Object.entries(o).flatMap(([k, v]) => [prefixo + k, ...chavesProfundas(Array.isArray(v) ? v[0] : v, `${prefixo}${k}.`)]);
}

test("Meta CAPI: só ids do clique/evento; nenhum dado pessoal ou jurídico, mesmo com a linha 'suja'", () => {
  for (const evento of ["Lead", "ContractClosed"] as const) {
    const corpo = montarEventoMeta(linha(evento, "meta", 5000), CFG);
    const texto = JSON.stringify(corpo);
    for (const p of PII) assert.ok(!texto.includes(p), `vazou ${p}`);
    assert.deepEqual(chavesProfundas(corpo).sort(), [
      "data", "data.action_source", "data.event_id", "data.event_name", "data.event_time", "data.messaging_channel",
      "data.user_data", "data.user_data.ctwa_clid", "data.user_data.whatsapp_business_account_id",
      ...(evento === "ContractClosed" ? ["data.custom_data", "data.custom_data.currency", "data.custom_data.value"] : []),
    ].sort());
    const e = (corpo.data as Record<string, unknown>[])[0];
    assert.equal(e.event_name, EVENTO_META[evento]);
    assert.equal(e.action_source, "business_messaging");
    assert.equal(e.event_time, 1796130309); // 2026-12-01T13:05:09Z
  }
});

test("Valor do contrato só sai com enviar_valor ligado", () => {
  const sem = montarEventoMeta(linha("ContractClosed", "meta", 5000), CFG);
  assert.deepEqual((sem.data as Record<string, unknown>[])[0].custom_data, { currency: "BRL", value: 0 });
  const com = montarEventoMeta(linha("ContractClosed", "meta", 5000), { ...CFG, enviar_valor: true });
  assert.deepEqual((com.data as Record<string, unknown>[])[0].custom_data, { currency: "BRL", value: 5000 });
  assert.equal("conversionValue" in (montarConversaoGoogle(linha("ContractClosed", "google", 5000), CFG).conversions as object[])[0], false);
  const g = (montarConversaoGoogle(linha("ContractClosed", "google", 5000), { ...CFG, enviar_valor: true }).conversions as Record<string, unknown>[])[0];
  assert.equal(g.conversionValue, 5000);
  assert.equal(g.currencyCode, "BRL");
});

test("Google Ads: gclid, ação certa por evento, data no formato da API e orderId = event_id", () => {
  const corpo = montarConversaoGoogle(linha("Lead", "google"), CFG);
  const texto = JSON.stringify(corpo);
  for (const p of PII) assert.ok(!texto.includes(p), `vazou ${p}`);
  const c = (corpo.conversions as Record<string, unknown>[])[0];
  assert.deepEqual(Object.keys(c).sort(), ["conversionAction", "conversionDateTime", "gclid", "orderId"]);
  assert.equal(c.conversionAction, "customers/1234567890/conversionActions/444", "Lead usa a ação de lead");
  assert.equal(acaoGoogle(linha("ContractClosed", "google"), CFG), "customers/1234567890/conversionActions/555");
  assert.equal(acaoGoogle(linha("Lead", "google"), { ...CFG, google_conversion_action_lead_id: null }), "customers/1234567890/conversionActions/555");
  assert.equal(c.conversionDateTime, "2026-12-01 13:05:09+00:00");
  assert.equal(dataGoogle("2026-01-02T03:04:05Z"), "2026-01-02 03:04:05+00:00");
  assert.equal(corpo.partialFailure, true);
});

test("Código de teste da Meta só entra se tiver o formato TEST...", () => {
  assert.equal(montarEventoMeta(linha("Lead", "meta"), CFG, "TEST12345").test_event_code, "TEST12345");
  assert.equal("test_event_code" in montarEventoMeta(linha("Lead", "meta"), CFG, "https://x"), false);
});

test("Anti-SSRF: só HTTPS nos 3 hosts das APIs; nada de porta, usuário, http ou host parecido", async () => {
  assert.ok(hostAdsPermitido("https://graph.facebook.com/v23.0/1/events"));
  assert.ok(hostAdsPermitido("https://googleads.googleapis.com/v22/customers/1:uploadClickConversions"));
  assert.ok(hostAdsPermitido("https://oauth2.googleapis.com/token"));
  for (const u of ["http://graph.facebook.com/x", "https://graph.facebook.com.evil.com/x", "https://evil.com/graph.facebook.com",
    "https://graph.facebook.com:8443/x", "https://user:pw@graph.facebook.com/x", "https://169.254.169.254/latest", "nao-e-url"]) {
    assert.equal(hostAdsPermitido(u), false, u);
  }
  const original = globalThis.fetch;
  let chamado = false;
  const inits: RequestInit[] = [];
  globalThis.fetch = (async (_u: unknown, init: RequestInit) => {
    chamado = true;
    inits.push(init);
    return new Response("{}");
  }) as typeof fetch;
  try {
    await assert.rejects(buscarAds("https://evil.example/x", {}, 1000), /destino_nao_permitido/);
    assert.equal(chamado, false, "host fora da lista nem chega ao fetch");
    await buscarAds("https://graph.facebook.com/v23.0/1/events", { method: "POST" }, 1234.7);
    assert.equal(inits[0].redirect, "error");
  } finally {
    globalThis.fetch = original;
  }
});

test("Resultado HTTP: 2xx enviado; 408/429/5xx tenta depois; 4xx é erro definitivo", () => {
  assert.equal(resultadoHttp(200), "enviado");
  assert.equal(resultadoHttp(429), "reagendar");
  assert.equal(resultadoHttp(503), "reagendar");
  assert.equal(resultadoHttp(400), "erro");
  assert.equal(resultadoHttp(401), "erro");
});

test("Origem da mensagem: referral do anúncio e [Ref: XXXXXX]; o texto da mensagem nunca vem junto", () => {
  const o = extrairOrigemMensagem({
    from: "5566999990000", type: "text", text: { body: "Olá, tenho uma execução fiscal" },
    referral: { ctwa_clid: "ARAkLk-ctwa_1", source_id: "120210000000001", source_type: "ad", headline: "Dívida\ncom a Receita?" },
  });
  assert.deepEqual(o, { ctwaClid: "ARAkLk-ctwa_1", adId: "120210000000001", headline: "Dívida com a Receita?", refCode: null });
  assert.deepEqual(extrairOrigemMensagem({ type: "text", text: { body: "Oi! [Ref: ab2cd3] quero ajuda" } }),
    { ctwaClid: null, adId: null, headline: null, refCode: "AB2CD3" });
  assert.equal(extrairOrigemMensagem({ type: "text", text: { body: "Oi, meu CPF é 529.982.247-25" } }), null);
  assert.equal(extrairOrigemMensagem({ type: "text", referral: { ctwa_clid: "<script>" } }), null, "clid com caractere inválido é ignorado");
  assert.equal(extrairOrigemMensagem({ type: "image", referral: { ctwa_clid: "x".repeat(501) } }), null);
  assert.equal(extrairOrigemMensagem(null), null);
});

test("Clique da landing: corpo estrito, gclid válido, UTMs curtas e sem HTML", () => {
  assert.ok("dados" in validarClique({ gclid: "EAIaIQ-gclid_1", utm_campaign: "execucao-fiscal" }));
  assert.deepEqual(validarClique({ gclid: "EAIaIQ", telefone: "5566999990000" }), { erro: "Campo não permitido." });
  assert.ok("erro" in validarClique({ gclid: "x y" }));
  assert.ok("erro" in validarClique({ gclid: "EAI", utm_source: "<img src=x>" }));
  assert.ok("erro" in validarClique({ gclid: "EAI", utm_campaign: "x".repeat(151) }));
  assert.ok("erro" in validarClique([]));
});

test("Código curto: 6 símbolos do alfabeto sem ambiguidade", () => {
  const codigo = gerarRefCode();
  assert.match(codigo, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(gerarRefCode((b) => b.fill(255)), "999999");
});
