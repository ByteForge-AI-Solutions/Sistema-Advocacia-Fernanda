import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import {
  MENSAGEM_ERRO_KANBAN, deFicha, deTarefa, normalizarProcesso,
  type CardKanban, type EntidadeKanban, type LinhaComercial, type LinhaTarefa, type NovaTarefa, type PrioridadeKanban,
} from "@/lib/kanban-regras";

/**
 * Kanban estilo Projuris (v20). Leitura pelas views (o banco filtra pelo cargo do JWT; sem relato nem
 * CPF); escrita só pelas RPCs crm_kanban_* (autoria e histórico gravados no banco). O CRM nunca
 * escreve direto nas tabelas do Kanban.
 */

const SEM_MIGRACAO = new Set(["42P01", "PGRST205", "PGRST202", "42703", "42883"]);

function erroKanban(e: PostgrestError, padrao: string): Error {
  if (SEM_MIGRACAO.has(e.code)) return new Error("Aplique a migração v20 (Kanban) no Supabase.");
  return new Error(MENSAGEM_ERRO_KANBAN[e.hint ?? ""] ?? padrao);
}

const COLUNAS_COMERCIAL =
  "ficha_id,nome_cliente,telefone,area,etapa,prioridade,proxima_acao,proxima_acao_em,criado_em,advogado_id,advogado_nome," +
  "classificacao_diagnostico,prioridade_diagnostico,checklist_total,checklist_feitos,valor_contratado";
const COLUNAS_TAREFAS =
  "id,titulo,descricao,area_juridica,coluna,posicao,prioridade,prazo_fatal,numero_processo,ficha_id,ficha_nome," +
  "advogado_id,advogado_nome,created_at,checklist_total,checklist_feitos";

export async function carregarComercial(): Promise<CardKanban[]> {
  const { data, error } = await supabase.from("vw_kanban_comercial_leitura").select(COLUNAS_COMERCIAL).limit(2000);
  if (error) throw erroKanban(error, "Não foi possível carregar o quadro comercial.");
  return ((data ?? []) as unknown as LinhaComercial[]).map(deFicha);
}

export async function carregarTarefas(): Promise<CardKanban[]> {
  const { data, error } = await supabase.from("vw_kanban_tarefas").select(COLUNAS_TAREFAS).limit(2000);
  if (error) throw erroKanban(error, "Não foi possível carregar a esteira jurídica.");
  return ((data ?? []) as unknown as LinhaTarefa[]).map(deTarefa);
}

export interface ItemChecklist {
  id: string;
  titulo: string;
  concluido: boolean;
  ordem: number;
  concluido_em: string | null;
}
export interface EventoHistorico {
  id: string;
  tipo: "comentario" | "movimentacao";
  texto: string;
  created_at: string;
  autor_nome: string | null;
}

export async function carregarChecklist(tipo: EntidadeKanban, id: string): Promise<ItemChecklist[]> {
  const { data, error } = await supabase.from("crm_kanban_checklists").select("id,titulo,concluido,ordem,concluido_em")
    .eq("entidade_tipo", tipo).eq("entidade_id", id).order("ordem");
  if (error) throw erroKanban(error, "Não foi possível carregar o checklist.");
  return (data ?? []) as ItemChecklist[];
}

/** Timeline unificada (movimentações automáticas + comentários), da mais nova para a mais antiga. */
export async function carregarHistorico(tipo: EntidadeKanban, id: string): Promise<EventoHistorico[]> {
  const { data, error } = await supabase.from("crm_kanban_comentarios").select("id,tipo,texto,created_at,autor:advogados!autor_id(nome)")
    .eq("entidade_tipo", tipo).eq("entidade_id", id).order("created_at", { ascending: false }).limit(200);
  if (error) throw erroKanban(error, "Não foi possível carregar o histórico.");
  return ((data ?? []) as unknown as (Omit<EventoHistorico, "autor_nome"> & { autor: { nome: string } | null })[])
    .map(({ autor, ...e }) => ({ ...e, autor_nome: autor?.nome ?? null }));
}

export async function moverCard(tipo: EntidadeKanban, id: string, destino: string, motivoPerda: string | null = null): Promise<void> {
  const { error } = await supabase.rpc("crm_kanban_mover_card",
    { p_entidade_tipo: tipo, p_entidade_id: id, p_coluna_destino: destino, p_motivo_perda: motivoPerda });
  if (error) throw erroKanban(error, "Não foi possível mover o card.");
}

export async function criarTarefa(t: NovaTarefa): Promise<string> {
  const { data, error } = await supabase.rpc("crm_kanban_tarefa_criar", {
    p_titulo: t.titulo.trim(), p_descricao: t.descricao.trim() || null, p_area_juridica: t.area, p_coluna: t.coluna,
    p_prioridade: t.prioridade, p_prazo_fatal: t.prazo || null, p_numero_processo: normalizarProcesso(t.numeroProcesso) || null,
    p_ficha_id: t.fichaId || null, p_advogado_id: t.advogadoId || null,
  });
  if (error) throw erroKanban(error, "Não foi possível criar a tarefa.");
  return String(data);
}

export interface EdicaoTarefa {
  titulo?: string;
  descricao?: string | null;
  area_juridica?: string;
  prioridade?: PrioridadeKanban;
  prazo_fatal?: string | null;
  numero_processo?: string | null;
  advogado_id?: string;
}

export async function atualizarTarefa(id: string, dados: EdicaoTarefa): Promise<void> {
  const { error } = await supabase.rpc("crm_kanban_tarefa_atualizar", { p_id: id, p_dados: dados });
  if (error) throw erroKanban(error, "Não foi possível salvar a tarefa.");
}

export async function salvarItemChecklist(tipo: EntidadeKanban, entidadeId: string, item: {
  id?: string | null; titulo?: string | null; concluido?: boolean | null; excluir?: boolean;
}): Promise<void> {
  const { error } = await supabase.rpc("crm_kanban_checklist_salvar", {
    p_entidade_tipo: tipo, p_entidade_id: entidadeId, p_item_id: item.id ?? null, p_titulo: item.titulo ?? null,
    p_concluido: item.concluido ?? null, p_excluir: item.excluir ?? false,
  });
  if (error) throw erroKanban(error, "Não foi possível salvar o checklist.");
}

export async function comentar(tipo: EntidadeKanban, entidadeId: string, texto: string): Promise<void> {
  const { error } = await supabase.rpc("crm_kanban_comentario_criar", { p_entidade_tipo: tipo, p_entidade_id: entidadeId, p_texto: texto });
  if (error) throw erroKanban(error, "Não foi possível registrar o comentário.");
}
