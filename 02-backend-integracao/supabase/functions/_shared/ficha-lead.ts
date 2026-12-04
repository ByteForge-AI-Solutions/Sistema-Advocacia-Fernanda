/**
 * Lead novo do formulário (v18): regras puras da Edge submeter-formulario-campanha (sem rede).
 *
 * - CAMPOS_QUALIFICACAO / validarQualificacao: perfil e qualificação estruturada que a página
 *   pública pode mandar (parâmetros do link de campanha ou campos do formulário). Lista fechada;
 *   o banco normaliza de novo (crm_qualificacao_normalizar) e descarta o que não reconhecer.
 * - montarMensagemLead / corpoAvisoLead: resumo do lead no WhatsApp do advogado responsável
 *   (cliente, link wa.me, perfil, qualificação, origem e link do CRM). O relato do caso NÃO vai
 *   (sigilo profissional): só os dados estruturados que o próprio lead informou.
 */

export const CAMPOS_PERFIL = ["idade", "razao_social", "cidade"] as const;
export const CAMPOS_QUALIFICACAO = [
  ...CAMPOS_PERFIL,
  "eh_responsavel", "nome_responsavel_terceiro", "telefone_responsavel_terceiro", "numero_processo", "tribunal",
  "exequente", "data_distribuicao", "valor_causa", "situacao_citacao", "conhecimento_previo", "interesse_analise",
  "melhor_horario",
] as const;
export type CampoQualificacao = (typeof CAMPOS_QUALIFICACAO)[number];

const LISTA = CAMPOS_QUALIFICACAO as readonly string[];
const CONTROLE = /[\u0000-\u001F\u007F]/;

/**
 * Valida o objeto de qualificação: só chaves conhecidas, texto até 200 caracteres (ou número de
 * idade), sem caractere de controle nem HTML. Vazio = null. Inválido = erro (pedido recusado).
 */
export function validarQualificacao(v: unknown): Record<string, string> | null | { erro: string } {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) return { erro: "Qualificação inválida." };
  const saida: Record<string, string> = {};
  for (const [k, bruto] of Object.entries(v as Record<string, unknown>)) {
    if (!LISTA.includes(k)) return { erro: "Qualificação inválida." };
    const t = typeof bruto === "number" && Number.isInteger(bruto) ? String(bruto) : bruto;
    if (typeof t !== "string" || t.length > 200 || CONTROLE.test(t) || /[<>]/.test(t)) return { erro: "Qualificação inválida." };
    if (t.trim()) saida[k] = t.trim();
  }
  return Object.keys(saida).length ? saida : null;
}

export interface AvisoLead {
  ficha_id: string;
  whatsapp: string;
  area: string | null;
  formulario: string | null;
  qualificacao: Record<string, unknown> | null;
  status_qualificacao: string | null;
  canal: string | null;
  campanha: string | null;
  fonte: string | null;
}

