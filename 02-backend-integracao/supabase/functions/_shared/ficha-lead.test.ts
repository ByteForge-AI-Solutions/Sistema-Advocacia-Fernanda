// Regras puras do lead novo (v18): qualificação aceita e aviso no WhatsApp do advogado. Sem rede.
// Uso: node --test 02-backend-integracao/supabase/functions/_shared/ficha-lead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { CAMPOS_QUALIFICACAO, corpoAvisoLead, linkCrm, montarMensagemLead, validarQualificacao, variaveisAvisoLead, type AvisoLead } from "./ficha-lead.ts";
import { validarPedidoFormulario } from "./formularios.ts";

const SESSAO = "sessao_ficticia_0123456789abcdefghijk";
const PERG = "0b6a0e9e-0000-4000-8000-000000000001";
const FICHA = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";

test("Qualificação: lista fechada (15 campos, espelho do banco); sem HTML, controle ou texto longo", () => {
  assert.equal(CAMPOS_QUALIFICACAO.length, 15);
  assert.deepEqual(validarQualificacao({ idade: 45, razao_social: " Empresa Teste Ltda ", cidade: "" }), { idade: "45", razao_social: "Empresa Teste Ltda" });
  assert.equal(validarQualificacao(undefined), null);
  assert.equal(validarQualificacao({ cidade: "  " }), null);
  for (const ruim of [{ relato: "x" }, { cpf: "52998224725" }, { tribunal: "<b>TRF3</b>" }, { cidade: "a\u0000b" }, { exequente: "x".repeat(201) },
    { idade: 4.5 }, { idade: { x: 1 } }, ["idade"], "idade"]) {
    assert.ok(validarQualificacao(ruim) !== null && "erro" in (validarQualificacao(ruim) as object), JSON.stringify(ruim));
  }
});

test("Pedido de envio (v18): qualificação em objeto ou em campos soltos; o objeto vence; inválida = erro", () => {
  const p = validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, idade: "40", cidade: "Sinop",
    qualificacao: { idade: "41", eh_responsavel: "Sou o responsável" } });
  assert.ok(!("erro" in p) && p.acao === "enviar");
  assert.deepEqual(p.qualificacao, { idade: "41", cidade: "Sinop", eh_responsavel: "Sou o responsável" });
  const sem = validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" } });
  assert.ok(!("erro" in sem) && sem.acao === "enviar" && sem.qualificacao === null);
  assert.ok("erro" in validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, qualificacao: "idade=40" }));
  assert.ok("erro" in validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, qualificacao: { resumo_fatos: "x" } }));
  assert.ok("erro" in validarPedidoFormulario({ acao: "visita", slug: "ok-slug", sessao: SESSAO, origem: {}, idade: "40" }), "só o envio aceita qualificação");
});

const AVISO: AvisoLead = {
  ficha_id: FICHA, whatsapp: "5566991110000", area: "tributario", formulario: "Diagnóstico de dívida",
  qualificacao: { idade: 45, razao_social: "Empresa Teste Ltda", cidade: "Sinop", eh_responsavel: "sim", conhecimento_previo: "nao_sabia",
    interesse_analise: "sim", melhor_horario: "tarde", numero_processo: "0001234-56.2023.4.03.6100", tribunal: "TRF1" },
  status_qualificacao: "qualificado", canal: "google_ads", campanha: "execucao-fiscal", fonte: "google",
};
const CLIENTE = { nome: "Maria\nLead", telefone: "5566998765432" };

test("Aviso de lead: cliente, wa.me, perfil, qualificação, origem e link do CRM (sem relato)", () => {
  const crm = linkCrm("https://crm.exemplo.com.br", FICHA);
  assert.equal(crm, `https://crm.exemplo.com.br/painel/leads?ficha=${FICHA}`);
  const v = variaveisAvisoLead(AVISO, CLIENTE, crm);
  assert.equal(v.length, 6);
  assert.deepEqual(v.slice(0, 3), ["Maria Lead — +55 (66) 99876-5432", "https://wa.me/5566998765432", "45 anos · Empresa Teste Ltda · Sinop"]);
  assert.equal(v[3], "Qualificado — é o responsável; não sabia do processo; quer a análise; melhor horário: tarde; processo 0001234-56.2023.4.03.6100 (TRF1)");
  assert.equal(v[4], 'Formulário "Diagnóstico de dívida" · Google Ads · campanha execucao-fiscal · Direito Tributário');
  assert.ok(v.every((x) => !/[\n\r]/.test(x)), "variáveis de template em linha única");
  const texto = montarMensagemLead(AVISO, CLIENTE, crm);
  assert.ok(texto.startsWith("🔔 Novo lead para você.") && texto.includes(`🔗 CRM: ${crm}`));
  const vazio = variaveisAvisoLead({ ...AVISO, qualificacao: null, status_qualificacao: null, formulario: null, canal: null, campanha: null, area: null },
    { nome: null, telefone: null }, null);
  assert.deepEqual(vazio, ["Lead — não informado", "não informado", "não informado", "Pendente", "não informada", "abra o CRM em Leads por advogado"]);
});

test("Aviso de lead: link do CRM só https e só para id válido; template quando configurado, senão texto", () => {
  assert.equal(linkCrm("http://crm.exemplo.com.br", FICHA), null);
  assert.equal(linkCrm("https://crm.exemplo.com.br/x", FICHA), null);
  assert.equal(linkCrm("https://evil.example/@crm", FICHA), null);
  assert.equal(linkCrm("https://crm.exemplo.com.br", "../admin"), null);
  assert.equal(linkCrm(null, FICHA), null);
  const tpl = corpoAvisoLead(AVISO, CLIENTE, null, "aviso_lead_novo");
  assert.equal(tpl.type, "template");
  assert.equal((tpl.template as { components: { parameters: unknown[] }[] }).components[0].parameters.length, 6);
  const txt = corpoAvisoLead(AVISO, CLIENTE, null, "nome inválido!");
  assert.equal(txt.type, "text");
  assert.equal(txt.to, "5566991110000");
  assert.equal((corpoAvisoLead(AVISO, CLIENTE, null, "aviso_lead_novo", "xx-evil") as { template: { language: { code: string } } }).template.language.code, "pt_BR");
});
