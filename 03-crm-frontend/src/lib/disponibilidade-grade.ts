import { supabase } from "@/lib/supabase/client";
import {
  CANAIS_REUNIAO,
  diaPadrao,
  diasParaRpc,
  isStatusAgora,
  DIAS_SEMANA,
  type CanalReuniao,
  type DiaGrade,
  type StatusAgora,
} from "@/lib/disponibilidade-regras";

/**
 * Disponibilidade individual (v15). Lê a view advogado_disponibilidade_semanal (a mesma linha por
 * dia que o bot usa) e grava pela RPC crm_disponibilidade_salvar. Não usa disponibilidade.ts
 * (protegido): o formulário de reunião continua lendo a grade por ele, sem mudança.
 * Permissões no banco: o próprio titular/sócio/desenvolvedor e o sócio para toda a equipe real.
 */

export interface Grade {
  dias: DiaGrade[];
  duracao_reuniao_min: number;
  max_reunioes_dia: number;
  configurada: boolean;
}

const hhmm = (t: unknown, padrao: string) => (typeof t === "string" && /^\d{2}:\d{2}/.test(t) ? t.slice(0, 5) : padrao);

export async function carregarGrade(advogadoId: string): Promise<Grade> {
  const { data, error } = await supabase.from("advogado_disponibilidade_semanal")
    .select("dia_semana,ativo,hora_inicio,hora_fim,tem_pausa_almoco,almoco_inicio,almoco_fim,duracao_reuniao_min,max_reunioes_dia")
    .eq("advogado_id", advogadoId);
  if (error) throw new Error(error.code === "42P01" || error.code === "PGRST205" ? "Aplique a migração v15 para usar a grade nova." : "Não foi possível carregar a grade.");
  const linhas = (data ?? []) as Record<string, unknown>[];
  const porDia = new Map(linhas.map((l) => [Number(l.dia_semana), l]));
  const dias = DIAS_SEMANA.map(({ dia }) => {
    const l = porDia.get(dia);
    if (!l) return { ...diaPadrao(dia), ativo: false };
    return {
      dia_semana: dia, ativo: l.ativo === true, hora_inicio: hhmm(l.hora_inicio, "08:00"), hora_fim: hhmm(l.hora_fim, "18:00"),
      tem_pausa_almoco: l.tem_pausa_almoco === true, almoco_inicio: hhmm(l.almoco_inicio, "12:00"), almoco_fim: hhmm(l.almoco_fim, "13:00"),
    };
  });
  return {
    dias, configurada: linhas.length > 0,
    duracao_reuniao_min: Number(linhas[0]?.duracao_reuniao_min) || 60, max_reunioes_dia: Number(linhas[0]?.max_reunioes_dia) || 6,
  };
}

export async function salvarGrade(advogadoId: string, g: Grade): Promise<void> {
  const { error } = await supabase.rpc("crm_disponibilidade_salvar", {
    p_advogado: advogadoId, p_dias: diasParaRpc(g.dias), p_duracao: g.duracao_reuniao_min, p_max: g.max_reunioes_dia,
  });
  if (error) {
    if (error.code === "42501") throw new Error("Você não pode alterar esta grade.");
    if (error.code === "23514") throw new Error("Confira os horários: a saída precisa ser depois da entrada e o almoço dentro do expediente.");
    throw new Error(error.code === "22023" ? error.message.slice(0, 200) : "Não foi possível salvar a grade.");
  }
}

export interface Ausencia {
  id: string;
  titulo: string;
  data_inicio: string;
  data_fim: string;
  dia_inteiro: boolean;
}

export async function listarAusencias(advogadoId: string): Promise<Ausencia[]> {
  const { data, error } = await supabase.from("advogado_ausencias").select("id,titulo,data_inicio,data_fim,dia_inteiro")
    .eq("advogado_id", advogadoId).gt("data_fim", new Date().toISOString()).order("data_inicio").limit(50);
  if (error) throw new Error("Não foi possível carregar os bloqueios.");
  return (data ?? []) as Ausencia[];
}

