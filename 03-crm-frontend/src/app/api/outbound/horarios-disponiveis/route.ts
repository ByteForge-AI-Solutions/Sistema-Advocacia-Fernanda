import { repassarParaAgenda } from "@/lib/outbound-agenda-servidor";

/**
 * Próximos horários livres para a IA da prospecção (Motor Outbound, agente "Cláudia"). v24.
 *
 * GET ?area_caso=<tipo de caso ou área>&advogado_id=&telefone=&dias=5&duracao_minutos=&por_dia=4
 * Cabeçalho: x-outbound-webhook-token (o mesmo do webhook receber-lead-outbound).
 *
 * Mesma grade do atendimento receptivo (disponibilidade, almoço, ausências, feriados e agenda). Se o
 * telefone já tem ficha com responsável, os horários são os dele. Resposta no horário de Brasília
 * (America/Sao_Paulo, -03:00, exibicao com "(horário de Brasília)"):
 * { ok, fuso, advogado_id, advogado_nome, area, tipo_caso, total, horarios: [{ inicio, fim, data,
 *   dia_semana, hora, exibicao, ... }], dias: [{ data, dia_semana, horarios }] }.
 */
export async function GET(req: Request) {
  return repassarParaAgenda(req, "GET");
}
