// Horário de Brasília como fuso oficial do CRM (v26), qualquer que seja o fuso do aparelho.
// Simula um computador em Cuiabá (UTC-4): nenhuma tela pode mostrar, gravar ou calcular "hoje" no horário local.
// Uso: node --test 03-crm-frontend/tests/agenda-brasilia.test.mjs
process.env.TZ = "America/Cuiaba";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FUSO_BRASILIA,
  chaveDia,
  chaveDiaBrasilia,
  deInputBrasilia,
  diaBrasilia,
  diaSemanaBrasilia,
  fmtHoraBrasilia,
  inicioDoDiaBrasilia,
  instanteBrasilia,
  minutosDoDiaBrasilia,
  noDiaBrasilia,
  paraInputBrasilia,
  relogioBrasilia,
} from "../src/lib/datas.ts";
import { periodoDiaInteiro } from "../src/lib/disponibilidade-regras.ts";
import { FUSO_OUTBOUND, JANELA_PADRAO_OUTBOUND } from "../src/lib/outbound-regras.ts";

// Reunião marcada pela Cláudia: segunda 14/12/2026 às 09:00 de Brasília = 12:00 UTC (08:00 em Cuiabá).
const REUNIAO = "2026-12-14T12:00:00+00:00";

test("o aparelho está mesmo em Cuiabá (pré-condição do teste)", () => {
  assert.equal(new Date(REUNIAO).getHours(), 8, "TZ=America/Cuiaba não foi aplicado");
});

test("exibição: hora, dia e dia da semana de Brasília, não do aparelho", () => {
  assert.equal(FUSO_BRASILIA, "America/Sao_Paulo");
  const d = new Date(REUNIAO);
  assert.equal(fmtHoraBrasilia.format(d), "09:00");
  assert.equal(chaveDiaBrasilia(d), "2026-12-14");
  assert.equal(diaSemanaBrasilia(d), 1, "segunda-feira");
  assert.equal(minutosDoDiaBrasilia(d), 9 * 60);
  // Virada do dia: 23:30 em Cuiabá já é 00:30 de terça em Brasília.
  const virada = new Date("2026-12-15T03:30:00Z");
  assert.equal(chaveDia(virada), "2026-12-14", "no relógio do aparelho ainda é segunda");
  assert.equal(chaveDiaBrasilia(virada), "2026-12-15");
  assert.equal(diaSemanaBrasilia(virada), 2);
  assert.equal(fmtHoraBrasilia.format(virada), "00:30");
});

test("formulário: o que se digita é horário de Brasília e o instante gravado é o real", () => {
  assert.equal(paraInputBrasilia(REUNIAO), "2026-12-14T09:00");
  assert.equal(deInputBrasilia("2026-12-14T09:00").toISOString(), "2026-12-14T12:00:00.000Z");
  assert.equal(deInputBrasilia("2026-12-14T23:30").toISOString(), "2026-12-15T02:30:00.000Z");
  // Ida e volta sem deslocamento (abrir e salvar uma reunião não muda o horário).
  for (const iso of [REUNIAO, "2026-12-15T02:30:00Z", "2027-01-01T03:00:00Z", "2026-06-30T20:15:00Z"]) {
    assert.equal(deInputBrasilia(paraInputBrasilia(iso)).getTime(), new Date(iso).getTime(), iso);
  }
  for (const ruim of ["", "2026-02-31T09:00", "2026-12-14", "2026-12-14T25:00", "amanhã 9h", null, undefined]) {
    assert.equal(deInputBrasilia(ruim), null, String(ruim));
  }
});

test("formatador com o fuso oficial: 23:30 em Cuiabá aparece como 00:30 do dia seguinte", () => {
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const local = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const d = new Date("2026-12-15T03:30:00Z");
  assert.equal(local.format(d), "14/12, 23:30", "sem timeZone o aparelho em Cuiabá erraria");
  assert.equal(fmt.format(d), "15/12, 00:30");
});

test("'hoje', início do dia e horários padrão no relógio de Brasília", () => {
  // 23:30 de segunda em Cuiabá = 00:30 de terça em Brasília.
  const agora = new Date("2026-12-15T03:30:00Z");
  assert.equal(chaveDia(diaBrasilia(agora)), "2026-12-15", "data de calendário de hoje = a de Brasília");
  assert.equal(diaBrasilia(agora).getHours(), 12, "ao meio-dia local: não muda de data entre fusos do Brasil");
  assert.equal(inicioDoDiaBrasilia(agora).toISOString(), "2026-12-15T03:00:00.000Z", "00:00 de Brasília");
  assert.equal(inicioDoDiaBrasilia(agora, 1).toISOString(), "2026-12-16T03:00:00.000Z");
  assert.equal(noDiaBrasilia(agora, 1, 9).toISOString(), "2026-12-16T12:00:00.000Z", "amanhã às 9h de Brasília");
  // Estouro de dia/mês/ano, como o Date.
  assert.equal(instanteBrasilia(2026, 12, 32).toISOString(), "2027-01-01T03:00:00.000Z");
  assert.equal(instanteBrasilia(2027, 0, 1).toISOString(), "2026-12-01T03:00:00.000Z", "mês anterior a janeiro");
  assert.deepEqual(relogioBrasilia(new Date("2026-12-14T12:00:00Z")), { ano: 2026, mes: 12, dia: 14, hora: 9, minuto: 0, segundo: 0, diaSemana: 1 });
});

test("períodos dos relatórios (7 dias, mês, mês anterior) com limites à meia-noite de Brasília", () => {
  const agora = new Date("2026-12-01T03:30:00Z"); // 30/11 23:30 em Cuiabá; já é 01/12 em Brasília
  const r = relogioBrasilia(agora);
  const amanha = instanteBrasilia(r.ano, r.mes, r.dia + 1);
  assert.equal(amanha.toISOString(), "2026-12-02T03:00:00.000Z");
  assert.equal(instanteBrasilia(r.ano, r.mes, r.dia + 1 - 7).toISOString(), "2026-11-25T03:00:00.000Z");
  assert.equal(instanteBrasilia(r.ano, r.mes, 1).toISOString(), "2026-12-01T03:00:00.000Z", "'Este mês' = dezembro, não novembro");
  assert.equal(instanteBrasilia(r.ano, r.mes - 1, 1).toISOString(), "2026-11-01T03:00:00.000Z");
});

test("ausência de dia inteiro: de 00:00 a 00:00 de Brasília", () => {
  const p = periodoDiaInteiro("2026-12-14", "2026-12-15");
  assert.equal(p.inicio.toISOString(), "2026-12-14T03:00:00.000Z");
  assert.equal(p.fim.toISOString(), "2026-12-16T03:00:00.000Z");
  assert.equal(periodoDiaInteiro("2026-12-31", "2026-12-31").fim.toISOString(), "2027-01-01T03:00:00.000Z");
});

test("janela de disparo das campanhas: 07:00–22:00, todos os dias, no horário de Brasília", () => {
  assert.equal(FUSO_OUTBOUND, "America/Sao_Paulo");
  assert.deepEqual({ ...JANELA_PADRAO_OUTBOUND }, { horario_inicio: "07:00", horario_fim: "22:00", dias_semana: [1, 2, 3, 4, 5, 6, 7] });
});
