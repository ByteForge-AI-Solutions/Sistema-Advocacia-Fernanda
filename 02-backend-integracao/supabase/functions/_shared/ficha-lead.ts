/**
 * Lead novo do formulário (v18): regras puras da Edge submeter-formulario-campanha (sem rede).
 *
 * - CAMPOS_QUALIFICACAO / validarQualificacao: perfil e qualificação estruturada que a página
 *   pública pode mandar (parâmetros do link de campanha ou campos do formulário). Lista fechada;
 *   o banco normaliza de novo (crm_qualificacao_normalizar) e descarta o que não reconhecer.
 *
 * A ficha, a qualificação e a jornada ficam só no CRM: nada é enviado ao WhatsApp do advogado.
 */

export const CAMPOS_PERFIL = ["idade", "razao_social", "cidade"] as const;
export const CAMPOS_QUALIFICACAO = [
  ...CAMPOS_PERFIL,
  "eh_responsavel", "nome_responsavel_terceiro", "telefone_responsavel_terceiro", "numero_processo", "tribunal",
  "exequente", "data_distribuicao", "valor_causa", "situacao_citacao", "conhecimento_previo", "interesse_analise",
  "melhor_horario",
] as const;
export type CampoQualificacao = (typeof CAMPOS_QUALIFICACAO)[number];

/**
 * v19: respostas do "Diagnóstico de Dívidas Tributárias". Chegam só como resposta de pergunta
 * ("Salvar como"), dentro de `respostas`; o banco converte em códigos e calcula status, prioridade
 * e classificação (crm_diagnostico_classificar). Por isso NÃO são aceitas em `qualificacao` nem
 * soltas no corpo: um link ou pedido forjado não escolhe a prioridade do lead.
 */
export const CAMPOS_DIAGNOSTICO = [
  "tipo_divida", "valor_divida", "regime_tributario", "situacao_divida", "maior_problema",
  "resultado_buscado", "decisor_financeiro", "prazo_resolucao",
] as const;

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
