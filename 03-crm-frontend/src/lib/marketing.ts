import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import {
  isCanal,
  isStatusEnvio,
  type Canal,
  type IntegracaoForm,
  type IntegracaoGravar,
  type StatusEnvio,
} from "@/lib/marketing-regras";

/**
 * Dados do módulo de marketing (v13). Tudo passa pelo RLS / RPCs do banco:
 * - crm_marketing_painel: só contagens e somas (sem nome, telefone, relato, área ou id de ficha);
 * - crm_conversoes_ads: fila de disparos (sem dado pessoal);
 * - crm_integracoes_ads: ids públicos das contas (tokens ficam nos secrets da Edge Function);
 * - Edge disparar-conversao-ads: status das conexões (só nomes de secrets que faltam) e "processar".
 */

export interface LinhaCanal {
  canal: Canal;
  leads: number;
  qualificados: number;
  fechados: number;
  valor_fechado: number | null;
}
export interface LinhaCampanha extends LinhaCanal {
  campanha: string | null;
  anuncio: string | null;
}
export interface PainelMarketing {
  leads: number;
  /** v14: só o sócio recebe o valor contratado (marketing não infere honorários individuais). */
  mostra_valor: boolean;
  por_canal: LinhaCanal[];
  por_campanha: LinhaCampanha[];
  por_etapa: Record<string, number>;
  disparos: { plataforma: string; status: StatusEnvio; total: number }[];
  ultimo_envio: { meta: string | null; google: string | null };
}

export interface Disparo {
  id: string;
  plataforma: "meta" | "google";
  evento: string;
  status_envio: StatusEnvio;
  tentativas: number;
  erro_tecnico: string | null;
  criado_em: string;
  enviado_em: string | null;
}

export interface StatusConexoes {
  meta: { ativo: boolean; idsConfigurados: boolean; secretsFaltando: string[] };
  google: { ativo: boolean; idsConfigurados: boolean; secretsFaltando: string[] };
  agendadorConfigurado: boolean;
  enviarValor: boolean;
}

export interface OrigemMarketing {
  canal: Canal;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  ad_id: string | null;
  ad_headline: string | null;
  disparos: { plataforma: string; evento: string; status_envio: StatusEnvio; enviado_em: string | null }[];
}

const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);

function normalizarPainel(r: Record<string, unknown> | null): PainelMarketing {
  const linhaCanal = (x: Record<string, unknown>): LinhaCanal => ({
    canal: isCanal(x.canal) ? x.canal : "organico",
    leads: num(x.leads),
    qualificados: num(x.qualificados),
    fechados: num(x.fechados),
    valor_fechado: x.valor_fechado === null || x.valor_fechado === undefined ? null : num(x.valor_fechado),
  });
  const lista = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  return {
    leads: num(r?.leads),
    mostra_valor: r?.mostra_valor === true,
    por_canal: lista(r?.por_canal).map(linhaCanal),
    por_campanha: lista(r?.por_campanha).map((x) => ({
      ...linhaCanal(x),
      campanha: typeof x.campanha === "string" ? x.campanha : null,
      anuncio: typeof x.anuncio === "string" ? x.anuncio : null,
    })),
    por_etapa: (r?.por_etapa && typeof r.por_etapa === "object" ? r.por_etapa : {}) as Record<string, number>,
    disparos: lista(r?.disparos)
      .filter((x) => isStatusEnvio(x.status))
      .map((x) => ({ plataforma: String(x.plataforma), status: x.status as StatusEnvio, total: num(x.total) })),
    ultimo_envio: {
      meta: (r?.ultimo_envio as { meta?: string | null } | undefined)?.meta ?? null,
      google: (r?.ultimo_envio as { google?: string | null } | undefined)?.google ?? null,
    },
  };
}

export async function carregarPainelMarketing(inicio: Date, fim: Date): Promise<PainelMarketing> {
  const { data, error } = await supabase.rpc("crm_marketing_painel", { p_inicio: inicio.toISOString(), p_fim: fim.toISOString() });
  if (error) throw new Error(error.code === "42501" ? "Seu cargo não tem acesso ao painel de marketing." : "Não foi possível carregar o painel de marketing.");
  return normalizarPainel(data as Record<string, unknown> | null);
}

