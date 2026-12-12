import { repassarParaAgenda } from "@/lib/outbound-agenda-servidor";

/**
 * Marca a reunião combinada pela IA da prospecção (Motor Outbound, agente "Cláudia"). v24.
 *
 * POST { lead_id, telefone, nome, empresa, area_caso, advogado_id, data_hora_inicio, duracao_minutos,
 *        resumo_conversa, dados_extras }
 * Cabeçalho: x-outbound-webhook-token (o mesmo do webhook receber-lead-outbound).
 *
 * data_hora_inicio: ISO 8601; sem fuso, é horário de Brasília (com fuso, vale o instante, sem nova
 * conversão). De dados_extras só são lidos link_reuniao,
 * campanha_nome e o tipo de caso. Cria ou atualiza a ficha ("agendado"), grava a reunião na agenda do
 * advogado e dispara, pelos mesmos gatilhos do atendimento receptivo, o Google Calendar e o aviso no
 * WhatsApp do advogado. 201 = marcada; 200 = já estava marcada (reenvio); 409 = horário ocupado ou
 * indisponível (consulte os horários de novo); 422 = dado inválido; 429 = limite por hora.
 */
export async function POST(req: Request) {
  return repassarParaAgenda(req, "POST");
}