const AREAS: Record<string, string> = {
  trabalhista: "Direito do Trabalho", empresarial: "Direito Empresarial", civil: "Direito Civil",
  cartorario_reurb: "Cartorário / REURB", previdenciario: "Direito Previdenciário", tributario: "Direito Tributário",
};
const CANAIS: Record<string, string> = {
  meta_ads: "Meta Ads", google_ads: "Google Ads", formulario: "Formulário do site", organico: "Orgânico",
  manual: "Cadastro manual", indicacao: "Indicação",
};
export const STATUS_QUALIFICACAO: Record<string, string> = {
  qualificado: "Qualificado", indicacao_terceiro: "Indicou outra pessoa", sem_interesse: "Sem interesse", pendente: "Pendente",
};
const HORARIOS: Record<string, string> = { manha: "manhã", tarde: "tarde", agora: "agora" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const WHATSAPP = /^55[1-9][0-9]9?[0-9]{8}$/;

/** Linha única, sem controle, com limite (vira variável de template). */
export function limparLinha(v: unknown, max = 200): string {
  return (typeof v === "string" || typeof v === "number" ? String(v) : "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function telefoneLegivel(t: string | null): string {
  const m = (t ?? "").replace(/\D/g, "").match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : "não informado";
}

/** Link do CRM para abrir a jornada do lead. Só https e só origem simples (sem caminho). */
export function linkCrm(origemCrm: string | null, fichaId: string): string | null {
  if (!origemCrm || !/^https:\/\/[A-Za-z0-9.-]+(:[0-9]{2,5})?$/.test(origemCrm) || !UUID.test(fichaId)) return null;
  return `${origemCrm}/painel/leads?ficha=${fichaId}`;
}

/** As 6 variáveis do template (ordem {{1}}..{{6}}): cliente, WhatsApp, perfil, qualificação, origem, CRM. */
export function variaveisAvisoLead(a: AvisoLead, cliente: { nome: string | null; telefone: string | null }, crm: string | null): string[] {
  const q = a.qualificacao ?? {};
  const tel = (cliente.telefone ?? "").replace(/\D/g, "");
  const perfil = [
    q.idade ? `${limparLinha(q.idade, 3)} anos` : "",
    limparLinha(q.razao_social, 150),
    limparLinha(q.cidade, 80),
  ].filter(Boolean).join(" · ") || "não informado";
  const detalhes = [
    q.eh_responsavel === "sim" ? "é o responsável" : q.eh_responsavel === "nao" ? "indicou outra pessoa" : "",
    q.conhecimento_previo === "ja_sabia" ? "já sabia do processo" : q.conhecimento_previo === "nao_sabia" ? "não sabia do processo"
      : q.conhecimento_previo === "falar_especialista" ? "quer falar com especialista" : "",
    q.interesse_analise === "sim" ? "quer a análise" : q.interesse_analise === "agora_nao" ? "análise: agora não" : "",
    typeof q.melhor_horario === "string" && HORARIOS[q.melhor_horario] ? `melhor horário: ${HORARIOS[q.melhor_horario]}` : "",
    q.numero_processo ? `processo ${limparLinha(q.numero_processo, 30)}${q.tribunal ? ` (${limparLinha(q.tribunal, 40)})` : ""}` : "",
  ].filter(Boolean).join("; ");
  const status = STATUS_QUALIFICACAO[a.status_qualificacao ?? ""] ?? "Pendente";
  const origem = [
    a.formulario ? `Formulário "${limparLinha(a.formulario, 120)}"` : "",
    CANAIS[a.canal ?? ""] ?? "",
    a.campanha ? `campanha ${limparLinha(a.campanha, 150)}` : "",
    AREAS[a.area ?? ""] ?? "",
  ].filter(Boolean).join(" · ") || "não informada";
  return [
    `${limparLinha(cliente.nome, 120) || "Lead"} — ${telefoneLegivel(cliente.telefone)}`,
    WHATSAPP.test(tel) ? `https://wa.me/${tel}` : "não informado",
    perfil,
    detalhes ? `${status} — ${detalhes}` : status,
    origem,
    crm ?? "abra o CRM em Leads por advogado",
  ];
}

export function montarMensagemLead(a: AvisoLead, cliente: { nome: string | null; telefone: string | null }, crm: string | null): string {
  const [c, wa, perfil, qualif, origem, link] = variaveisAvisoLead(a, cliente, crm);
  return [
    "🔔 Novo lead para você.",
    "",
    `👤 Cliente: ${c}`,
    `💬 WhatsApp: ${wa}`,
    `🧾 Perfil: ${perfil}`,
    `✅ Qualificação: ${qualif}`,
    `📣 Origem: ${origem}`,
    `🔗 CRM: ${link}`,
    "",
    "Aviso automático do CRM Dias & Fernandes.",
  ].join("\n");
}

/** Corpo da Cloud API: template aprovado (fora da janela de 24 h) ou texto (dentro dela). */
export function corpoAvisoLead(a: AvisoLead, cliente: { nome: string | null; telefone: string | null }, crm: string | null,
  template: string | null, idioma = "pt_BR"): Record<string, unknown> {
  if (template && /^[a-z0-9_]{1,512}$/.test(template)) {
    return {
      messaging_product: "whatsapp", to: a.whatsapp, type: "template",
      template: { name: template, language: { code: /^[a-z]{2}(_[A-Z]{2})?$/.test(idioma) ? idioma : "pt_BR" },
        components: [{ type: "body", parameters: variaveisAvisoLead(a, cliente, crm).map((text) => ({ type: "text", text })) }] },
    };
  }
  return { messaging_product: "whatsapp", to: a.whatsapp, type: "text", text: { preview_url: false, body: montarMensagemLead(a, cliente, crm) } };
}
