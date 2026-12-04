import { supabase } from "@/lib/supabase/client";
import type { EtapaFunil } from "@/lib/funil";

/**
 * Jornada do lead de ponta a ponta (v18): vw_rastreamento_ponta_a_ponta.
 * O banco filtra pelo cargo do JWT: cada um vê as fichas que já via; o marketing vê a equipe real.
 * A view NÃO tem o relato do caso nem CPF: o que aparece aqui pode ir para qualquer desses cargos.
 */
export interface JornadaLead {
  ficha_id: string;
  advogado_id: string | null;
  advogado_nome: string | null;
  nome_cliente: string;
  telefone: string;
  area: string;
  tipo_caso: string | null;
  etapa: EtapaFunil;
  criado_em: string;
  atualizado_em: string | null;
  canal: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  ad_id: string | null;
  ad_headline: string | null;
  gclid: string | null;
  fbclid: string | null;
  ctwa_clid: string | null;
  ref_code: string | null;
  formulario_titulo: string | null;
  advogado_campanha_id: string | null;
  idade_lead: number | null;
  razao_social: string | null;
  status_qualificacao: string | null;
  melhor_horario_contato: string | null;
  qualificacao_dados: Record<string, unknown> | null;
  qualificado: boolean;
  convertido: boolean;
  ativo: boolean;
  conversao_ads_enviada: boolean;
  conversao_ads_status: "enviado" | "pendente" | "erro" | "ignorado_sem_configuracao" | null;
  conversao_ads_eventos: string[] | null;
}

const COLUNAS =
  "ficha_id,advogado_id,advogado_nome,nome_cliente,telefone,area,tipo_caso,etapa,criado_em,atualizado_em,canal," +
  "utm_source,utm_medium,utm_campaign,utm_content,ad_id,ad_headline,gclid,fbclid,ctwa_clid,ref_code,formulario_titulo,advogado_campanha_id," +
  "idade_lead,razao_social,status_qualificacao,melhor_horario_contato,qualificacao_dados,qualificado,convertido,ativo," +
  "conversao_ads_enviada,conversao_ads_status,conversao_ads_eventos";

/** null = ficha fora do alcance do usuário (ou inexistente). */
export async function carregarJornada(fichaId: string): Promise<JornadaLead | null> {
  const { data, error } = await supabase.from("vw_rastreamento_ponta_a_ponta").select(COLUNAS).eq("ficha_id", fichaId).maybeSingle();
  if (error) {
    throw new Error(["42P01", "PGRST205", "42703"].includes(error.code)
      ? "Aplique a migração v18 para ver a jornada do lead."
      : "Não foi possível carregar a jornada do lead.");
  }
  return (data as JornadaLead | null) ?? null;
}
