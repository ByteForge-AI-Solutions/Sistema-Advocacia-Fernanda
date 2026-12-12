/**
 * Disponibilidade individual (v15): regras puras da tela (testáveis no node --test).
 * Espelham os CHECKs de disponibilidade_advogados (saída > entrada; almoço dentro do expediente).
 */

export interface DiaGrade {
  dia_semana: number; // 0 = domingo ... 6 = sábado (igual a Date#getDay)
  ativo: boolean;
  hora_inicio: string; // "HH:MM"
  hora_fim: string;
  tem_pausa_almoco: boolean;
  almoco_inicio: string;
  almoco_fim: string;
}

/** Segunda a domingo (ordem da tela). */
export const DIAS_SEMANA: { dia: number; nome: string; curto: string }[] = [
  { dia: 1, nome: "Segunda-feira", curto: "Seg" }, { dia: 2, nome: "Terça-feira", curto: "Ter" },
  { dia: 3, nome: "Quarta-feira", curto: "Qua" }, { dia: 4, nome: "Quinta-feira", curto: "Qui" },
  { dia: 5, nome: "Sexta-feira", curto: "Sex" }, { dia: 6, nome: "Sábado", curto: "Sáb" }, { dia: 0, nome: "Domingo", curto: "Dom" },
];
export const DIAS_UTEIS = [1, 2, 3, 4, 5];

export function diaPadrao(dia: number): DiaGrade {
  return { dia_semana: dia, ativo: DIAS_UTEIS.includes(dia), hora_inicio: "08:00", hora_fim: "18:00",
    tem_pausa_almoco: false, almoco_inicio: "12:00", almoco_fim: "13:00" };
}

export function gradePadrao(): DiaGrade[] {
  return DIAS_SEMANA.map((d) => diaPadrao(d.dia));
}

/** "Copiar horário para os outros dias úteis": copia atendimento, horário e almoço do dia escolhido. */
export function copiarParaDiasUteis(dias: DiaGrade[], origem: number): DiaGrade[] {
  const base = dias.find((d) => d.dia_semana === origem);
  if (!base) return dias;
  return dias.map((d) => (DIAS_UTEIS.includes(d.dia_semana) && d.dia_semana !== origem
    ? { ...base, dia_semana: d.dia_semana }
    : d));
}

const minutos = (h: string) => {
  const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(h);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

/** null = válido. Dias inativos também precisam de horário coerente (a tabela exige saída > entrada). */
export function validarDia(d: DiaGrade): string | null {
  const ini = minutos(d.hora_inicio);
  const fim = minutos(d.hora_fim);
  if (Number.isNaN(ini) || Number.isNaN(fim)) return "Horário inválido.";
  if (fim <= ini) return "A saída precisa ser depois da entrada.";
  if (d.tem_pausa_almoco) {
    const ai = minutos(d.almoco_inicio);
    const af = minutos(d.almoco_fim);
    if (Number.isNaN(ai) || Number.isNaN(af)) return "Horário de almoço inválido.";
    if (af <= ai) return "O fim do almoço precisa ser depois do início.";
    if (ai < ini || af > fim) return "O almoço precisa estar dentro do expediente.";
  }
  return null;
}

export function validarGrade(dias: DiaGrade[]): string | null {
  for (const d of dias) {
    const e = validarDia(d);
    if (e) return `${DIAS_SEMANA.find((x) => x.dia === d.dia_semana)?.nome ?? "Dia"}: ${e}`;
  }
  return null;
}

/** Corpo da RPC crm_disponibilidade_salvar (horário de almoço só vai quando a pausa está ligada). */
export function diasParaRpc(dias: DiaGrade[]) {
  return dias.map((d) => ({
    dia_semana: d.dia_semana, ativo: d.ativo, hora_inicio: d.hora_inicio, hora_fim: d.hora_fim, tem_pausa_almoco: d.tem_pausa_almoco,
    almoco_inicio: d.tem_pausa_almoco ? d.almoco_inicio : null, almoco_fim: d.tem_pausa_almoco ? d.almoco_fim : null,
  }));
}

export type StatusAgora = "disponivel" | "almoco" | "em_reuniao" | "ausente" | "fora_expediente";
export const STATUS_AGORA_INFO: Record<StatusAgora, { label: string; estilo: string; ponto: string }> = {
  disponivel: { label: "Disponível agora", estilo: "bg-emerald-50 text-emerald-800 ring-emerald-600/20", ponto: "bg-emerald-500" },
  almoco: { label: "Em horário de almoço", estilo: "bg-amber-50 text-amber-900 ring-amber-600/25", ponto: "bg-amber-500" },
  em_reuniao: { label: "Em reunião", estilo: "bg-sky-50 text-sky-800 ring-sky-600/20", ponto: "bg-sky-500" },
  ausente: { label: "Ausente / Bloqueado", estilo: "bg-red-50 text-red-800 ring-red-600/20", ponto: "bg-red-500" },
  fora_expediente: { label: "Fora do expediente", estilo: "bg-slate-100 text-slate-700 ring-slate-500/20", ponto: "bg-slate-400" },
};
export function isStatusAgora(v: unknown): v is StatusAgora {
  return typeof v === "string" && v in STATUS_AGORA_INFO;
}

export const CANAIS_REUNIAO = ["whatsapp", "google_meet", "presencial", "telefone"] as const;
export type CanalReuniao = (typeof CANAIS_REUNIAO)[number];
export const CANAL_REUNIAO_LABEL: Record<CanalReuniao, string> = {
  whatsapp: "WhatsApp", google_meet: "Google Meet / Videoconferência", presencial: "Presencial no escritório", telefone: "Ligação telefônica",
};

/** WhatsApp pessoal: aceita com máscara; com DDD ganha o 55. Inválido = null. */
export function normalizarWhatsapp(v: string): string | null {
  let d = v.replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return /^55[1-9][0-9]9?[0-9]{8}$/.test(d) ? d : null;
}

/** Link/local padrão: endereço livre ou link https (nunca javascript:, data: ou http:). */
export function localValido(v: string): boolean {
  const t = v.trim();
  return t.length <= 300 && !/[\u0000-\u001F\u007F<>]/.test(t) && !/^\s*(javascript|data|vbscript|file|http):/i.test(t);
}

// Meia-noite de Brasília (o fuso da grade), qualquer que seja o fuso do aparelho. Módulo puro (testado no
// Node), por isso sem importar datas.ts: mesma conta de instanteBrasilia.
const relogioSP = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Sao_Paulo", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
function meiaNoiteBrasilia(ano: number, mes: number, dia: number): Date {
  const comoUtc = Date.UTC(ano, mes - 1, dia);
  const desloc = (ms: number) => {
    const p: Record<string, number> = {};
    for (const x of relogioSP.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
    return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60_000) * 60_000) / 60_000);
  };
  let ms = comoUtc - desloc(comoUtc) * 60_000;
  ms = comoUtc - desloc(ms) * 60_000;
  return new Date(ms);
}

/** Ausência de dia inteiro: das 00:00 do 1º dia até as 00:00 do dia seguinte ao último (horário de Brasília). */
export function periodoDiaInteiro(de: string, ate: string): { inicio: Date; fim: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || ate < de) return null;
  const [a1, m1, d1] = de.split("-").map(Number);
  const [a2, m2, d2] = ate.split("-").map(Number);
  return { inicio: meiaNoiteBrasilia(a1, m1, d1), fim: meiaNoiteBrasilia(a2, m2, d2 + 1) };
}
