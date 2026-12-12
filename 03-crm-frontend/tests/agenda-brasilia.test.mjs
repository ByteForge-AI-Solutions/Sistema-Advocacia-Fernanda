// Agenda de reuniões sempre no horário de Brasília (v26), qualquer que seja o fuso do aparelho.
// Simula um computador em Cuiabá (UTC-4): a agenda não pode mostrar nem gravar o horário local.
// Uso: node --test 03-crm-frontend/tests/agenda-brasilia.test.mjs
process.env.TZ = "America/Cuiaba";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FUSO_BRASILIA,
  chaveDia,
  chaveDiaBrasilia,
  deInputBrasilia,
  diaSemanaBrasilia,
  fmtHoraBrasilia,
  minutosDoDiaBrasilia,
  paraInputBrasilia,
} from "../src/lib/datas.ts";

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
