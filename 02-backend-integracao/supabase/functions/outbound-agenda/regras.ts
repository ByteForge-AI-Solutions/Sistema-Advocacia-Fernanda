/**
 * Regras puras da Edge outbound-agenda (v24), testáveis no Node: contrato com a IA do Motor Outbound
 * ("Cláudia"), fuso de Brasília e respostas.
 *
 * Todo o agendamento da Cláudia usa o horário de Brasília (America/Sao_Paulo), o mesmo da grade dos
 * advogados (crm_slot_motivo). Todo horário que sai daqui vai com o fuso explícito (-03:00) e o texto
 * "horário de Brasília"; todo horário que entra sem fuso é lido como horário de Brasília. Horário que
 * entra COM fuso (Z ou ±hh:mm) vale pelo instante que representa, sem nova conversão: um início
 * oferecido antes da padronização (ex.: ...T08:00:00-04:00) continua sendo o mesmo instante.
 */
import { ehAreaJuridica, ehTipoCaso } from "../receber-lead-outbound/payload.ts";

export const FUSO = "America/Sao_Paulo";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TELEFONE_E164_BR = /^55[1-9][0-9]9[0-9]{8}$/;
const COM_FUSO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$/;
const SEM_FUSO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

// ------------------------------------------------------------------ fuso
const partes = new Intl.DateTimeFormat("en-US", {
  timeZone: FUSO, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
function relogio(d: Date): { y: number; m: number; d: number; h: number; mi: number; s: number } {
  const p: Record<string, number> = {};
  for (const x of partes.formatToParts(d)) if (x.type !== "literal") p[x.type] = Number(x.value);
  return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}
/** Diferença do horário de Brasília para o UTC, em minutos (hoje -180; calculada, não fixa). */
export function deslocamentoMin(d: Date): number {
  const r = relogio(d);
  return Math.round((Date.UTC(r.y, r.m - 1, r.d, r.h, r.mi, r.s) - Math.floor(d.getTime() / 1000) * 1000) / 60_000);
}
const dois = (n: number) => String(n).padStart(2, "0");

/** Date → "2026-12-14T09:00:00-03:00" (relógio de Brasília). */
export function isoBrasilia(d: Date): string {
  const r = relogio(d);
  const off = deslocamentoMin(d);
  const sinal = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `${r.y}-${dois(r.m)}-${dois(r.d)}T${dois(r.h)}:${dois(r.mi)}:${dois(r.s)}${sinal}${dois(Math.floor(a / 60))}:${dois(a % 60)}`;
}

/**
 * Horário vindo da IA → ISO em UTC. Com fuso (Z ou ±hh:mm), vale o fuso; sem fuso, é horário de Brasília.
 * Devolve null se não for uma data/hora válida.
 */
export function inicioParaUtc(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = v.trim();
  if (COM_FUSO.test(t)) {
    const ms = Date.parse(t.replace(" ", "T"));
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  const m = SEM_FUSO.exec(t);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const relogioUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  let ms = relogioUtc - deslocamentoMin(new Date(relogioUtc)) * 60_000;
  ms = relogioUtc - deslocamentoMin(new Date(ms)) * 60_000; // perto de troca de fuso, confere de novo
  const volta = relogio(new Date(ms));
  if (volta.d !== d || volta.h !== h || volta.mi !== mi) return null; // 31/02, horário inexistente
  return new Date(ms).toISOString();
}

const fmtDiaSemana = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, weekday: "long" });
const fmtDiaMes = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, day: "2-digit", month: "2-digit" });

export interface SlotFormatado {
  inicio: string; // ISO com o fuso de Brasília
  fim: string;
  inicio_utc: string;
  data: string; // AAAA-MM-DD em Brasília
  dia_semana: string;
  hora: string; // HH:MM em Brasília
  hora_fim: string;
  duracao_minutos: number;
  exibicao: string; // "segunda-feira, 14/12 às 09:00 (horário de Brasília)"
}

export function formatarSlot(inicio: string, fim: string): SlotFormatado {
  const a = new Date(inicio);
  const b = new Date(fim);
  const ia = isoBrasilia(a);
  const ib = isoBrasilia(b);
  const dia = fmtDiaSemana.format(a);
  return {
    inicio: ia,
    fim: ib,
    inicio_utc: a.toISOString(),
    data: ia.slice(0, 10),
    dia_semana: dia,
    hora: ia.slice(11, 16),
    hora_fim: ib.slice(11, 16),
    duracao_minutos: Math.round((b.getTime() - a.getTime()) / 60_000),
    exibicao: `${dia}, ${fmtDiaMes.format(a)} às ${ia.slice(11, 16)} (horário de Brasília)`,
  };
}

