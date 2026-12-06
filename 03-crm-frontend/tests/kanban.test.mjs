// Kanban estilo Projuris (v20): SLA/prazo fatal, ordenação, filtros, contadores e cargos. Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/kanban.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COLUNAS_COMERCIAL,
  COLUNAS_JURIDICAS,
  FILTROS_VAZIOS,
  agruparPorColuna,
  deFicha,
  deTarefa,
  filtrarCards,
  iniciais,
  normalizarPrioridade,
  normalizarProcesso,
  ordenarCards,
  pareceDocumento,
  podeOperarKanban,
  podeVerKanban,
  quadrosDo,
  resumoColuna,
  rotuloColuna,
  statusPrazo,
  validarTarefa,
} from "../src/lib/kanban-regras.ts";
import { rotaPermitidaMarketing } from "../src/lib/marketing-regras.ts";

// 05/12/2026 15:00 em Brasília (UTC-3) = 18:00 UTC.
const AGORA = new Date("2026-12-05T18:00:00Z");

const tarefa = (id, extra = {}) => deTarefa({
  id, titulo: `Tarefa ${id}`, descricao: null, area_juridica: "tributario", coluna: "elaboracao", posicao: 0, prioridade: "media",
  prazo_fatal: null, numero_processo: null, ficha_id: null, ficha_nome: null, advogado_id: null, advogado_nome: null,
  created_at: "2026-12-01T12:00:00Z", checklist_total: 0, checklist_feitos: 0, ...extra,
});

test("SLA: atrasado, vence hoje (fuso de Brasília), no prazo, sem prazo e coluna final sem alerta", () => {
  assert.equal(statusPrazo("2026-12-05T17:59:00Z", "elaboracao", AGORA), "atrasado", "passou da hora, mesmo dia");
  assert.equal(statusPrazo("2026-12-01T12:00:00Z", "elaboracao", AGORA), "atrasado");
  assert.equal(statusPrazo("2026-12-06T02:30:00Z", "elaboracao", AGORA), "hoje", "23:30 de Brasília ainda é hoje (já é dia 6 em UTC)");
  assert.equal(statusPrazo("2026-12-06T03:00:00Z", "elaboracao", AGORA), "no_prazo", "meia-noite de Brasília já é amanhã");
  assert.equal(statusPrazo("2027-01-10T12:00:00Z", "triagem", AGORA), "no_prazo");
  assert.equal(statusPrazo(null, "triagem", AGORA), "sem_prazo");
  assert.equal(statusPrazo("data inválida", "triagem", AGORA), "sem_prazo");
  for (const final of ["concluido", "encerrado", "perdido"]) assert.equal(statusPrazo("2026-11-01T12:00:00Z", final, AGORA), "sem_prazo", final);
});

test("Ordenação: atrasados e 'vence hoje' primeiro; depois prioridade, prazo mais próximo, posição e antiguidade", () => {
  const cards = [
    tarefa("baixa-sem-prazo", { prioridade: "baixa" }),
    tarefa("alta-no-prazo", { prioridade: "alta", prazo_fatal: "2026-12-20T12:00:00Z" }),
    tarefa("media-hoje", { prazo_fatal: "2026-12-05T22:00:00Z" }),
    tarefa("baixa-atrasada", { prioridade: "baixa", prazo_fatal: "2026-12-04T12:00:00Z" }),
    tarefa("alta-prazo-perto", { prioridade: "alta", prazo_fatal: "2026-12-10T12:00:00Z" }),
    tarefa("media-pos2", { posicao: 2 }),
    tarefa("media-pos1", { posicao: 1 }),
  ];
  assert.deepEqual(ordenarCards(cards, AGORA).map((c) => c.id),
    ["baixa-atrasada", "media-hoje", "alta-prazo-perto", "alta-no-prazo", "media-pos1", "media-pos2", "baixa-sem-prazo"]);
  assert.deepEqual(ordenarCards([tarefa("b", { created_at: "2026-12-02T00:00:00Z" }), tarefa("a", { created_at: "2026-12-01T00:00:00Z" })], AGORA).map((c) => c.id),
    ["a", "b"], "empate: o mais antigo primeiro");
});

