-- =====================================================================
-- DIAS & FERNANDES | v25 | Aviso ao advogado das reuniões marcadas pela IA (Cláudia)
-- =====================================================================
-- PRÉ-REQUISITO: v24. Incremental e REAPLICÁVEL (DROP FUNCTION IF EXISTS + CREATE).
--
-- A Cláudia (Motor Outbound) combina com o cliente que o próprio advogado vai chamá-lo pelo WhatsApp
-- no horário agendado, sem link. O aviso ao advogado (crm_notificacoes_retirar → Edge
-- notificar-reuniao-advogado) passa a dizer o mesmo para ESSAS reuniões:
--   * nova coluna agendado_pela_ia (a reunião tem linha em crm_outbound_agendamentos), que a Edge usa
--     para mostrar o horário de Cuiabá com o de Brasília entre parênteses e a instrução de contato;
--   * canal = 'whatsapp' e local_ou_link = NULL, qualquer que seja a preferência do advogado
--     (advogado_preferencias.canal_reuniao_padrao / local_ou_link_padrao) ou o link da agenda.
--
-- Só muda o que o worker lê. Nada é gravado: agenda_advogados (instante da reunião, link), a fila do
-- Google Calendar e os avisos já enfileirados ficam como estão. As demais reuniões (bot, CRM,
-- formulários) continuam com o canal e o link de sempre.
-- =====================================================================
BEGIN;

DROP FUNCTION IF EXISTS public.crm_notificacoes_retirar(integer);
CREATE FUNCTION public.crm_notificacoes_retirar(p_limite integer)
RETURNS TABLE (id uuid, whatsapp text, advogado_nome text, inicio timestamptz, fim timestamptz, cliente_nome text,
               cliente_telefone text, area text, canal text, local_ou_link text, agenda_ativa boolean,
               empresa text, tipo_caso text, agendado_pela_ia boolean)
LANGUAGE sql SET search_path = '' AS $$
  WITH alvo AS (
    SELECT n.id FROM public.crm_notificacoes_reuniao n
     WHERE n.status_envio = 'pendente' AND n.proxima_tentativa_em <= now()
     ORDER BY n.proxima_tentativa_em
     LIMIT least(greatest(coalesce(p_limite, 20), 1), 100)
     FOR UPDATE SKIP LOCKED
  ), reservados AS (
    UPDATE public.crm_notificacoes_reuniao n SET proxima_tentativa_em = now() + interval '5 minutes'
      FROM alvo WHERE n.id = alvo.id
    RETURNING n.id, n.agenda_id, n.advogado_id, n.inicio
  )
  SELECT r.id, p.whatsapp_notificacao, a.nome, g.data_hora_inicio,
         coalesce(g.data_hora_fim, g.data_hora_inicio + interval '60 minutes'),
         coalesce(nullif(btrim(f.nome_cliente), ''), g.titulo_evento), nullif(f.telefone, ''),
         g.area_juridica,
         CASE WHEN oa.agenda_id IS NOT NULL THEN 'whatsapp' ELSE coalesce(p.canal_reuniao_padrao, 'whatsapp') END,
         CASE WHEN oa.agenda_id IS NOT NULL THEN NULL ELSE coalesce(g.link_reuniao, p.local_ou_link_padrao) END,
         (g.status IN ('agendado', 'confirmado') AND g.data_hora_inicio = r.inicio AND g.advogado_id = r.advogado_id),
         oa.empresa, coalesce(oa.tipo_caso, f.tipo_caso),
         (oa.agenda_id IS NOT NULL)
    FROM reservados r
    JOIN public.agenda_advogados g ON g.id = r.agenda_id
    JOIN public.advogados a ON a.id = r.advogado_id
    LEFT JOIN public.advogado_preferencias p ON p.advogado_id = r.advogado_id
    LEFT JOIN public.fichas_clientes f ON f.id = g.ficha_id
    LEFT JOIN public.crm_outbound_agendamentos oa ON oa.agenda_id = g.id;
$$;
REVOKE ALL ON FUNCTION public.crm_notificacoes_retirar(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_notificacoes_retirar(integer) TO service_role;
COMMENT ON FUNCTION public.crm_notificacoes_retirar(integer) IS
  'v25: avisos pendentes para o worker. Reunião marcada pela IA (crm_outbound_agendamentos): agendado_pela_ia, canal whatsapp e sem link. Só service_role.';

NOTIFY pgrst, 'reload schema';
COMMIT;