export function agruparPorDia(slots: SlotFormatado[]): { data: string; dia_semana: string; horarios: SlotFormatado[] }[] {
  const dias = new Map<string, { data: string; dia_semana: string; horarios: SlotFormatado[] }>();
  for (const s of slots) {
    if (!dias.has(s.data)) dias.set(s.data, { data: s.data, dia_semana: s.dia_semana, horarios: [] });
    dias.get(s.data)!.horarios.push(s);
  }
  return [...dias.values()];
}

// ------------------------------------------------------------------ entrada
/** Área / tipo de caso pedido: código de tipo, área canônica, "civil", "execucao_fiscal"… (o banco normaliza). */
function areaCaso(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  if (!t) return null;
  return ehTipoCaso(t) || ehAreaJuridica(t) || t === "civil" || t === "civel" || t === "execucao_fiscal" ? t : "invalida";
}

function inteiro(v: string | null, min: number, max: number): number | null | "invalido" {
  if (v === null || v.trim() === "") return null;
  if (!/^\d{1,3}$/.test(v.trim())) return "invalido";
  const n = Number(v);
  return n >= min && n <= max ? n : "invalido";
}

export interface ArgsHorarios {
  p_area: string | null;
  p_advogado: string | null;
  p_telefone: string | null;
  p_dias: number;
  p_duracao: number | null;
  p_por_dia: number;
}

/**
 * GET ?area_caso=&advogado_id=&telefone=&dias=&duracao_minutos=&por_dia= → argumentos da RPC.
 * Padrões: 5 dias com vaga, 4 horários por dia, duração da grade do advogado.
 */
export function validarConsulta(q: URLSearchParams): { ok: true; args: ArgsHorarios } | { ok: false; erro: string } {
  const area = areaCaso(q.get("area_caso") ?? q.get("area"));
  if (area === "invalida") return { ok: false, erro: "area_caso inválida" };
  const adv = (q.get("advogado_id") ?? "").trim();
  if (adv && !UUID.test(adv)) return { ok: false, erro: "advogado_id deve ser um uuid" };
  const tel = (q.get("telefone") ?? "").replace(/\D/g, "");
  if (tel && !TELEFONE_E164_BR.test(tel)) return { ok: false, erro: "telefone fora do padrão 55 + DDD + 9 dígitos" };
  if (!area && !adv && !tel) return { ok: false, erro: "informe area_caso, advogado_id ou telefone" };
  const dias = inteiro(q.get("dias"), 1, 10);
  const dur = inteiro(q.get("duracao_minutos") ?? q.get("duracao"), 15, 240);
  const porDia = inteiro(q.get("por_dia"), 1, 12);
  if (dias === "invalido") return { ok: false, erro: "dias deve ser de 1 a 10" };
  if (dur === "invalido") return { ok: false, erro: "duracao_minutos deve ser de 15 a 240" };
  if (porDia === "invalido") return { ok: false, erro: "por_dia deve ser de 1 a 12" };
  return { ok: true, args: { p_area: area, p_advogado: adv || null, p_telefone: tel || null, p_dias: dias ?? 5, p_duracao: dur, p_por_dia: porDia ?? 4 } };
}

export interface PedidoAgendamento {
  lead_id: string | null;
  telefone: string;
  nome: string;
  empresa: string | null;
  area_caso: string | null;
  advogado_id: string | null;
  data_hora_inicio: string; // ISO UTC
  duracao_minutos: number | null;
  resumo_conversa: string | null;
  link_reuniao: string | null;
  campanha_nome: string | null;
}

function texto(v: unknown, max: number, campo: string, obrigatorio = false): string | null {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) {
    if (obrigatorio) throw new Error(`${campo} ausente`);
    return null;
  }
  if (typeof v !== "string") throw new Error(`${campo} deve ser texto`);
  if (v.length > max) throw new Error(`${campo} longo demais`);
  return v.trim();
}

/**
 * POST { lead_id, telefone, nome, empresa, area_caso, advogado_id, data_hora_inicio, duracao_minutos,
 *        resumo_conversa, dados_extras } → pedido para a RPC. Chaves desconhecidas são ignoradas.
 * De dados_extras (LGPD: não é gravado) só são lidos link_reuniao, campanha_nome e o tipo de caso
 * (tipo_caso/area_juridica, se area_caso não veio). link_reuniao também é aceito no topo.
 */