/** Disparos que pedem atenção (erro, sem configuração, pendentes) e os últimos enviados. */
export async function listarDisparos(): Promise<Disparo[]> {
  const { data, error } = await supabase
    .from("crm_conversoes_ads")
    .select("id,plataforma,evento,status_envio,tentativas,erro_tecnico,criado_em,enviado_em")
    .order("criado_em", { ascending: false })
    .limit(100)
    .overrideTypes<Disparo[], { merge: false }>();
  if (error) throw new Error("Não foi possível carregar a fila de disparos.");
  return data ?? [];
}

export async function reprocessarDisparos(ids: string[] | null): Promise<number> {
  const { data, error } = await supabase.rpc("crm_conversoes_reprocessar", { p_ids: ids });
  if (error) {
    if (error.code === "54000") throw new Error("Limite de 20 reprocessamentos por hora atingido.");
    if (error.code === "42501") throw new Error("Seu cargo não pode reprocessar disparos.");
    throw new Error("Não foi possível reprocessar agora.");
  }
  return Number(data) || 0;
}

const CAMPOS_CONFIG =
  "meta_pixel_id,meta_waba_id,meta_ativo,google_customer_id,google_conversion_action_id,google_conversion_action_lead_id,google_ativo,enviar_valor,atualizado_em";

export async function carregarIntegracao(): Promise<(IntegracaoForm & { atualizado_em: string | null }) | null> {
  const { data, error } = await supabase.from("crm_integracoes_ads").select(CAMPOS_CONFIG).maybeSingle();
  if (error) throw new Error("Não foi possível carregar a configuração das integrações.");
  if (!data) return null;
  const d = data as Record<string, unknown>;
  const t = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  return {
    meta_pixel_id: t("meta_pixel_id"),
    meta_waba_id: t("meta_waba_id"),
    meta_ativo: d.meta_ativo === true,
    google_customer_id: t("google_customer_id"),
    google_conversion_action_id: t("google_conversion_action_id"),
    google_conversion_action_lead_id: t("google_conversion_action_lead_id"),
    google_ativo: d.google_ativo === true,
    enviar_valor: d.enviar_valor === true,
    atualizado_em: typeof d.atualizado_em === "string" ? d.atualizado_em : null,
  };
}

/** Só as colunas editáveis (GRANT por coluna no banco); autoria e data vêm do gatilho. */
export async function salvarIntegracao(dados: IntegracaoGravar): Promise<void> {
  const { error } = await supabase.from("crm_integracoes_ads").update(dados).eq("id", true);
  if (error) throw new Error(error.code === "23514" ? "Confira os ids: algum está fora do formato." : "Não foi possível salvar a configuração.");
}

async function chamarDisparo<T>(acao: "status" | "processar"): Promise<T> {
  const { data, error } = await supabase.functions.invoke("disparar-conversao-ads", { body: { acao } });
  if (!error) return data as T;
  if (error instanceof FunctionsHttpError) {
    const r = error.context as Response;
    if (r.status === 404) throw new Error("A Edge Function disparar-conversao-ads não está implantada.");
    const j = (await r.json().catch(() => null)) as { erro?: unknown } | null;
    throw new Error(typeof j?.erro === "string" ? j.erro.slice(0, 300) : `Serviço de disparo respondeu HTTP ${r.status}.`);
  }
  throw new Error("Serviço de disparo indisponível.");
}

export const statusConexoes = () => chamarDisparo<StatusConexoes>("status");
export const processarAgora = () =>
  chamarDisparo<{ processados: number; enviados: number; erros: number; ignorados: number; reagendados: number }>("processar");

/** Bloco da ficha no atendimento: origem e disparos (RLS = quem vê a ficha). null = sem v13 ou sem dado. */
export async function buscarOrigemMarketing(fichaId: string): Promise<OrigemMarketing | null> {
  const [a, c] = await Promise.all([
    supabase.from("crm_atribuicao_leads").select("canal,utm_source,utm_medium,utm_campaign,ad_id,ad_headline").eq("ficha_id", fichaId).maybeSingle(),
    supabase.from("crm_conversoes_ads").select("plataforma,evento,status_envio,enviado_em").eq("ficha_id", fichaId).order("criado_em"),
  ]);
  if (a.error || !a.data || !isCanal(a.data.canal)) return null;
  return {
    ...(a.data as Omit<OrigemMarketing, "disparos">),
    disparos: c.error ? [] : ((c.data ?? []) as OrigemMarketing["disparos"]).filter((d) => isStatusEnvio(d.status_envio)),
  };
}
