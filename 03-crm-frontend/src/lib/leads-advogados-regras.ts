/**
 * Leads por advogado (v16): regras puras da tela (testáveis no node --test, sem banco).
 * A validação espelha a RPC crm_adicionar_lead_advogado; quem decide é o banco.
 */

/**
 * Quem abre a tela: sócio, desenvolvedor e marketing digital (abas por advogado) e advogado (só os dele).
 * v18: o marketing audita a jornada (origem, qualificação, etapa, conversão), só leitura; o banco não
 * entrega relato nem CPF nas views (vw_rastreamento_ponta_a_ponta).
 */
export const CARGOS_LEADS = ["socio", "advogado", "desenvolvedor", "marketing_digital"] as const;
export function podeVerLeadsPorAdvogado(cargo: string): boolean {
  return (CARGOS_LEADS as readonly string[]).includes(cargo);
}
/** Abas por advogado: sócio, desenvolvedor e marketing digital. */
export function veEquipeNosLeads(cargo: string): boolean {
  return cargo === "socio" || cargo === "desenvolvedor" || cargo === "marketing_digital";
}
/** Cadastrar lead, mudar etapa e escolher responsável: todos que abrem a tela, menos o marketing (só leitura). */
export function podeEditarLeads(cargo: string): boolean {
  return podeVerLeadsPorAdvogado(cargo) && cargo !== "marketing_digital";
}

export const CANAIS_LEAD = ["manual", "indicacao", "meta_ads", "google_ads"] as const;
export type CanalLead = (typeof CANAIS_LEAD)[number];
export const CANAL_LEAD_LABEL: Record<CanalLead, string> = {
  manual: "Manual", indicacao: "Indicação", meta_ads: "Meta Ads", google_ads: "Google Ads",
};

export interface NovoLead {
  nome: string;
  telefone: string;
  area: string;
  tipoCaso: string;
  canal: CanalLead;
  campanha: string;
  advogadoId: string | null;
}
export type ErrosNovoLead = Partial<Record<keyof NovoLead, string>>;

const AREAS = ["trabalhista", "empresarial", "civil", "cartorario_reurb", "previdenciario", "tributario"];
const CPF = /\d{3}\.?\d{3}\.?\d{3}-?\d{2}/;
const CNPJ = /\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/;

/** Telefone obrigatório: só dígitos com 55 (mesmo formato do bot). null = inválido. */
export function telefoneLead(v: string): string | null {
  let d = v.replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return /^55[1-9][0-9]([2-8][0-9]{7}|9[0-9]{8})$/.test(d) ? d : null;
}

export function validarNovoLead(l: NovoLead): ErrosNovoLead {
  const e: ErrosNovoLead = {};
  const nome = l.nome.replace(/\s+/g, " ").trim();
  if (nome.length < 2 || nome.length > 120 || !/\p{L}/u.test(nome) || /[<>]/.test(nome)) e.nome = "Informe o nome do cliente (2 a 120 caracteres).";
  else if (CPF.test(nome)) e.nome = "Não coloque CPF/CNPJ no nome (LGPD).";
  if (!telefoneLead(l.telefone)) e.telefone = "Telefone obrigatório: DDD + número, ex.: (66) 99999-0000.";
  if (!AREAS.includes(l.area)) e.area = "Escolha a área jurídica.";
  const tipo = l.tipoCaso.trim();
  if (tipo.length > 120 || /[<>]/.test(tipo)) e.tipoCaso = "Tipo de caso: até 120 caracteres.";
  else if (CPF.test(tipo) || CNPJ.test(tipo)) e.tipoCaso = "Não registre CPF/CNPJ aqui (LGPD).";
  if (!(CANAIS_LEAD as readonly string[]).includes(l.canal)) e.canal = "Escolha a origem.";
  const camp = l.campanha.trim();
  if (camp.length > 150 || /[<>"]/.test(camp)) e.campanha = "Campanha: até 150 caracteres, sem < > \".";
  else if (CPF.test(camp) || CNPJ.test(camp)) e.campanha = "Não registre CPF/CNPJ aqui (LGPD).";
  return e;
}

/** Corpo da RPC (o banco ignora p_advogado_id de quem não é sócio). */
export function paraRpcLead(l: NovoLead, podeEscolher: boolean) {
  return {
    p_nome_cliente: l.nome.replace(/\s+/g, " ").trim(),
    p_telefone: telefoneLead(l.telefone) ?? l.telefone,
    p_area: l.area,
    p_tipo_caso: l.tipoCaso.trim() || null,
    p_canal: l.canal,
    p_utm_campaign: l.campanha.trim() || null,
    p_utm_source: null,
    p_advogado_id: podeEscolher ? l.advogadoId : null,
  };
}

export interface Metricas {
  total: number;
  emAndamento: number;
  convertidos: number;
  adsEnviadas: number;
}
/** Taxa de conversão em %, com 1 casa (igual à view). Sem lead: 0. */
export function taxaConversao(m: Pick<Metricas, "total" | "convertidos">): number {
  return m.total > 0 ? Math.round((m.convertidos / m.total) * 1000) / 10 : 0;
}

/** "+55 (66) 98111-2233". Outro formato aparece como veio. */
export function formatarTelefoneLead(t: string | null): string {
  const d = (t ?? "").replace(/\D/g, "");
  const m = d.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : t || "—";
}

/** Link individual do advogado num formulário: /f/<formulário>?adv=<slug do advogado>. */
export function linkIndividual(origem: string, formularioSlug: string, advogadoSlug: string | null): string | null {
  if (!advogadoSlug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(advogadoSlug) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(formularioSlug)) return null;
  return `${origem}/f/${formularioSlug}?adv=${advogadoSlug}`;
}
