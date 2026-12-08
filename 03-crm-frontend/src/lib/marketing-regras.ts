/**
 * Regras puras do módulo de marketing (v13), sem acesso ao banco (testáveis no node --test).
 *
 * Cargo 'marketing_digital': vê só /painel/marketing (métricas agregadas, origem dos leads, fila
 * de disparos e configuração não secreta). O banco é quem garante isso (RLS + RPCs); a tela só
 * espelha. As funções recebem `string` porque o tipo Cargo (advogados.ts, protegido por hash)
 * pode ainda não conhecer o cargo novo.
 */

export const CARGO_MARKETING = "marketing_digital";
export const ROTA_MARKETING = "/painel/marketing";

export function ehMarketing(cargo: string): boolean {
  return cargo === CARGO_MARKETING;
}

/** Quem abre o módulo de marketing: sócio e marketing_digital (mesma regra de crm_pode_marketing). */
export function podeVerMarketing(cargo: string): boolean {
  return cargo === "socio" || cargo === CARGO_MARKETING;
}

/** Rota liberada para quem é de marketing: só o próprio módulo. */
/** v18: a jornada dos leads (só leitura) também é do marketing. */
export const ROTA_LEADS = "/painel/leads";
/** v20: o quadro comercial do Kanban (só leitura, pela view vw_kanban_comercial_leitura). */
export const ROTA_KANBAN = "/painel/kanban";

export function rotaPermitidaMarketing(pathname: string): boolean {
  return [ROTA_MARKETING, ROTA_LEADS, ROTA_KANBAN].some((r) => pathname === r || pathname.startsWith(`${r}/`));
}

export type Canal = "meta_ads" | "google_ads" | "formulario" | "indicacao" | "organico" | "manual" | "outbound";
export const CANAIS: Canal[] = ["meta_ads", "google_ads", "formulario", "indicacao", "outbound", "organico", "manual"];
export const CANAL_INFO: Record<Canal, { label: string; descricao: string }> = {
  meta_ads: { label: "Meta Ads", descricao: "Anúncio Click-to-WhatsApp (Facebook/Instagram)" },
  google_ads: { label: "Google Ads", descricao: "Clique na landing page com código [Ref]" },
  formulario: { label: "Formulário", descricao: "Formulário externo sem anúncio identificado (v14)" },
  indicacao: { label: "Indicação", descricao: "Lead cadastrado no CRM com origem de indicação (v16)" },
  organico: { label: "Bot orgânico", descricao: "Chegou ao WhatsApp sem anúncio identificado" },
  manual: { label: "Cadastro manual", descricao: "Cadastrado pela equipe no CRM" },
  outbound: { label: "Prospecção Outbound", descricao: "Respondeu a uma campanha ativa no WhatsApp (Motor Outbound, v22)" },
};
export function isCanal(v: unknown): v is Canal {
  return typeof v === "string" && (CANAIS as string[]).includes(v);
}

export type StatusEnvio = "pendente" | "enviado" | "erro" | "ignorado_sem_configuracao";
export const STATUS_ENVIO: StatusEnvio[] = ["enviado", "pendente", "erro", "ignorado_sem_configuracao"];
export const STATUS_ENVIO_INFO: Record<StatusEnvio, { label: string; estilo: string }> = {
  enviado: { label: "Enviado", estilo: "bg-emerald-50 text-emerald-800 ring-emerald-600/20" },
  pendente: { label: "Pendente", estilo: "bg-sky-50 text-sky-800 ring-sky-600/20" },
  erro: { label: "Erro", estilo: "bg-red-50 text-red-800 ring-red-600/20" },
  ignorado_sem_configuracao: { label: "Sem configuração", estilo: "bg-amber-50 text-amber-900 ring-amber-600/25" },
};
export function isStatusEnvio(v: unknown): v is StatusEnvio {
  return typeof v === "string" && (STATUS_ENVIO as string[]).includes(v);
}