export async function criarAusencia(advogadoId: string, a: { titulo: string; inicio: Date; fim: Date; dia_inteiro: boolean }): Promise<void> {
  const { error } = await supabase.from("advogado_ausencias").insert({
    advogado_id: advogadoId, titulo: a.titulo.trim(), data_inicio: a.inicio.toISOString(), data_fim: a.fim.toISOString(), dia_inteiro: a.dia_inteiro,
  });
  if (error) throw new Error(error.code === "23514" ? "Confira o motivo (sem CPF) e o período (fim depois do início, até 1 ano)." : error.code === "42501" ? "Você não pode bloquear a agenda desta pessoa." : "Não foi possível salvar o bloqueio.");
}

export async function removerAusencia(id: string): Promise<void> {
  const { error } = await supabase.from("advogado_ausencias").delete().eq("id", id);
  if (error) throw new Error("Não foi possível remover o bloqueio.");
}

export interface Preferencias {
  whatsapp_notificacao: string;
  canal_reuniao_padrao: CanalReuniao;
  local_ou_link_padrao: string;
}

export async function carregarPreferencias(advogadoId: string): Promise<Preferencias> {
  const { data, error } = await supabase.from("advogado_preferencias").select("whatsapp_notificacao,canal_reuniao_padrao,local_ou_link_padrao")
    .eq("advogado_id", advogadoId).maybeSingle();
  if (error) throw new Error("Não foi possível carregar as preferências.");
  const d = (data ?? {}) as Record<string, unknown>;
  return {
    whatsapp_notificacao: typeof d.whatsapp_notificacao === "string" ? d.whatsapp_notificacao : "",
    canal_reuniao_padrao: (CANAIS_REUNIAO as readonly string[]).includes(String(d.canal_reuniao_padrao)) ? (d.canal_reuniao_padrao as CanalReuniao) : "whatsapp",
    local_ou_link_padrao: typeof d.local_ou_link_padrao === "string" ? d.local_ou_link_padrao : "",
  };
}

export async function salvarPreferencias(advogadoId: string, p: { whatsapp: string | null; canal: CanalReuniao; local: string }): Promise<void> {
  const { error } = await supabase.from("advogado_preferencias").upsert({
    advogado_id: advogadoId, whatsapp_notificacao: p.whatsapp, canal_reuniao_padrao: p.canal, local_ou_link_padrao: p.local.trim() || null,
  }, { onConflict: "advogado_id" });
  if (error) throw new Error(error.code === "23514" ? "Confira o WhatsApp (55 + DDD + número) e o link (só https)." : error.code === "42501" ? "Você não pode alterar estas preferências." : "Não foi possível salvar.");
}

export async function statusAgora(advogadoId: string): Promise<StatusAgora | null> {
  const { data, error } = await supabase.rpc("crm_status_disponibilidade", { p_advogado_id: advogadoId });
  if (error) return null;
  const s = (data as { status?: unknown } | null)?.status;
  return isStatusAgora(s) ? s : null;
}

export interface AvisoReuniao {
  id: string;
  status_envio: "pendente" | "enviado" | "erro" | "sem_whatsapp_configurado";
  erro_tecnico: string | null;
  inicio: string;
  criado_em: string;
  enviado_em: string | null;
  reenvios: number;
}

export async function listarAvisos(advogadoId: string): Promise<AvisoReuniao[]> {
  const { data, error } = await supabase.from("crm_notificacoes_reuniao").select("id,status_envio,erro_tecnico,inicio,criado_em,enviado_em,reenvios")
    .eq("advogado_id", advogadoId).order("criado_em", { ascending: false }).limit(20);
  if (error) return [];
  return (data ?? []) as AvisoReuniao[];
}

export async function reenviarAviso(id: string): Promise<string> {
  const { data, error } = await supabase.rpc("crm_notificacao_reenviar", { p_id: id });
  if (error) {
    if (error.hint === "crm_reuniao_inativa") throw new Error("A reunião foi cancelada, remarcada ou já passou.");
    if (error.code === "54000") throw new Error("Limite de 5 reenvios deste aviso.");
    throw new Error("Não foi possível reenviar.");
  }
  return String(data);
}