export function validarAgendamento(corpo: unknown): { ok: true; pedido: PedidoAgendamento } | { ok: false; erro: string } {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return { ok: false, erro: "Corpo deve ser um objeto JSON." };
  const c = corpo as Record<string, unknown>;
  try {
    const telBruto = typeof c.telefone === "number" ? String(c.telefone) : texto(c.telefone, 32, "telefone", true)!;
    const telefone = telBruto.replace(/\D/g, "");
    if (!TELEFONE_E164_BR.test(telefone)) return { ok: false, erro: "telefone fora do padrão 55 + DDD + 9 dígitos" };
    const nome = texto(c.nome, 200, "nome", true)!;
    const empresa = texto(c.empresa, 200, "empresa");
    const lead_id = texto(c.lead_id, 64, "lead_id");
    if (lead_id && !UUID.test(lead_id)) return { ok: false, erro: "lead_id deve ser um uuid" };
    const advogado_id = texto(c.advogado_id, 64, "advogado_id");
    if (advogado_id && !UUID.test(advogado_id)) return { ok: false, erro: "advogado_id deve ser um uuid" };
    if (c.dados_extras !== null && c.dados_extras !== undefined && (typeof c.dados_extras !== "object" || Array.isArray(c.dados_extras))) {
      return { ok: false, erro: "dados_extras deve ser um objeto" };
    }
    const extras = (c.dados_extras ?? {}) as Record<string, unknown>;
    let area = areaCaso(c.area_caso);
    if (area === "invalida") return { ok: false, erro: "area_caso inválida" };
    if (!area) {
      const doExtra = areaCaso(extras.tipo_caso) ?? areaCaso(extras.area_juridica);
      area = doExtra === "invalida" ? null : doExtra;
    }
    const inicio = inicioParaUtc(c.data_hora_inicio);
    if (!inicio) return { ok: false, erro: "data_hora_inicio inválida (ISO 8601; sem fuso = horário de Brasília)" };
    let duracao_minutos: number | null = null;
    if (c.duracao_minutos !== null && c.duracao_minutos !== undefined) {
      if (typeof c.duracao_minutos !== "number" || !Number.isInteger(c.duracao_minutos) || c.duracao_minutos < 15 || c.duracao_minutos > 240) {
        return { ok: false, erro: "duracao_minutos deve ser um inteiro de 15 a 240" };
      }
      duracao_minutos = c.duracao_minutos;
    }
    const resumoBruto = c.resumo_conversa;
    if (resumoBruto !== null && resumoBruto !== undefined && typeof resumoBruto !== "string") return { ok: false, erro: "resumo_conversa deve ser texto" };
    const resumo_conversa = typeof resumoBruto === "string" && resumoBruto.trim() ? resumoBruto.trim().slice(0, 4000) : null;
    const linkBruto = c.link_reuniao ?? extras.link_reuniao;
    const link_reuniao = typeof linkBruto === "string" && linkBruto.trim() ? linkBruto.trim() : null;
    if (link_reuniao && (link_reuniao.length > 500 || !/^https:\/\/[^\s<>"]+$/i.test(link_reuniao))) return { ok: false, erro: "link_reuniao deve começar com https://" };
    const campanha = typeof extras.campanha_nome === "string" ? extras.campanha_nome.trim().slice(0, 120) : typeof c.campanha_nome === "string" ? c.campanha_nome.trim().slice(0, 120) : "";
    return {
      ok: true,
      pedido: { lead_id, telefone, nome, empresa, area_caso: area, advogado_id, data_hora_inicio: inicio, duracao_minutos, resumo_conversa, link_reuniao, campanha_nome: campanha || null },
    };
  } catch (e) {
    return { ok: false, erro: (e as Error).message };
  }
}

// ------------------------------------------------------------------ saída
/** Motivo devolvido pelo banco → status HTTP e mensagem para a IA. */
export const MOTIVOS: Record<string, [number, string]> = {
  telefone_invalido: [422, "Telefone fora do padrão 55 + DDD + 9 dígitos."],
  area_invalida: [422, "Área / tipo de caso inválido."],
  advogado_invalido: [422, "Advogado inválido, inativo ou que não atende esta área."],
  advogado_fora_da_area: [422, "O advogado indicado não atende esta área."],
  advogado_diferente_do_responsavel: [409, "Este lead já tem advogado responsável no CRM: consulte os horários dele (advogado_id na resposta)."],
  horario_invalido: [422, "Horário inválido: use uma data futura (mín. 30 min, até 90 dias)."],
  duracao_invalida: [422, "duracao_minutos deve ser de 15 a 240."],
  link_invalido: [422, "link_reuniao deve começar com https://."],
  indisponivel: [409, "Horário indisponível. Consulte /horarios-disponiveis de novo e ofereça outra opção ao lead."],
  ocupado: [409, "O horário acabou de ser ocupado. Consulte /horarios-disponiveis de novo."],
  limite: [429, "Limite de agendamentos por hora atingido."],
};

export function respostaDeMotivo(r: Record<string, unknown> | null): { status: number; corpo: Record<string, unknown> } {
  const motivo = typeof r?.motivo === "string" ? r.motivo : "erro";
  const [status, mensagem] = MOTIVOS[motivo] ?? [500, "Configuração inválida no CRM."];
  const corpo: Record<string, unknown> = { ok: false, motivo, mensagem };
  if (typeof r?.detalhe === "string") corpo.detalhe = r.detalhe;
  if (typeof r?.advogado_id === "string") corpo.advogado_id = r.advogado_id;
  return { status, corpo };
}
