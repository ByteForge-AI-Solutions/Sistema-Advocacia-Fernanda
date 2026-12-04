// Qualificação estruturada e rastreamento (v18/v19): campos, URL da campanha, presets, diagnóstico e paraRpc. Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/qualificacao.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAMPOS_DIAGNOSTICO,
  CAMPOS_QUALIFICACAO,
  CAMPOS_SALVAR_COMO,
  CAMPO_INFO,
  CODIGOS,
  DIAGNOSTICO_TRIBUTARIO,
  PRIORIDADE_DIAGNOSTICO_INFO,
  STATUS_DIAGNOSTICO_DESCRICAO,
  classificacaoDiagnostico,
  STATUS_QUALIFICACAO_INFO,
  buscaSemQualificacao,
  fichaDaUrl,
  linhasQualificacao,
  presetDiagnosticoTributario,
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

test("Diagnóstico tributário (v19): 8 campos no 'Salvar como', nunca no link da campanha", () => {
  assert.equal(CAMPOS_DIAGNOSTICO.length, 8);
  assert.equal(CAMPOS_SALVAR_COMO.length, 23);
  for (const c of CAMPOS_DIAGNOSTICO) {
    assert.equal(CAMPO_INFO[c].grupo, "diagnostico");
    assert.deepEqual(CAMPO_INFO[c].tipos, ["multipla_escolha"]);
    assert.ok(Object.keys(CODIGOS[c] ?? {}).length >= 4, `${c}: códigos com rótulo`);
  }
  assert.equal(validarCampos(CAMPOS_DIAGNOSTICO.map((campo) => ({ tipo: "multipla_escolha", campo }))), null);
  const busca = "?situacao_divida=bloqueio_penhora&prazo_resolucao=imediato&prioridade_diagnostico=alta&razao_social=Empresa";
  assert.deepEqual(qualificacaoDaUrl(busca), { razao_social: "Empresa" }, "prioridade não se escolhe pela URL");
});

test("Preset Diagnóstico de Dívidas Tributárias: as 8 perguntas oficiais na ordem, obrigatórias, salvas no campo certo", () => {
  let n = 0;
  const f = { ...formularioVazio(), ...presetDiagnosticoTributario(() => `k${n++}`) };
  assert.equal(validarFormulario(f), null);
  assert.equal(validarCampos(f.perguntas), null);
  assert.deepEqual([f.area_juridica, f.status, f.pontuacao_minima, f.regras.length], ["tributario", "rascunho", 0, 0]);
  assert.equal(f.titulo, "Sua empresa possui dívidas tributárias?");
  assert.notEqual(f.slug, "diagnostico-divida-tributaria", "não colide com o formulário oficial");
  assert.deepEqual(f.perguntas.slice(0, 8).map((p) => p.texto_pergunta), [
    "Qual é o tipo de dívida da sua empresa?", "Qual é o valor aproximado da dívida tributária?", "Qual é o regime tributário da empresa?",
    "Qual é a situação atual da dívida?", "Qual é o maior problema causado por essa dívida?", "Qual resultado você busca?",
    "Quem toma as decisões financeiras da empresa?", "Quando pretende resolver essa situação?"]);
  assert.deepEqual(f.perguntas.map((p) => p.tipo).slice(8), ["nome", "telefone"]);
  assert.deepEqual(f.perguntas.slice(0, 8).map((p) => p.opcoes.length), [5, 6, 4, 5, 5, 5, 4, 4]);
  assert.deepEqual(f.perguntas[1].opcoes.map((o) => o.rotulo), ["Até R$ 50 mil.", "De R$ 50 mil a R$ 100 mil.", "De R$ 100 mil a R$ 300 mil.",
    "De R$ 300 mil a R$ 500 mil.", "De R$ 500 mil a R$ 1 milhão.", "Acima de R$ 1 milhão."]);
  assert.ok(f.perguntas.every((p) => p.obrigatoria && p.opcoes.every((o) => !o.desqualifica && o.pontos === 0)), "todo lead vira ficha; quem separa é a classificação");
  assert.ok(!/garant|com certeza|%/i.test(JSON.stringify(f)), "sem promessa de resultado nem percentual (OAB)");
  const rpc = paraRpc(f);
  assert.deepEqual(rpc.p_perguntas.map((p) => p.campo), [...CAMPOS_DIAGNOSTICO, null, null]);
  assert.deepEqual(DIAGNOSTICO_TRIBUTARIO.map((d) => d.campo), [...CAMPOS_DIAGNOSTICO]);
});

test("Jornada (v19): as 8 respostas legíveis e o selo de classificação gravado pelo banco", () => {
  const q = { tipo_divida: "federal", valor_divida: "de_100k_300k", regime_tributario: "presumido", situacao_divida: "bloqueio_penhora",
    maior_problema: "certidao", resultado_buscado: "proteger_patrimonio", decisor_financeiro: "proprietario", prazo_resolucao: "em_30_dias",
    prioridade_diagnostico: "alta", classificacao_diagnostico: "Alta Prioridade • Decisor • Dívida R$ 100k–300k", razao_social: "Empresa" };
  const l = linhasQualificacao(q, "diagnostico");
  assert.deepEqual(l.map((x) => x.campo), [...CAMPOS_DIAGNOSTICO]);
  assert.equal(l.find((x) => x.campo === "situacao_divida").valor, "Contas bloqueadas ou bens penhorados");
  assert.equal(l.find((x) => x.campo === "valor_divida").valor, "De R$ 100 mil a R$ 300 mil");
  assert.ok(!linhasQualificacao(q, "perfil").some((x) => x.campo.startsWith("prioridade") || x.campo.startsWith("classificacao")));
  assert.deepEqual(classificacaoDiagnostico(q), { texto: "Alta Prioridade • Decisor • Dívida R$ 100k–300k", prioridade: "alta" });
  assert.ok(PRIORIDADE_DIAGNOSTICO_INFO.alta.estilo && PRIORIDADE_DIAGNOSTICO_INFO.baixa.estilo);
  assert.equal(classificacaoDiagnostico({ classificacao_diagnostico: "X", prioridade_diagnostico: "urgentissima" }), null);
  assert.equal(classificacaoDiagnostico({ razao_social: "Empresa" }), null, "Execução Fiscal e genéricos: sem selo");
  assert.equal(STATUS_DIAGNOSTICO_DESCRICAO.pendente, "Está apenas pesquisando.");
});
