import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import type { AutorMensagem, MensagemHistorico } from "@/lib/outbound-regras";

/**
 * Conversa da Prospecção Outbound gravada no CRM (v22/v23): crm_outbound_mensagens (mensagens com autor:
 * lead, Cláudia/IA, equipe, campanha, follow-up, CRM) e crm_outbound_leads (origem do aviso e resumo
 * da qualificação da IA). Só leitura; o RLS usa a visibilidade da ficha (crm_pode_acessar_ficha_id):
 * o marketing digital e o desenvolvedor (fora das fichas de teste) não recebem nada.
 */
export interface LeadOutboundCrm {
  origem: string | null;
  resumo_qualificacao: string | null;
  campanha_nome: string | null;
  recebimentos: number;
  atualizado_em: string;
}

export interface ConversaOutbound {
  mensagens: MensagemHistorico[];
  leads: LeadOutboundCrm[];
  /** false = banco sem a v23 (só a primeira resposta, sem autor nem horário). */
  completa: boolean;
}

const SEM_TABELA = ["42P01", "PGRST205"];
const MAX_MENSAGENS = 1000;

interface LinhaMensagem {
  direcao: "entrada" | "saida";
  conteudo: string;
  recebido_em: string;
  autor?: AutorMensagem | null;
  template_nome?: string | null;
  enviado_em?: string | null;
}

/** null = sem a v22 (tabela inexistente). Conversa vazia = ficha sem prospecção outbound. */
export async function carregarConversaOutbound(fichaId: string): Promise<ConversaOutbound | null> {
  let completa = true;
  let r: { data: unknown[] | null; error: PostgrestError | null } = await supabase.from("crm_outbound_mensagens")
    .select("direcao,conteudo,recebido_em,autor,template_nome,enviado_em")
    .eq("ficha_id", fichaId).order("recebido_em").limit(MAX_MENSAGENS);
  if (r.error?.code === "42703") {
    completa = false;
    r = await supabase.from("crm_outbound_mensagens").select("direcao,conteudo,recebido_em").eq("ficha_id", fichaId).order("recebido_em").limit(MAX_MENSAGENS);
  }
  if (r.error) {
    if (SEM_TABELA.includes(r.error.code)) return null;
    throw new Error("Não foi possível carregar a conversa da prospecção.");
  }
  const linhas = (r.data ?? []) as LinhaMensagem[];
  // Ordem real da conversa: horário do Motor; sem ele (v22), a chegada ao CRM.
  const mensagens: MensagemHistorico[] = linhas
    .map((m) => ({
      direcao: m.direcao,
      autor: m.autor ?? (m.direcao === "entrada" ? "lead" : null),
      template_nome: m.template_nome ?? null,
      conteudo: m.conteudo,
      quando: m.enviado_em ?? m.recebido_em,
    }))
    .sort((a, b) => Date.parse(a.quando ?? "") - Date.parse(b.quando ?? ""));

  let leads: LeadOutboundCrm[] = [];
  if (completa) {
    const l = await supabase.from("crm_outbound_leads")
      .select("origem,resumo_qualificacao,campanha_nome,recebimentos,atualizado_em")
      .eq("ficha_id", fichaId).order("atualizado_em", { ascending: false });
    if (l.error && !SEM_TABELA.includes(l.error.code)) throw new Error("Não foi possível carregar o resumo da qualificação.");
    leads = (l.data ?? []) as LeadOutboundCrm[];
  }
  return { mensagens, leads, completa };
}
