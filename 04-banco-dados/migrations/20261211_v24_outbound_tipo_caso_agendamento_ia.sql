-- Dias & Fernandes | CRM v24 — Prospecção Outbound: área / tipo de caso da campanha e agendamento de
-- reunião pela IA do Motor ("Cláudia") | 2026-12-11
--
-- PRÉ-REQUISITO: v23 (e, por ela, v15 e v22). Incremental e REAPLICÁVEL (ADD COLUMN/CREATE ... IF NOT
-- EXISTS, DROP/ADD de CHECK, CREATE OR REPLACE). Nenhuma função SECURITY DEFINER nova.
-- SE v15, v22 OU v23 FOREM REAPLICADAS, REAPLIQUE v24 DEPOIS (a v15 volta o crm_notificacoes_retirar
-- sem empresa e tipo de caso).
--
-- O QUE FAZ
-- 1. Tipo de caso: "Tributário / Execução Fiscal", "Trabalhista", "Cível", "Previdenciário", "Empresarial",
--    "Cartorário / REURB" ou "Outro" (códigos em crm_outbound_tipo_caso; os mesmos de TIPOS_CASO no CRM e
--    em receber-lead-outbound/payload.ts). Cada tipo aponta para uma das 6 áreas ("Outro" = área padrão).
--    * crm_outbound_campanhas: campanha do Motor → tipo de caso. O Motor não guarda campos novos na
--      campanha (novaCampanhaSchema é .strict()); o CRM guarda aqui e põe o tipo em dados_extras de cada
--      lead na importação (area_juridica + tipo_caso).
--    * fichas_clientes.tipo_caso: gravado só pelo servidor (fora do GRANT de UPDATE da v9). Selo na fila.
-- 2. Agendamento pela IA do Motor (Edge outbound-agenda, token OUTBOUND_WEBHOOK_TOKEN):
--    * crm_outbound_horarios: próximos horários livres na grade dos advogados (crm_slot_motivo da v15:
--      dia, expediente, almoço, ausência, feriado e agenda; limite diário; 2 h de antecedência), com o
--      mesmo critério de escolha do advogado do bot (dfu_ofertar: mais horários livres, depois o rodízio).
--      Se o telefone já tem ficha ativa com responsável, só a agenda desse responsável (do supervisor,
--      se for estagiário).
--    * crm_outbound_agendar_reuniao: cria/atualiza a ficha pela RPC do webhook (crm_outbound_receber_lead)
--      e grava a reunião em agenda_advogados como o dfu_confirmar do bot. Os gatilhos de sempre fazem o
--      resto: bloqueio estrito na grade (v15), sobreposição (bot), fila do Google Calendar (v3) e aviso
--      no WhatsApp do advogado (v15). Ficha → status 'agendado' (o gatilho do funil leva a etapa para
--      horario_confirmado).
--    * crm_outbound_agendamentos: reunião marcada pela IA (empresa e tipo de caso para o aviso).
-- 3. crm_notificacoes_retirar devolve também empresa e tipo_caso (o aviso ao advogado mostra os dois;
--    o template aprovado continua com 5 variáveis).
--
-- ACESSO
-- * crm_outbound_campanhas: leitura e cadastro só para sócio e advogado titular (os que usam a tela),
--   autoria pelo JWT (criado_por = advogado_atual_id(), coluna fora do GRANT). Sem UPDATE/DELETE.
-- * crm_outbound_agendamentos: só SELECT, pela visibilidade da ficha (crm_pode_acessar_ficha_id).
-- * RPCs novas: só service_role (Edge). Marketing, desenvolvedor e anon não leem nada novo.
--
-- LGPD: nome e empresa passam por crm_remover_documento; dados_extras do Motor não é gravado (só o
-- tipo de caso, lido pela Edge). O resumo da conversa vai para crm_outbound_leads pela RPC da v23.
--
-- NÃO MUDA: pode_acessar_ficha, políticas e GRANTs de fichas_clientes, dfu_*, crm_outbound_receber_lead,
-- gatilhos da agenda, crm_slot_motivo.
BEGIN;

DO $crm24_preflight$
BEGIN
  IF to_regclass('public.crm_outbound_leads') IS NULL
     OR to_regprocedure('public.crm_outbound_receber_lead(jsonb, text)') IS NULL
     OR to_regprocedure('public.crm_slot_motivo(uuid, timestamptz, timestamptz, boolean)') IS NULL
     OR to_regclass('public.crm_notificacoes_reuniao') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito: aplique até 20261210_v23_outbound_historico_ia.sql antes.';
  END IF;
