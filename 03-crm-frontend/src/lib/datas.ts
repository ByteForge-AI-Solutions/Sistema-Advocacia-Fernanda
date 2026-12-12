/**
 * Utilitários de data. O fuso oficial do escritório (CRM e Motor Outbound) é o horário de Brasília
 * (America/Sao_Paulo): toda tela mostra, recebe e calcula "hoje" nesse fuso, qualquer que seja o fuso
 * do aparelho (ex.: um computador em Cuiabá). O banco guarda o instante (timestamptz); aqui só muda a
 * leitura e a digitação, nunca o instante gravado.
 *
 * Dois tipos de valor:
 *  - INSTANTE (data_hora_inicio, created_at, proxima_acao_em…): use os utilitários "Brasilia" e os
 *    formatadores com `timeZone: FUSO_BRASILIA`;
 *  - DATA DE CALENDÁRIO sem hora (vencimento, data_fatal, células do calendário): Date local ao meio-dia
 *    (`dataLocal`, `diaBrasilia`), comparada pela `chaveDia`. O meio-dia não muda de data entre os fusos
 *    do Brasil.
 */

const dois = (n: number) => String(n).padStart(2, "0");

/** Horário de Brasília: o fuso oficial do escritório. */
export const FUSO_BRASILIA = "America/Sao_Paulo";

/** Chave (YYYY-MM-DD) de uma DATA DE CALENDÁRIO local (ver `diaBrasilia`). Para instantes, use `chaveDiaBrasilia`. */
export function chaveDia(d: Date): string {
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`;
}

export function somarMinutos(d: Date, minutos: number): Date {
  return new Date(d.getTime() + minutos * 60_000);
}

/** Próxima hora cheia a partir de agora (sugestão para nova reunião; Brasília tem deslocamento de horas inteiras). */
export function proximaHoraCheia(agora = new Date()): Date {
  const d = new Date(agora);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

// ---------------------------------------------------------------- relógio de Brasília

const partesFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: FUSO_BRASILIA,
  hourCycle: "h23",
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const DIAS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface RelogioBrasilia {
  ano: number;
  /** 1 a 12. */
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
  /** 0 = domingo ... 6 = sábado (igual a Date#getDay e disponibilidade_advogados.dia_semana). */
  diaSemana: number;
}

/** Data e hora do instante no relógio de Brasília. */
export function relogioBrasilia(d: Date): RelogioBrasilia {
  const p: Record<string, string> = {};
  for (const x of partesFmt.formatToParts(d)) if (x.type !== "literal") p[x.type] = x.value;
  return {
    ano: Number(p.year),
    mes: Number(p.month),
    dia: Number(p.day),
    hora: Number(p.hour),
    minuto: Number(p.minute),
    segundo: Number(p.second),
    diaSemana: DIAS_EN.indexOf(p.weekday),
  };
}

/** Diferença do horário de Brasília para o UTC no instante, em minutos (hoje -180; calculada, não fixa). */
function deslocamentoMin(d: Date): number {
  const r = relogioBrasilia(d);
  const comoUtc = Date.UTC(r.ano, r.mes - 1, r.dia, r.hora, r.minuto, r.segundo);
  return Math.round((comoUtc - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
}

/**
 * Instante de uma data e hora do relógio de Brasília. Aceita estouro (dia 32, mês 0, hora 24…), como o
 * Date: `instanteBrasilia(2026, 12, 31 + 1)` = 01/01/2027 00:00 de Brasília.
 */
export function instanteBrasilia(ano: number, mes: number, dia: number, hora = 0, minuto = 0, segundo = 0): Date {
  const comoUtc = Date.UTC(ano, mes - 1, dia, hora, minuto, segundo);
  let ms = comoUtc - deslocamentoMin(new Date(comoUtc)) * 60_000;
  ms = comoUtc - deslocamentoMin(new Date(ms)) * 60_000; // perto de troca de fuso, confere de novo
  return new Date(ms);
}

/** 00:00 de Brasília do dia do instante (somarDias desloca em dias de calendário). */
export function inicioDoDiaBrasilia(d: Date, somarDias = 0): Date {
  const r = relogioBrasilia(d);
  return instanteBrasilia(r.ano, r.mes, r.dia + somarDias);
}

/** Instante do dia de Brasília do instante `d` (+ somarDias) às hora:minuto de Brasília. */
export function noDiaBrasilia(d: Date, somarDias: number, hora: number, minuto = 0): Date {
  const r = relogioBrasilia(d);
  return instanteBrasilia(r.ano, r.mes, r.dia + somarDias, hora, minuto);
}

/** Dia (YYYY-MM-DD) do instante no horário de Brasília. */
export function chaveDiaBrasilia(d: Date): string {
  const r = relogioBrasilia(d);
  return `${r.ano}-${dois(r.mes)}-${dois(r.dia)}`;
}

/**
 * DATA DE CALENDÁRIO (Date local ao meio-dia) do dia de Brasília do instante. Use no lugar de
 * `new Date()` quando o que importa é "hoje" (prazos, vencimentos, calendário mensal).
 */
export function diaBrasilia(d: Date = new Date()): Date {
  const r = relogioBrasilia(d);
  return new Date(r.ano, r.mes - 1, r.dia, 12);
}

/** Dia da semana do instante no horário de Brasília (0 = domingo ... 6 = sábado). */
export function diaSemanaBrasilia(d: Date): number {
  return relogioBrasilia(d).diaSemana;
}

/** Minutos desde 00:00 no horário de Brasília. */
export function minutosDoDiaBrasilia(d: Date): number {
  const r = relogioBrasilia(d);
  return r.hora * 60 + r.minuto;
}

/** Instante → valor de <input type="datetime-local"> no horário de Brasília ("YYYY-MM-DDTHH:MM"). */
export function paraInputBrasilia(data: Date | string): string {
  const d = typeof data === "string" ? new Date(data) : data;
  const r = relogioBrasilia(d);
  return `${r.ano}-${dois(r.mes)}-${dois(r.dia)}T${dois(r.hora)}:${dois(r.minuto)}`;
}

const INPUT_LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Valor de <input type="datetime-local"> lido como horário de Brasília → instante. Inválido → null.
 * Ex.: "2026-12-14T09:00" → 2026-12-14T12:00:00Z, em qualquer fuso do aparelho.
 */
export function deInputBrasilia(valor: string): Date | null {
  const m = INPUT_LOCAL.exec(valor ?? "");
  if (!m) return null;
  const [ano, mes, dia, hora, minuto, segundo] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || hora > 23 || minuto > 59 || segundo > 59) return null;
  const d = instanteBrasilia(ano, mes, dia, hora, minuto, segundo);
  const volta = relogioBrasilia(d);
  if (volta.dia !== dia || volta.hora !== hora || volta.minuto !== minuto) return null; // 31/02, horário inexistente
  return d;
}

export const fmtHoraBrasilia = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO_BRASILIA,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