test("Colunas: agrupamento ordenado, contagem, atrasados e soma de valor (só quando há valor)", () => {
  const fichas = [
    deFicha({ ficha_id: "f1", nome_cliente: "Ana Lead", telefone: "5566999990001", area: "tributario", etapa: "proposta", prioridade: "Alta",
      proxima_acao: "Ligar", proxima_acao_em: "2026-12-04T12:00:00Z", criado_em: "2026-12-01T00:00:00Z", advogado_id: "a1", advogado_nome: "Caio Melo",
      classificacao_diagnostico: null, prioridade_diagnostico: null, checklist_total: "3", checklist_feitos: 1, valor_contratado: "15000.50" }),
    deFicha({ ficha_id: "f2", nome_cliente: "Bruno Lead", telefone: null, area: "civil", etapa: "proposta", prioridade: "MÉDIA",
      proxima_acao: null, proxima_acao_em: null, criado_em: "2026-12-02T00:00:00Z", advogado_id: null, advogado_nome: null,
      classificacao_diagnostico: "Alta Prioridade • Decisor", prioridade_diagnostico: "alta", checklist_total: 0, checklist_feitos: 0, valor_contratado: "4999.50" }),
    deFicha({ ficha_id: "f3", nome_cliente: "Carla Lead", telefone: null, area: "civil", etapa: "novo_lead", prioridade: null,
      proxima_acao: null, proxima_acao_em: null, criado_em: "2026-12-03T00:00:00Z", advogado_id: null, advogado_nome: null,
      classificacao_diagnostico: null, prioridade_diagnostico: null, checklist_total: null, checklist_feitos: null, valor_contratado: null }),
    deFicha({ ficha_id: "fx", nome_cliente: "Coluna estranha", telefone: null, area: "civil", etapa: "nao_existe", prioridade: null,
      proxima_acao: null, proxima_acao_em: null, criado_em: "2026-12-03T00:00:00Z", advogado_id: null, advogado_nome: null,
      classificacao_diagnostico: null, prioridade_diagnostico: null, checklist_total: 0, checklist_feitos: 0, valor_contratado: null }),
  ];
  assert.equal(fichas[0].prioridade, "alta");
  assert.equal(fichas[1].prioridade, "media", "'MÉDIA' do bot vira média");
  assert.equal(fichas[0].checklistTotal, 3);
  const grupos = agruparPorColuna(fichas, COLUNAS_COMERCIAL, AGORA);
  assert.equal(grupos.size, 12);
  assert.deepEqual(grupos.get("proposta").map((c) => c.id), ["f1", "f2"]);
  assert.ok(![...grupos.values()].flat().some((c) => c.id === "fx"), "card de coluna desconhecida não entra");
  assert.deepEqual(resumoColuna(grupos.get("proposta"), AGORA), { total: 2, valor: 20000, atrasados: 1 });
  assert.deepEqual(resumoColuna(grupos.get("novo_lead"), AGORA), { total: 1, valor: null, atrasados: 0 });
  assert.deepEqual(resumoColuna([], AGORA), { total: 0, valor: null, atrasados: 0 });
});