END $crm24_preflight$;


-- =====================================================================
-- 1. TIPO DE CASO (funções puras)
-- =====================================================================
-- Texto livre (código, área canônica ou variação) → código do tipo de caso, ou NULL.
CREATE OR REPLACE FUNCTION public.crm_outbound_tipo_caso(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE s.x
           WHEN 'tributario_execucao_fiscal' THEN s.x
           WHEN 'tributario' THEN 'tributario_execucao_fiscal'
           WHEN 'execucao_fiscal' THEN 'tributario_execucao_fiscal'
           WHEN 'trabalhista' THEN s.x
           WHEN 'civel' THEN s.x
           WHEN 'civil' THEN 'civel'
           WHEN 'previdenciario' THEN s.x
           WHEN 'empresarial' THEN s.x
           WHEN 'cartorario_reurb' THEN s.x
           WHEN 'outro' THEN s.x
         END
    FROM (SELECT lower(btrim(coalesce(p, ''))) AS x) s;
$$;

-- Tipo de caso → uma das 6 áreas canônicas ("outro" = NULL: quem chama usa a área padrão).
CREATE OR REPLACE FUNCTION public.crm_outbound_tipo_caso_area(p_tipo text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_tipo
           WHEN 'tributario_execucao_fiscal' THEN 'tributario'
           WHEN 'trabalhista' THEN 'trabalhista'
           WHEN 'civel' THEN 'civil'
           WHEN 'previdenciario' THEN 'previdenciario'
           WHEN 'empresarial' THEN 'empresarial'
           WHEN 'cartorario_reurb' THEN 'cartorario_reurb'
         END;
$$;
REVOKE ALL ON FUNCTION public.crm_outbound_tipo_caso(text), public.crm_outbound_tipo_caso_area(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_outbound_tipo_caso(text), public.crm_outbound_tipo_caso_area(text) TO service_role;


-- =====================================================================
-- 2. TIPO DE CASO NA FICHA (só o servidor grava) E NA CAMPANHA
-- =====================================================================
ALTER TABLE public.fichas_clientes ADD COLUMN IF NOT EXISTS tipo_caso text;
ALTER TABLE public.fichas_clientes DROP CONSTRAINT IF EXISTS fichas_tipo_caso_valido;
ALTER TABLE public.fichas_clientes ADD CONSTRAINT fichas_tipo_caso_valido
  CHECK (tipo_caso IS NULL OR tipo_caso IN ('tributario_execucao_fiscal', 'trabalhista', 'civel', 'previdenciario',
                                            'empresarial', 'cartorario_reurb', 'outro'));
COMMENT ON COLUMN public.fichas_clientes.tipo_caso IS
  'v24: tipo de caso da campanha outbound (ou do agendamento pela IA). Só o servidor grava (fora do GRANT de UPDATE).';

CREATE TABLE IF NOT EXISTS public.crm_outbound_campanhas (
  motor_campanha_id uuid PRIMARY KEY,
  tipo_caso         text NOT NULL,
  criado_por        uuid REFERENCES public.advogados (id) ON DELETE SET NULL DEFAULT public.advogado_atual_id(),
  criado_em         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.crm_outbound_campanhas DROP CONSTRAINT IF EXISTS crm_outbound_campanhas_tipo_valido;
ALTER TABLE public.crm_outbound_campanhas ADD CONSTRAINT crm_outbound_campanhas_tipo_valido
  CHECK (tipo_caso IN ('tributario_execucao_fiscal', 'trabalhista', 'civel', 'previdenciario', 'empresarial',
                       'cartorario_reurb', 'outro'));

ALTER TABLE public.crm_outbound_campanhas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_outbound_campanhas FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_outbound_campanhas TO service_role;
GRANT SELECT ON public.crm_outbound_campanhas TO authenticated;
-- criado_por fica fora do GRANT: vem do DEFAULT (e-mail do JWT), nunca do corpo.
GRANT INSERT (motor_campanha_id, tipo_caso) ON public.crm_outbound_campanhas TO authenticated;
DROP POLICY IF EXISTS "campanhas outbound: leitura" ON public.crm_outbound_campanhas;
CREATE POLICY "campanhas outbound: leitura" ON public.crm_outbound_campanhas
  FOR SELECT TO authenticated USING (public.crm_cargo_atual() IN ('socio', 'advogado'));
DROP POLICY IF EXISTS "campanhas outbound: cadastro" ON public.crm_outbound_campanhas;
CREATE POLICY "campanhas outbound: cadastro" ON public.crm_outbound_campanhas
  FOR INSERT TO authenticated
  WITH CHECK (public.crm_cargo_atual() IN ('socio', 'advogado') AND criado_por = public.advogado_atual_id());


-- =====================================================================
-- 3. REUNIÃO MARCADA PELA IA (só leitura pela API)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_outbound_agendamentos (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agenda_id     uuid NOT NULL UNIQUE REFERENCES public.agenda_advogados (id) ON DELETE CASCADE,
  ficha_id      uuid NOT NULL REFERENCES public.fichas_clientes (id) ON DELETE CASCADE,
  motor_lead_id uuid,
  empresa       text CHECK (empresa IS NULL OR char_length(empresa) BETWEEN 1 AND 200),
  tipo_caso     text,
  criado_em     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.crm_outbound_agendamentos DROP CONSTRAINT IF EXISTS crm_outbound_agendamentos_tipo_valido;
ALTER TABLE public.crm_outbound_agendamentos ADD CONSTRAINT crm_outbound_agendamentos_tipo_valido
  CHECK (tipo_caso IS NULL OR tipo_caso IN ('tributario_execucao_fiscal', 'trabalhista', 'civel', 'previdenciario',
                                            'empresarial', 'cartorario_reurb', 'outro'));
CREATE INDEX IF NOT EXISTS crm_outbound_agendamentos_criado_idx ON public.crm_outbound_agendamentos (criado_em DESC);
CREATE INDEX IF NOT EXISTS crm_outbound_agendamentos_ficha_idx ON public.crm_outbound_agendamentos (ficha_id);

ALTER TABLE public.crm_outbound_agendamentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_outbound_agendamentos FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_outbound_agendamentos TO service_role;
GRANT SELECT ON public.crm_outbound_agendamentos TO authenticated;
DROP POLICY IF EXISTS "agendamentos outbound: leitura pela ficha" ON public.crm_outbound_agendamentos;
CREATE POLICY "agendamentos outbound: leitura pela ficha" ON public.crm_outbound_agendamentos
  FOR SELECT TO authenticated USING (public.crm_pode_acessar_ficha_id(ficha_id));


-- =====================================================================
-- 4. AUXILIARES (SECURITY INVOKER, só service_role)
-- =====================================================================
-- Ficha ativa do telefone: a MESMA busca do crm_outbound_receber_lead (v23), também pelo wa_id antigo.
CREATE OR REPLACE FUNCTION public.crm_outbound_ficha_ativa(p_tel text)
RETURNS uuid LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT f.id
    FROM public.fichas_clientes f
   WHERE p_tel ~ '^55[1-9][0-9]9[0-9]{8}$'
     AND f.telefone IN (p_tel, substr(p_tel, 1, 4) || substr(p_tel, 6))
     AND coalesce(f.etapa_funil, 'novo_lead') NOT IN ('encerrado', 'perdido')
     AND NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = f.advogado_id AND a.cargo = 'desenvolvedor')
   ORDER BY f.created_at DESC
   LIMIT 1;
$$;

-- Advogado que atende a ficha: o responsável (advogado ou sócio) ou, se for estagiário, o supervisor.
-- NULL = ficha sem responsável (vale o rodízio da área).
CREATE OR REPLACE FUNCTION public.crm_outbound_advogado_da_ficha(p_ficha uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN r.cargo IN ('advogado', 'socio') THEN r.id
              WHEN r.cargo = 'estagiario' THEN (SELECT s.id FROM public.advogados s
                                                  WHERE s.id = r.supervisor_id AND s.ativo IS TRUE
                                                    AND s.cargo IN ('advogado', 'socio'))
         END
    FROM public.fichas_clientes f
    JOIN public.advogados r ON r.id = f.advogado_id AND r.ativo IS TRUE
   WHERE f.id = p_ficha;
$$;

-- Webhook receber-lead-outbound: tipo de caso da campanha (dados_extras.tipo_caso) na ficha.
-- Só preenche (nunca troca o que já está gravado); ficha de teste fica de fora.
CREATE OR REPLACE FUNCTION public.crm_outbound_tipo_caso_definir(p_ficha uuid, p_tipo text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_tipo text := public.crm_outbound_tipo_caso(p_tipo);
BEGIN
  IF v_tipo IS NULL OR p_ficha IS NULL THEN RETURN false; END IF;
  UPDATE public.fichas_clientes f SET tipo_caso = v_tipo
   WHERE f.id = p_ficha AND f.tipo_caso IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = f.advogado_id AND a.cargo = 'desenvolvedor');
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_outbound_ficha_ativa(text), public.crm_outbound_advogado_da_ficha(uuid),
  public.crm_outbound_tipo_caso_definir(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_outbound_ficha_ativa(text), public.crm_outbound_advogado_da_ficha(uuid),
  public.crm_outbound_tipo_caso_definir(uuid, text) TO service_role;


-- =====================================================================
-- 5. HORÁRIOS LIVRES PARA A IA (Edge outbound-agenda, GET)
-- =====================================================================
-- Devolve { ok, advogado_id, advogado_nome, area, tipo_caso, slots: [{ inicio, fim }] } com até
-- p_por_dia horários por dia (espalhados pelo expediente) nos p_dias primeiros dias com vaga, nas
-- próximas 3 semanas. Passo = duração (a da grade do advogado, ou p_duracao), a partir da entrada,
-- como o dfu_ofertar e o crm_sugerir_horarios_alternativos. A Edge formata no horário de Brasília.
CREATE OR REPLACE FUNCTION public.crm_outbound_horarios(p_area text, p_advogado uuid DEFAULT NULL, p_telefone text DEFAULT NULL,
  p_dias integer DEFAULT 5, p_duracao integer DEFAULT NULL, p_por_dia integer DEFAULT 4)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_tipo text := public.crm_outbound_tipo_caso(p_area);
  v_area text := public.crm_outbound_tipo_caso_area(public.crm_outbound_tipo_caso(p_area));
  v_dias int := least(greatest(coalesce(p_dias, 5), 1), 10);
  v_por_dia int := least(greatest(coalesce(p_por_dia, 4), 1), 12);
  v_tel text := regexp_replace(coalesce(p_telefone, ''), '[^0-9]', '', 'g');
  v_min timestamptz := now() + interval '2 hours';
  v_dono uuid;
  v_fixo uuid;
  v_venc uuid;
  v_slots jsonb;
BEGIN
  IF p_duracao IS NOT NULL AND p_duracao NOT BETWEEN 15 AND 240 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'duracao_invalida');
  END IF;
  IF v_tel <> '' THEN
    IF v_tel !~ '^55[1-9][0-9]9[0-9]{8}$' THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'telefone_invalido');
    END IF;
    v_dono := public.crm_outbound_advogado_da_ficha(public.crm_outbound_ficha_ativa(v_tel));
  END IF;
  IF p_advogado IS NOT NULL AND v_dono IS NOT NULL AND p_advogado <> v_dono THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'advogado_diferente_do_responsavel', 'advogado_id', v_dono);
  END IF;
  v_fixo := coalesce(v_dono, p_advogado);
  IF v_fixo IS NULL AND v_area IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'area_invalida');
  END IF;
  IF v_fixo IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.advogados a
       WHERE a.id = v_fixo AND a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio')
         AND (v_dono IS NOT NULL OR v_area IS NULL OR v_area = ANY (a.areas_atuacao))) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'advogado_invalido');
  END IF;

  WITH cand AS (
    SELECT a.id, a.ultima_atribuicao
      FROM public.advogados a
     WHERE a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio')
       AND CASE WHEN v_fixo IS NOT NULL THEN a.id = v_fixo ELSE v_area = ANY (a.areas_atuacao) END
  ), grade AS (
    SELECT DISTINCT ON (d.advogado_id, d.dia_semana) d.advogado_id, d.dia_semana, d.hora_inicio, d.hora_fim,
           coalesce(d.max_reunioes_dia, 99) AS max_dia, coalesce(p_duracao, d.duracao_reuniao_min, 30) AS dur
      FROM public.disponibilidade_advogados d JOIN cand c ON c.id = d.advogado_id
     WHERE d.ativo IS TRUE
     ORDER BY d.advogado_id, d.dia_semana, d.id
  ), dias AS (
    SELECT (v_min AT TIME ZONE 'America/Sao_Paulo')::date + k AS dia FROM generate_series(0, 21) k
  ), candidatos AS (
    SELECT g.advogado_id, dd.dia, g.max_dia,
           (dd.dia + g.hora_inicio + make_interval(mins => st.m)) AT TIME ZONE 'America/Sao_Paulo' AS ini,
           (dd.dia + g.hora_inicio + make_interval(mins => st.m + g.dur)) AT TIME ZONE 'America/Sao_Paulo' AS fim
      FROM dias dd JOIN grade g ON g.dia_semana = extract(dow FROM dd.dia)::int
     CROSS JOIN LATERAL generate_series(0, floor(extract(epoch FROM (g.hora_fim - g.hora_inicio)) / 60)::int - g.dur, g.dur) st(m)
     WHERE g.dur BETWEEN 10 AND 480
  ), livres AS (
    SELECT c.* FROM candidatos c
     WHERE c.ini >= v_min
       AND public.crm_slot_motivo(c.advogado_id, c.ini, c.fim, true) IS NULL
       AND (SELECT count(*) FROM public.agenda_advogados ag
             WHERE ag.advogado_id = c.advogado_id AND ag.status IN ('agendado', 'confirmado')
               AND (ag.data_hora_inicio AT TIME ZONE 'America/Sao_Paulo')::date = c.dia) < c.max_dia
  ), vencedor AS (
    -- Mesmo critério do dfu_ofertar: mais horários livres; empate = quem recebeu caso há mais tempo.
    SELECT l.advogado_id FROM livres l JOIN cand c ON c.id = l.advogado_id
     GROUP BY l.advogado_id, c.ultima_atribuicao
     ORDER BY count(*) DESC, c.ultima_atribuicao NULLS FIRST, l.advogado_id
     LIMIT 1
  ), do_vencedor AS (
    SELECT l.dia, l.ini, l.fim,
           dense_rank() OVER (ORDER BY l.dia) AS ordem_dia,
           ntile(v_por_dia) OVER (PARTITION BY l.dia ORDER BY l.ini) AS faixa
      FROM livres l JOIN vencedor v ON v.advogado_id = l.advogado_id
  ), escolhidos AS (
    SELECT DISTINCT ON (x.dia, x.faixa) x.ini, x.fim
      FROM do_vencedor x WHERE x.ordem_dia <= v_dias
     ORDER BY x.dia, x.faixa, x.ini
  )
  SELECT (SELECT v.advogado_id FROM vencedor v),
         coalesce(jsonb_agg(jsonb_build_object('inicio', e.ini, 'fim', e.fim) ORDER BY e.ini), '[]'::jsonb)
    INTO v_venc, v_slots
    FROM escolhidos e;

  RETURN jsonb_build_object('ok', true, 'advogado_id', v_venc,
    'advogado_nome', (SELECT a.nome FROM public.advogados a WHERE a.id = v_venc),
    'area', coalesce(v_area, (SELECT a.areas_atuacao[1] FROM public.advogados a WHERE a.id = v_venc)),
    'tipo_caso', v_tipo, 'slots', v_slots);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_outbound_horarios(text, uuid, text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_outbound_horarios(text, uuid, text, integer, integer, integer) TO service_role;


-- =====================================================================
-- 6. AGENDAR REUNIÃO PELA IA (Edge outbound-agenda, POST)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_outbound_resultado_agendamento(p_agenda uuid, p_nova boolean, p_duplicado boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('ok', true, 'duplicado', p_duplicado, 'nova_ficha', coalesce(p_nova, false),
           'ficha_id', g.ficha_id, 'agenda_id', g.id, 'advogado_id', g.advogado_id, 'advogado_nome', a.nome,
           'inicio', g.data_hora_inicio, 'fim', g.data_hora_fim, 'area', g.area_juridica,
           'tipo_caso', coalesce(oa.tipo_caso, f.tipo_caso), 'link_reuniao', g.link_reuniao,
           'aviso_whatsapp', coalesce((SELECT n.status_envio FROM public.crm_notificacoes_reuniao n
                                        WHERE n.agenda_id = g.id ORDER BY n.criado_em DESC LIMIT 1), 'nao_gerado'),
           'google_calendar', CASE WHEN g.google_event_id IS NOT NULL THEN 'sincronizado'
                                   WHEN EXISTS (SELECT 1 FROM public.agenda_google_fila q WHERE q.agenda_id = g.id) THEN 'na_fila'
                                   ELSE 'desativado' END)
    FROM public.agenda_advogados g
    JOIN public.advogados a ON a.id = g.advogado_id
    LEFT JOIN public.fichas_clientes f ON f.id = g.ficha_id
    LEFT JOIN public.crm_outbound_agendamentos oa ON oa.agenda_id = g.id
   WHERE g.id = p_agenda;
$$;

-- p: { lead_id, telefone, nome, empresa, area_caso, advogado_id, data_hora_inicio (ISO com fuso),
--      duracao_minutos, resumo_conversa, link_reuniao, campanha_nome } (a Edge valida os tipos antes).
-- p_area_padrao: OUTBOUND_AREA_PADRAO (tipo "outro" ou sem área).
CREATE OR REPLACE FUNCTION public.crm_outbound_agendar_reuniao(p jsonb, p_area_padrao text DEFAULT 'tributario')
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  d jsonb := CASE WHEN jsonb_typeof(p) = 'object' THEN p ELSE '{}'::jsonb END;
  v_tel text := regexp_replace(coalesce(d->>'telefone', ''), '[^0-9]', '', 'g');
  v_tipo text := public.crm_outbound_tipo_caso(d->>'area_caso');
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_link text := nullif(btrim(coalesce(d->>'link_reuniao', '')), '');
  v_empresa text;
  v_area text;
  v_adv uuid;
  v_dono uuid;
  v_ficha_antes uuid;
  v_motor_lead uuid;
  v_ini timestamptz;
  v_fim timestamptz;
  v_dur int;
  v_motivo text;
  v_max int;
  r jsonb;
  v_ficha uuid;
  v_nova boolean := false;
  v_agenda uuid;
BEGIN
  IF v_tel !~ '^55[1-9][0-9]9[0-9]{8}$' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'telefone_invalido');
  END IF;
  IF coalesce(d->>'advogado_id', '') <> '' THEN
    IF d->>'advogado_id' !~* v_uuid THEN RETURN jsonb_build_object('ok', false, 'motivo', 'advogado_invalido'); END IF;
    v_adv := (d->>'advogado_id')::uuid;
  END IF;
  IF coalesce(d->>'lead_id', '') ~* v_uuid THEN v_motor_lead := (d->>'lead_id')::uuid; END IF;
  -- Horário sempre com fuso explícito (a Edge converte o horário de Brasília sem fuso).
  IF coalesce(d->>'data_hora_inicio', '') ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$' THEN
    BEGIN
      v_ini := (d->>'data_hora_inicio')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_ini := NULL;
    END;
  END IF;
  IF v_ini IS NULL OR v_ini < now() + interval '30 minutes' OR v_ini > now() + interval '90 days' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'horario_invalido');
  END IF;
  IF d ? 'duracao_minutos' AND jsonb_typeof(d->'duracao_minutos') <> 'null' THEN
    IF jsonb_typeof(d->'duracao_minutos') <> 'number' OR (d->>'duracao_minutos') !~ '^\d{1,3}$'
       OR (d->>'duracao_minutos')::int NOT BETWEEN 15 AND 240 THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'duracao_invalida');
    END IF;
    v_dur := (d->>'duracao_minutos')::int;
  END IF;
  IF v_link IS NOT NULL AND (v_link !~ '^https://[^[:space:]<>"]+$' OR char_length(v_link) > 500) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'link_invalido');
  END IF;
  v_empresa := nullif(left(btrim(regexp_replace(public.crm_remover_documento(
                 regexp_replace(coalesce(d->>'empresa', ''), '[[:cntrl:]]', ' ', 'g')), '\s+', ' ', 'g')), 200), '');

  -- Ficha ativa com responsável: a reunião é com ele (ou com o supervisor do estagiário).
  v_ficha_antes := public.crm_outbound_ficha_ativa(v_tel);
  v_dono := public.crm_outbound_advogado_da_ficha(v_ficha_antes);
  IF v_dono IS NOT NULL THEN
    IF v_adv IS NOT NULL AND v_adv <> v_dono THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'advogado_diferente_do_responsavel', 'advogado_id', v_dono);
    END IF;
    v_adv := v_dono;
  END IF;

  -- Área: a do tipo de caso; sem ela, a da ficha ativa, a 1ª do advogado pedido ou a padrão.
  v_area := public.crm_outbound_tipo_caso_area(v_tipo);
  IF v_area IS NULL AND v_ficha_antes IS NOT NULL THEN
    SELECT f.area_identificada INTO v_area FROM public.fichas_clientes f WHERE f.id = v_ficha_antes;
  END IF;
  IF v_area IS NULL AND v_adv IS NOT NULL THEN
    SELECT a.areas_atuacao[1] INTO v_area FROM public.advogados a WHERE a.id = v_adv;
  END IF;
  v_area := coalesce(v_area, lower(btrim(coalesce(p_area_padrao, ''))));
  IF v_area NOT IN ('trabalhista', 'empresarial', 'civil', 'cartorario_reurb', 'previdenciario', 'tributario') THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'area_invalida');
  END IF;
  v_tipo := coalesce(v_tipo, public.crm_outbound_tipo_caso(v_area));

  -- Sem advogado pedido nem responsável: o titular da área livre no horário (rodízio por ultima_atribuicao).
  IF v_adv IS NULL THEN
    SELECT a.id INTO v_adv
      FROM public.advogados a
     WHERE a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio') AND v_area = ANY (a.areas_atuacao)
       AND public.crm_slot_motivo(a.id, v_ini, v_ini + make_interval(mins => coalesce(v_dur,
             (SELECT g.duracao_reuniao_min FROM public.disponibilidade_advogados g
               WHERE g.advogado_id = a.id AND g.ativo IS TRUE ORDER BY g.id LIMIT 1), 30)), true) IS NULL
     ORDER BY a.ultima_atribuicao NULLS FIRST, a.id
     LIMIT 1;
    IF v_adv IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'indisponivel', 'detalhe', 'sem_advogado_livre');
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = v_adv AND a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio')) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'advogado_invalido');
  END IF;
  -- Como o dfu_confirmar: o advogado precisa atender a área (o responsável da ficha já é dela).
  IF v_dono IS NULL AND NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = v_adv AND v_area = ANY (a.areas_atuacao)) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'advogado_fora_da_area');
  END IF;

  v_dur := coalesce(v_dur, (SELECT g.duracao_reuniao_min FROM public.disponibilidade_advogados g
                             WHERE g.advogado_id = v_adv AND g.ativo IS TRUE ORDER BY g.id LIMIT 1), 30);
  v_fim := v_ini + make_interval(mins => v_dur);

  -- Mesma trava do dfu_confirmar e do gatilho de sobreposição (mesma transação).
  PERFORM pg_advisory_xact_lock(hashtext(v_adv::text));

  -- O Motor repetiu o pedido (rede, timeout): devolve a reunião que já existe, sem duplicar.
  IF v_ficha_antes IS NOT NULL THEN
    SELECT g.id INTO v_agenda FROM public.agenda_advogados g
     WHERE g.ficha_id = v_ficha_antes AND g.advogado_id = v_adv AND g.data_hora_inicio = v_ini
       AND g.status IN ('agendado', 'confirmado')
     LIMIT 1;
    IF v_agenda IS NOT NULL THEN
      RETURN public.crm_outbound_resultado_agendamento(v_agenda, false, true);
    END IF;
  END IF;

  -- Grade, almoço, ausência, feriado e agenda (o mesmo motor da v15); depois o limite diário.
  v_motivo := public.crm_slot_motivo(v_adv, v_ini, v_fim, true);
  IF v_motivo IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'indisponivel', 'detalhe', v_motivo, 'advogado_id', v_adv);
  END IF;
  SELECT coalesce(g.max_reunioes_dia, 99) INTO v_max FROM public.disponibilidade_advogados g
   WHERE g.advogado_id = v_adv AND g.dia_semana = extract(dow FROM (v_ini AT TIME ZONE 'America/Sao_Paulo'))::int AND g.ativo IS TRUE
   ORDER BY g.id LIMIT 1;
  IF (SELECT count(*) FROM public.agenda_advogados g
       WHERE g.advogado_id = v_adv AND g.status IN ('agendado', 'confirmado')
         AND (g.data_hora_inicio AT TIME ZONE 'America/Sao_Paulo')::date = (v_ini AT TIME ZONE 'America/Sao_Paulo')::date) >= coalesce(v_max, 99) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'indisponivel', 'detalhe', 'limite_diario', 'advogado_id', v_adv);
  END IF;

  -- Anti-enxurrada (token vazado ou laço no Motor).
  IF (SELECT count(*) FROM public.crm_outbound_agendamentos x WHERE x.criado_em > now() - interval '1 hour') >= 120 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'limite');
  END IF;

  BEGIN
    -- Ficha pela RPC do webhook (v23): reaproveita a ficha ativa do telefone, limpa CPF/CNPJ e grava o
    -- resumo da conversa em crm_outbound_leads.
    r := public.crm_outbound_receber_lead(jsonb_build_object(
           'nome', d->>'nome', 'telefone', v_tel, 'empresa', d->>'empresa', 'campanha_nome', d->>'campanha_nome',
           'lead_id', v_motor_lead, 'origem', 'agente_ia', 'resumo_qualificacao', d->>'resumo_conversa'), v_area);
    IF NOT coalesce((r->>'ok')::boolean, false) THEN
      RETURN r;
    END IF;
    v_ficha := (r->>'ficha_id')::uuid;
    v_nova := coalesce((r->>'nova')::boolean, false);

    -- Ficha sem responsável passa a ser do advogado da reunião (como o rodízio do bot).
    UPDATE public.fichas_clientes SET advogado_id = v_adv WHERE id = v_ficha AND advogado_id IS NULL;
    IF FOUND THEN
      UPDATE public.advogados SET ultima_atribuicao = now() WHERE id = v_adv;
    END IF;

    -- Mesmo INSERT do dfu_confirmar: os gatilhos fazem o bloqueio estrito, a sobreposição, a fila do
    -- Google Calendar e o aviso no WhatsApp do advogado.
    INSERT INTO public.agenda_advogados (advogado_id, ficha_id, titulo_evento, area_juridica, prioridade,
                                         data_hora_inicio, data_hora_fim, status, link_reuniao)
    SELECT v_adv, f.id,
           left('Reunião (prospecção) — ' || coalesce(nullif(btrim(f.nome_cliente), ''), 'Lead outbound')
                || CASE WHEN v_empresa IS NOT NULL THEN ' · ' || v_empresa ELSE '' END, 200),
           v_area, CASE WHEN f.prioridade IN ('alta', 'baixa') THEN f.prioridade ELSE 'media' END,
           v_ini, v_fim, 'confirmado', v_link
      FROM public.fichas_clientes f WHERE f.id = v_ficha
    RETURNING id INTO v_agenda;

    UPDATE public.fichas_clientes
       SET status_atendimento = 'agendado',
           proxima_acao = 'Reunião com o cliente (marcada pela IA Cláudia na prospecção)',
           proxima_acao_em = v_ini,
           tipo_caso = coalesce(tipo_caso, v_tipo)
     WHERE id = v_ficha;

    INSERT INTO public.crm_outbound_agendamentos (agenda_id, ficha_id, motor_lead_id, empresa, tipo_caso)
    VALUES (v_agenda, v_ficha, v_motor_lead, v_empresa, v_tipo);
  EXCEPTION WHEN unique_violation THEN
    -- Sobreposição ou fora da grade (gatilhos, 23505): nada do bloco fica gravado.
    RETURN jsonb_build_object('ok', false, 'motivo', 'ocupado', 'advogado_id', v_adv);
  END;

  RETURN public.crm_outbound_resultado_agendamento(v_agenda, v_nova, false);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_outbound_resultado_agendamento(uuid, boolean, boolean),
  public.crm_outbound_agendar_reuniao(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_outbound_resultado_agendamento(uuid, boolean, boolean),
  public.crm_outbound_agendar_reuniao(jsonb, text) TO service_role;
COMMENT ON FUNCTION public.crm_outbound_agendar_reuniao(jsonb, text) IS
  'v24: reunião marcada pela IA do Motor Outbound. Ficha pela crm_outbound_receber_lead; agenda como o dfu_confirmar (gatilhos: grade, sobreposição, Google Calendar, aviso no WhatsApp). Só service_role.';


-- =====================================================================
-- 7. AVISO NO WHATSAPP: empresa e tipo de caso (v15 + 2 colunas no fim)
-- =====================================================================
DROP FUNCTION IF EXISTS public.crm_notificacoes_retirar(integer);
CREATE FUNCTION public.crm_notificacoes_retirar(p_limite integer)
RETURNS TABLE (id uuid, whatsapp text, advogado_nome text, inicio timestamptz, fim timestamptz, cliente_nome text,
               cliente_telefone text, area text, canal text, local_ou_link text, agenda_ativa boolean,
               empresa text, tipo_caso text)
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
         g.area_juridica, coalesce(p.canal_reuniao_padrao, 'whatsapp'),
         coalesce(g.link_reuniao, p.local_ou_link_padrao),
         (g.status IN ('agendado', 'confirmado') AND g.data_hora_inicio = r.inicio AND g.advogado_id = r.advogado_id),
         oa.empresa, coalesce(oa.tipo_caso, f.tipo_caso)
    FROM reservados r
    JOIN public.agenda_advogados g ON g.id = r.agenda_id
    JOIN public.advogados a ON a.id = r.advogado_id
    LEFT JOIN public.advogado_preferencias p ON p.advogado_id = r.advogado_id
    LEFT JOIN public.fichas_clientes f ON f.id = g.ficha_id
    LEFT JOIN public.crm_outbound_agendamentos oa ON oa.agenda_id = g.id;
$$;
REVOKE ALL ON FUNCTION public.crm_notificacoes_retirar(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_notificacoes_retirar(integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
