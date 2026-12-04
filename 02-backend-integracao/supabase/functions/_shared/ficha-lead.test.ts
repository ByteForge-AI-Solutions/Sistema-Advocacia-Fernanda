// Regras puras do lead novo (v18): qualificação aceita (lista fechada). Sem rede.
// Uso: node --test 02-backend-integracao/supabase/functions/_shared/ficha-lead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fichaLead from "./ficha-lead.ts";
import { CAMPOS_DIAGNOSTICO, CAMPOS_QUALIFICACAO, validarQualificacao } from "./ficha-lead.ts";
import { validarPedidoFormulario } from "./formularios.ts";

const SESSAO = "sessao_ficticia_0123456789abcdefghijk";
const PERG = "0b6a0e9e-0000-4000-8000-000000000001";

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

test("Ficha só no CRM: o módulo não monta mais aviso de WhatsApp para o advogado", () => {
  assert.deepEqual(Object.keys(fichaLead).sort(), ["CAMPOS_DIAGNOSTICO", "CAMPOS_PERFIL", "CAMPOS_QUALIFICACAO", "validarQualificacao"]);
});

test("Diagnóstico tributário (v19): os 8 campos e a classificação não entram pelo link nem pelo corpo (prioridade não se forja)", () => {
  assert.equal(CAMPOS_DIAGNOSTICO.length, 8);
  assert.ok(CAMPOS_DIAGNOSTICO.every((k) => !(CAMPOS_QUALIFICACAO as readonly string[]).includes(k)), "listas separadas");
  for (const k of [...CAMPOS_DIAGNOSTICO, "prioridade_diagnostico", "classificacao_diagnostico"]) {
    const q = validarQualificacao({ [k]: "alta" });
    assert.ok(q !== null && "erro" in q, `qualificacao.${k}`);
    assert.ok("erro" in validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Maria" }, [k]: "alta" }), `corpo.${k}`);
  }
  const ok = validarPedidoFormulario({ acao: "enviar", sessao: SESSAO, respostas: { [PERG]: "Contas bloqueadas ou bens penhorados." } });
  assert.ok(!("erro" in ok) && ok.acao === "enviar" && ok.qualificacao === null, "as respostas do diagnóstico seguem em 'respostas'");
});
