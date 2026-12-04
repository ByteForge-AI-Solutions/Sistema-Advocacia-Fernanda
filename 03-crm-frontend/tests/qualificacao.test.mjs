// Qualificação estruturada e rastreamento (v18): campos, URL da campanha, preset e paraRpc. Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/qualificacao.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAMPOS_QUALIFICACAO,
  CAMPO_INFO,
  STATUS_QUALIFICACAO_INFO,
  buscaSemQualificacao,
  fichaDaUrl,
  linhasQualificacao,
  presetExecucaoFiscal,
  qualificacaoDaUrl,
  statusQualificacao,
  validarCampos,
} from "../src/lib/qualificacao-regras.ts";
import { formularioVazio, paraRpc, validarFormulario } from "../src/lib/formularios-regras.ts";

test("Campos: 15 (espelho do CHECK perguntas_campo_valido e da Edge), todos com rótulo e tipo", () => {
  assert.equal(CAMPOS_QUALIFICACAO.length, 15);
  for (const c of CAMPOS_QUALIFICACAO) assert.ok(CAMPO_INFO[c].label && CAMPO_INFO[c].tipos.length > 0, c);
  assert.deepEqual(Object.keys(STATUS_QUALIFICACAO_INFO).sort(), ["indicacao_terceiro", "pendente", "qualificado", "sem_interesse"]);
  assert.equal(statusQualificacao("qualquer"), "pendente");
  assert.equal(statusQualificacao("indicacao_terceiro"), "indicacao_terceiro");
});

test("Salvar como: campo válido, nunca em nome/telefone e uma vez por formulário", () => {
  assert.equal(validarCampos([{ tipo: "texto_curto", campo: "idade" }, { tipo: "multipla_escolha", campo: "melhor_horario" }, { tipo: "texto_longo", campo: null }]), null);
  assert.match(validarCampos([{ tipo: "texto_curto", campo: "cpf" }]) ?? "", /inválido/);
  assert.match(validarCampos([{ tipo: "nome", campo: "razao_social" }]) ?? "", /nome e telefone/);
  assert.match(validarCampos([{ tipo: "texto_curto", campo: "idade" }, { tipo: "texto_curto", campo: "idade" }]) ?? "", /outra pergunta/);
});

test("Link da campanha: só campos conhecidos vão para a qualificação e saem da URL (antes do Pixel)", () => {
  const busca = "?utm_campaign=ef-trf3&razao_social=Empresa%20Teste%20Ltda&numero_processo=0001234-56.2023.4.03.6100&adv=caio-pereira-melo&cpf=52998224725&tribunal=%3Cscript%3E";
  assert.deepEqual(qualificacaoDaUrl(busca), { razao_social: "Empresa Teste Ltda", numero_processo: "0001234-56.2023.4.03.6100" });
  const resto = new URLSearchParams(buscaSemQualificacao(busca));
  assert.equal(resto.get("utm_campaign"), "ef-trf3");
  assert.equal(resto.get("adv"), "caio-pereira-melo");
  assert.ok(!resto.has("razao_social") && !resto.has("numero_processo") && !resto.has("tribunal"));
  assert.equal(buscaSemQualificacao("?razao_social=X"), "");
  assert.equal(fichaDaUrl("?ficha=6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b"), "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b");
  assert.equal(fichaDaUrl("?ficha=../admin"), null);
});

test("Linhas legíveis da qualificação: códigos viram texto; chave desconhecida some", () => {
  const q = { idade: 45, eh_responsavel: "nao", nome_responsavel_terceiro: "Pedro", telefone_responsavel_terceiro: "5566999991111",
    melhor_horario: "manha", numero_processo: "0001234-56.2023.4.03.6100", resumo_fatos: "não aparece" };
  const l = Object.fromEntries(linhasQualificacao(q).map((x) => [x.campo, x.valor]));
  assert.deepEqual(l, { idade: "45 anos", eh_responsavel: "Não (indicou outra pessoa)", nome_responsavel_terceiro: "Pedro",
    telefone_responsavel_terceiro: "(66) 99999-1111", numero_processo: "0001234-56.2023.4.03.6100", melhor_horario: "Manhã" });
  assert.deepEqual(linhasQualificacao(q, "processo").map((x) => x.campo), ["numero_processo"]);
  assert.deepEqual(linhasQualificacao(null), []);
});

test("Preset Execução Fiscal: válido, com nome/telefone, campos únicos, sem promessa (OAB) e o campo vai na RPC", () => {
  let n = 0;
  const f = { ...formularioVazio(), ...presetExecucaoFiscal(() => `k${n++}`) };
  assert.equal(validarFormulario(f), null);
  assert.equal(validarCampos(f.perguntas), null);
  assert.equal(f.area_juridica, "tributario");
  assert.equal(f.status, "rascunho", "o modelo não publica sozinho");
  assert.ok(f.perguntas.some((p) => p.tipo === "nome") && f.perguntas.some((p) => p.tipo === "telefone"));
  const resp = f.perguntas.find((p) => p.campo === "eh_responsavel");
  assert.deepEqual(resp.opcoes.filter((o) => o.desqualifica).map((o) => o.rotulo), ["Não tenho interesse"]);
  assert.ok(!/R\$|%|garant|com certeza/i.test(JSON.stringify(f)), "sem valores nem promessa de resultado");
  const rpc = paraRpc(f);
  assert.deepEqual(rpc.p_perguntas.map((p) => p.campo), [null, null, "razao_social", "idade", "eh_responsavel", "nome_responsavel_terceiro",
    "telefone_responsavel_terceiro", "conhecimento_previo", "interesse_analise", "melhor_horario"]);
  assert.ok(rpc.p_perguntas.every((p) => p.tipo !== "nome" && p.tipo !== "telefone" || p.campo === null));
});
