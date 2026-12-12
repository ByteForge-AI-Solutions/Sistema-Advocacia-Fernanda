/** Utilitários de data. Os de cima usam o fuso local do navegador; os "Brasilia", no fim, fixam o horário de Brasília (agenda). */

const dois = (n: number) => String(n).padStart(2, "0");

/** Chave do dia local (YYYY-MM-DD), para agrupar e comparar dias. */
export function chaveDia(d: Date): string {
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`;
}

/** Date/ISO → valor de <input type="datetime-local"> ("YYYY-MM-DDTHH:MM"). */
export function paraInputLocal(data: Date | string): string {
  const d = typeof data === "string" ? new Date(data) : data;
  return `${chaveDia(d)}T${dois(d.getHours())}:${dois(d.getMinutes())}`;
}

/** Valor de <input type="datetime-local"> → Date (interpretado no fuso local). Inválido → null. */
export function deInputLocal(valor: string): Date | null {
  if (!valor) return null;
  const d = new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function somarMinutos(d: Date, minutos: number): Date {
  return new Date(d.getTime() + minutos * 60_000);
}

/** Minutos desde 00:00 do horário local. */
export function minutosDoDia(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** Próxima hora cheia a partir de agora (sugestão para nova reunião). */
export function proximaHoraCheia(agora = new Date()): Date {
  const d = new Date(agora);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

export const fmtHora = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- horário de Brasília (agenda)
// A agenda de reuniões (lista, calendário e formulário) mostra e recebe os horários SEMPRE no horário
// de Brasília, qualquer que seja o fuso do aparelho (ex.: um computador em Cuiabá). O banco guarda o
// instante (timestamptz): aqui só muda a leitura e a digitação, nunca o instante gravado.

export const FUSO_BRASILIA = "America/Sao_Paulo";

const partesBrasilia = new Intl.DateTimeFormat("en-US", {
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

interface RelogioBrasilia {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
  /** 0 = domingo ... 6 = sábado (igual a Date#getDay e disponibilidade_advogados.dia_semana). */
  diaSemana: number;
}

function relogioBrasilia(d: Date): RelogioBrasilia {
  const p: Record<string, string> = {};
  for (const x of partesBrasilia.formatToParts(d)) if (x.type !== "literal") p[x.type] = x.value;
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
function deslocamentoBrasiliaMin(d: Date): number {
  const r = relogioBrasilia(d);
  const comoUtc = Date.UTC(r.ano, r.mes - 1, r.dia, r.hora, r.minuto, r.segundo);
  return Math.round((comoUtc - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
}

/** Dia (YYYY-MM-DD) do instante no horário de Brasília. */
export function chaveDiaBrasilia(d: Date): string {
  const r = relogioBrasilia(d);
  return `${r.ano}-${dois(r.mes)}-${dois(r.dia)}`;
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
  const comoUtc = Date.UTC(ano, mes - 1, dia, hora, minuto, segundo);
  let ms = comoUtc - deslocamentoBrasiliaMin(new Date(comoUtc)) * 60_000;
  ms = comoUtc - deslocamentoBrasiliaMin(new Date(ms)) * 60_000; // perto de troca de fuso, confere de novo
  const volta = relogioBrasilia(new Date(ms));
  if (volta.dia !== dia || volta.hora !== hora || volta.minuto !== minuto) return null; // 31/02, horário inexistente
  return new Date(ms);
}

export const fmtHoraBrasilia = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO_BRASILIA,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