export const EVENTO_LABEL: Record<string, string> = { Lead: "Lead qualificado", ContractClosed: "Contrato fechado" };
export const PLATAFORMA_LABEL: Record<string, string> = { meta: "Meta", google: "Google" };

/** Códigos técnicos da fila → texto para a equipe (o código cru continua no título). */
export function explicarErro(codigo: string | null): string {
  if (!codigo) return "";
  if (codigo.endsWith("_sem_configuracao")) return "Integração desligada ou secret ausente";
  if (codigo === "meta_evento_expirado") return "Mais de 7 dias: a Meta não aceita mais";
  if (codigo.includes("oauth")) return "Credencial do Google recusada";
  if (/_http_4\d\d$/.test(codigo)) return "Recusado pela plataforma (dados ou permissão)";
  if (/_http_5\d\d$|indisponivel/.test(codigo)) return "Plataforma indisponível; nova tentativa automática";
  if (codigo === "google_falha_parcial") return "Google recusou a conversão (gclid ou ação)";
  return "Falha técnica";
}

export interface IntegracaoForm {
  meta_pixel_id: string;
  meta_waba_id: string;
  meta_ativo: boolean;
  google_customer_id: string;
  google_conversion_action_id: string;
  google_conversion_action_lead_id: string;
  google_ativo: boolean;
  enviar_valor: boolean;
}

export type IntegracaoGravar = Omit<IntegracaoForm, "meta_pixel_id" | "meta_waba_id" | "google_customer_id" |
  "google_conversion_action_id" | "google_conversion_action_lead_id"> & {
  meta_pixel_id: string | null;
  meta_waba_id: string | null;
  google_customer_id: string | null;
  google_conversion_action_id: string | null;
  google_conversion_action_lead_id: string | null;
};

const soDigitos = (v: string) => v.replace(/[\s.-]/g, "");

/** Mesmos formatos dos CHECKs de crm_integracoes_ads. O Google mostra a conta como 123-456-7890. */
export function validarIntegracao(f: IntegracaoForm): { dados: IntegracaoGravar } | { erro: string } {
  const pixel = soDigitos(f.meta_pixel_id);
  const waba = soDigitos(f.meta_waba_id);
  const conta = soDigitos(f.google_customer_id);
  const acao = soDigitos(f.google_conversion_action_id);
  const acaoLead = soDigitos(f.google_conversion_action_lead_id);
  if (pixel && !/^[0-9]{5,20}$/.test(pixel)) return { erro: "ID do conjunto de dados (pixel) da Meta: só números." };
  if (waba && !/^[0-9]{5,20}$/.test(waba)) return { erro: "ID da conta do WhatsApp Business (WABA): só números." };
  if (conta && !/^[0-9]{10}$/.test(conta)) return { erro: "ID da conta do Google Ads: 10 números (ex.: 123-456-7890)." };
  if (acao && !/^[0-9]{1,20}$/.test(acao)) return { erro: "ID da ação de conversão (fechamento): só números." };
  if (acaoLead && !/^[0-9]{1,20}$/.test(acaoLead)) return { erro: "ID da ação de conversão (lead): só números." };
  if (f.meta_ativo && (!pixel || !waba)) return { erro: "Para ligar a Meta, preencha o pixel e a conta do WhatsApp Business." };
  if (f.google_ativo && (!conta || !acao)) return { erro: "Para ligar o Google, preencha a conta e a ação de conversão." };
  return {
    dados: {
      meta_pixel_id: pixel || null,
      meta_waba_id: waba || null,
      meta_ativo: f.meta_ativo,
      google_customer_id: conta || null,
      google_conversion_action_id: acao || null,
      google_conversion_action_lead_id: acaoLead || null,
      google_ativo: f.google_ativo,
      enviar_valor: f.enviar_valor,
    },
  };
}

/** Taxa em 0..1; sem base, null (a tela mostra "—" em vez de 0%). */
export function taxa(parte: number, total: number): number | null {
  return total > 0 ? parte / total : null;
}
