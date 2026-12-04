import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import type { EtapaFunil, MotivoPerda } from "@/lib/funil";
import { paraRpcLead, type Metricas, type NovoLead } from "@/lib/leads-advogados-regras";

/**
 * Leads por advogado (v16). Tudo pelo RLS (views security_invoker):
 * - sócio vê o escritório; advogado, só os dele (e os sem responsável da área);
 * - desenvolvedor, só os de teste; marketing digital (v18) lê a equipe real, só leitura, sem relato nem CPF.
 * Mudança de etapa: fichas_clientes, o mesmo caminho do "Editar lead" (gatilho crm_fichas_lead).
 * O CRM não escreve em dfu_*.
 */

export interface ResumoAdvogado {
  advogado_id: string;
  advogado_nome: string;
  advogado_slug: string | null;
  advogado_cargo: string;
  total_leads: number;
  leads_convertidos: number;
  leads_em_andamento: number;
  leads_qualificados: number;
  conversoes_ads_disparadas: number;
  taxa_conversao_pct: number;
}

export interface LeadAdvogado {
  ficha_id: string;
  advogado_id: string | null;
  advogado_nome: string | null;
  nome_cliente: string;
  telefone: string;
  area: string;
  tipo_caso: string | null;
  etapa: EtapaFunil;
  criado_em: string;
  canal: string;
  utm_campaign: string | null;
  ad_headline: string | null;
  convertido: boolean;
  qualificado: boolean;
  ativo: boolean;
  conversao_ads_enviada: boolean;
  /** v18 (ausente antes da migração). */
  status_qualificacao?: string | null;
}

const LIMITE_LISTA = 100;

function semMigracao(e: PostgrestError): boolean {
  return ["42P01", "PGRST205", "42703"].includes(e.code);
}

export async function carregarResumo(): Promise<ResumoAdvogado[]> {
  const { data, error } = await supabase.from("vw_resumo_marketing_advogados").select("*");
  if (error) throw new Error(semMigracao(error) ? "Aplique a migração v16 para ver os leads por advogado." : "Não foi possível carregar o resumo.");
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    advogado_id: String(r.advogado_id), advogado_nome: String(r.advogado_nome ?? ""), advogado_slug: (r.advogado_slug as string | null) ?? null,
    advogado_cargo: String(r.advogado_cargo ?? ""), total_leads: Number(r.total_leads) || 0, leads_convertidos: Number(r.leads_convertidos) || 0,
    leads_em_andamento: Number(r.leads_em_andamento) || 0, leads_qualificados: Number(r.leads_qualificados) || 0,
    conversoes_ads_disparadas: Number(r.conversoes_ads_disparadas) || 0, taxa_conversao_pct: Number(r.taxa_conversao_pct) || 0,
  }));
}

/** Contagens exatas no banco (head), para os cards: filtro opcional por advogado. */
export async function carregarMetricas(advogadoId: string | null): Promise<Metricas> {
  const base = () => {
    const q = supabase.from("vw_marketing_leads_advogados").select("ficha_id", { count: "exact", head: true });
    return advogadoId ? q.eq("advogado_id", advogadoId) : q;
  };
  const [t, a, c, ads] = await Promise.all([
    base(),
    base().eq("convertido", false).eq("ativo", true),
    base().eq("convertido", true),
    base().eq("conversao_ads_enviada", true),
  ]);
  const erro = [t, a, c, ads].find((r) => r.error)?.error;
  if (erro) throw new Error(semMigracao(erro) ? "Aplique a migração v16 para ver os leads por advogado." : "Não foi possível carregar as métricas.");
  return { total: t.count ?? 0, emAndamento: a.count ?? 0, convertidos: c.count ?? 0, adsEnviadas: ads.count ?? 0 };
}