test("Filtros Projuris: texto (nome, telefone, processo), advogado, área, prioridade e status de prazo", () => {
  const cards = [
    tarefa("t1", { titulo: "Embargos à execução", numero_processo: "0001234-56.2023.4.03.6100", advogado_id: "a1", advogado_nome: "Caio", prioridade: "alta",
      prazo_fatal: "2026-12-04T12:00:00Z" }),
    tarefa("t2", { titulo: "Petição inicial", area_juridica: "civil", advogado_id: "a2", prazo_fatal: "2026-12-05T23:00:00Z" }),
    tarefa("t3", { titulo: "Revisão de contrato", ficha_nome: "José Ávila", prazo_fatal: "2027-02-01T12:00:00Z" }),
  ];
  const f = (x) => filtrarCards(cards, { ...FILTROS_VAZIOS, ...x }, AGORA).map((c) => c.id);
  assert.deepEqual(f({}), ["t1", "t2", "t3"]);
  assert.deepEqual(f({ texto: "embargos" }), ["t1"]);
  assert.deepEqual(f({ texto: "jose avila" }), ["t3"], "sem acento e pelo nome do cliente ligado");
  assert.deepEqual(f({ texto: "00012345620234036100" }), ["t1"], "processo só com dígitos");
  assert.deepEqual(f({ advogado: "a2" }), ["t2"]);
  assert.deepEqual(f({ advogado: "sem" }), ["t3"]);
  assert.deepEqual(f({ area: "civil" }), ["t2"]);
  assert.deepEqual(f({ prioridade: "alta" }), ["t1"]);
  assert.deepEqual(f({ prazo: "atrasado" }), ["t1"]);
  assert.deepEqual(f({ prazo: "hoje" }), ["t2"]);
  assert.deepEqual(f({ prazo: "no_prazo" }), ["t3"]);
  const ficha = deFicha({ ficha_id: "f9", nome_cliente: "Maria", telefone: "5566998765432", area: "tributario", etapa: "novo_lead", prioridade: "media",
    proxima_acao: null, proxima_acao_em: null, criado_em: "2026-12-01T00:00:00Z", advogado_id: null, advogado_nome: null,
    classificacao_diagnostico: null, prioridade_diagnostico: null, checklist_total: 0, checklist_feitos: 0, valor_contratado: null });
  assert.equal(filtrarCards([ficha], { ...FILTROS_VAZIOS, texto: "(66) 99876-5432" }, AGORA).length, 1, "telefone com máscara");
});

test("Colunas e cargos: etapas reais do funil, esteira de 6 colunas; marketing só lê o comercial", () => {
  assert.equal(COLUNAS_COMERCIAL.length, 12);
  assert.deepEqual(COLUNAS_JURIDICAS.map((c) => c.label),
    ["Triagem / Backlog", "Em Elaboração", "Revisão", "Protocolado / Aguardando", "Audiência / Diligência", "Concluído"]);
  assert.equal(rotuloColuna("comercial", "horario_confirmado"), "Horário confirmado");
  for (const c of ["socio", "advogado", "estagiario", "desenvolvedor"]) {
    assert.ok(podeOperarKanban(c) && podeVerKanban(c), c);
    assert.deepEqual(quadrosDo(c), ["comercial", "juridico"]);
  }
  assert.equal(podeOperarKanban("marketing_digital"), false);
  assert.equal(podeVerKanban("marketing_digital"), true);
  assert.deepEqual(quadrosDo("marketing_digital"), ["comercial"]);
  for (const c of ["", "Socio", "anon"]) assert.ok(!podeVerKanban(c) && quadrosDo(c).length === 0, c);
  assert.equal(rotaPermitidaMarketing("/painel/kanban"), true, "o layout deixa o marketing abrir o Kanban");
  assert.equal(rotaPermitidaMarketing("/painel/kanbanx"), false);
});

test("Nova tarefa: título, processo CNJ, responsável e LGPD (espelho das RPCs)", () => {
  const base = { titulo: "Contestação", descricao: "", numeroProcesso: "", advogadoId: "a1" };
  assert.equal(validarTarefa(base), null);
  assert.match(validarTarefa({ ...base, titulo: "x" }) ?? "", /Título/);
  assert.match(validarTarefa({ ...base, numeroProcesso: "123" }) ?? "", /CNJ/);
  assert.match(validarTarefa({ ...base, advogadoId: "" }) ?? "", /responsável/);
  assert.match(validarTarefa({ ...base, descricao: "CPF do cliente 529.982.247-25" }) ?? "", /CPF/);
  assert.equal(normalizarProcesso("00012345620234036100"), "0001234-56.2023.4.03.6100");
  assert.equal(normalizarProcesso(""), "");
  assert.equal(normalizarProcesso("12345"), null);
  assert.equal(pareceDocumento("11.222.333/0001-81"), true);
  assert.equal(pareceDocumento("Processo 0001234-56.2023.4.03.6100 e telefone 66999990000"), false, "processo e telefone não são documento");
  assert.equal(normalizarPrioridade("Baixa"), "baixa");
  assert.equal(normalizarPrioridade(undefined), "media");
  assert.equal(iniciais("Caio Pereira Melo"), "CM");
  assert.equal(iniciais(null), "—");
});