export async function carregarLeads(advogadoId: string | null): Promise<LeadAdvogado[]> {
  const colunas = "ficha_id,advogado_id,advogado_nome,nome_cliente,telefone,area,tipo_caso,etapa,criado_em,canal,utm_campaign,ad_headline,convertido,qualificado,ativo,conversao_ads_enviada";
  const consulta = (cols: string) => {
    const q = supabase.from("vw_marketing_leads_advogados").select(cols).order("criado_em", { ascending: false }).limit(LIMITE_LISTA);
    return (advogadoId ? q.eq("advogado_id", advogadoId) : q).overrideTypes<LeadAdvogado[], { merge: false }>();
  };
  // v18: status da qualificação; banco ainda na v16 (42703) responde sem ele.
  let { data, error } = await consulta(`${colunas},status_qualificacao`);
  if (error?.code === "42703") ({ data, error } = await consulta(colunas));
  if (error) throw new Error(semMigracao(error) ? "Aplique a migração v16 para ver os leads por advogado." : "Não foi possível carregar os leads.");
  return data ?? [];
}
export const LIMITE_LEADS = LIMITE_LISTA;

/** Slug do próprio usuário (link individual). null se não tiver. */
export async function meuSlug(advogadoId: string): Promise<string | null> {
  const { data } = await supabase.from("advogados").select("slug").eq("id", advogadoId).maybeSingle();
  return (data as { slug?: string | null } | null)?.slug ?? null;
}

/** Advogados e sócios ativos com slug (para o sócio: links individuais e advogado padrão do formulário). */
export async function advogadosDeCampanha(): Promise<{ id: string; nome: string; slug: string | null }[]> {
  const { data, error } = await supabase.from("advogados").select("id,nome,slug").eq("ativo", true).in("cargo", ["advogado", "socio"]).order("nome");
  if (error) return [];
  return (data ?? []) as { id: string; nome: string; slug: string | null }[];
}

const MENSAGEM_HINT: Record<string, string> = {
  crm_sem_acesso: "Seu usuário não pode cadastrar leads.",
  crm_responsavel_invalido: "Responsável inválido: escolha alguém ativo da equipe.",
  crm_ficha_nome: "Nome do cliente inválido.",
  crm_ficha_telefone: "Telefone obrigatório: DDD + número.",
  crm_ficha_area: "Área jurídica inválida.",
  crm_lead_tipo: "Tipo de caso: até 120 caracteres.",
  crm_lead_canal: "Origem inválida.",
  crm_lead_campanha: "Campanha inválida.",
  crm_dado_pessoal: "Não registre CPF/CNPJ aqui (LGPD).",
  crm_ficha_limite: "Limite de 30 leads cadastrados por hora atingido.",
};

export async function adicionarLead(l: NovoLead, podeEscolher: boolean): Promise<string> {
  const { data, error } = await supabase.rpc("crm_adicionar_lead_advogado", paraRpcLead(l, podeEscolher));
  if (error) {
    if (error.code === "PGRST202") throw new Error("Aplique a migração v16 no Supabase.");
    throw new Error(MENSAGEM_HINT[error.hint ?? ""] ?? "Não foi possível cadastrar o lead.");
  }
  return String(data);
}

/** Mesmo caminho do "Editar lead": fichas_clientes + gatilho crm_fichas_lead (regra de ouro). */
export async function mudarEtapa(fichaId: string, d: {
  etapa: EtapaFunil; proximaAcao: string | null; proximaAcaoEm: string | null; motivoPerda: MotivoPerda | null;
}): Promise<void> {
  const { error } = await supabase.from("fichas_clientes")
    .update({ etapa_funil: d.etapa, proxima_acao: d.proximaAcao, proxima_acao_em: d.proximaAcaoEm, motivo_perda: d.etapa === "perdido" ? d.motivoPerda : null })
    .eq("id", fichaId).select("id").single();
  if (!error) return;
  if (error.hint === "crm_proxima_acao_obrigatoria") throw new Error("Lead ativo precisa de próxima ação e data (regra de ouro).");
  if (error.hint === "crm_dado_pessoal") throw new Error("Não registre CPF/CNPJ na próxima ação (LGPD).");
  if (`${error.message} ${error.details ?? ""}`.includes("fichas_perdido_exige_motivo")) throw new Error("Informe o motivo de perda.");
  if (error.code === "PGRST116" || error.code === "42501") throw new Error("Lead não encontrado ou sem permissão para editar.");
  throw new Error("Não foi possível mudar a etapa.");
}
