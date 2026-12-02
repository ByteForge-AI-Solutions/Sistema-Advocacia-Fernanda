-- Dias & Fernandes | CRM v15 — Disponibilidade individual, bloqueio estrito, 2 alternativas e aviso
-- de reunião no WhatsApp do advogado | 2026-12-02
--
-- PRÉ-REQUISITOS: 20261202_v14_formularios_campanhas.sql. Incremental e reaplicável.
-- ATENÇÃO: redefine dfu_ofertar (cópia LITERAL da v4 + uma condição). Se a migração do bot ou a
-- v4 forem reaplicadas, reaplique esta v15 depois.
--
-- MODELO (retrocompatível): a grade continua em disponibilidade_advogados, que o bot
-- (dfu_ofertar/dfu_confirmar) e o formulário de reunião já leem. Ganha a pausa de almoço por dia
-- (tem_pausa_almoco, almoco_inicio, almoco_fim) e atualizado_em. A view
-- advogado_disponibilidade_semanal expõe UMA linha por advogado/dia (a mesma que o bot usa: a
-- primeira ativa por id). Advogado sem grade nenhuma: o bot não oferece horário (como antes) e o
-- bloqueio estrito não se aplica a ele (não quebra quem ainda não configurou).
--
-- O QUE CRIA
--   * advogado_ausencias (audiências, férias, compromissos fora do escritório);
--   * advogado_preferencias (WhatsApp pessoal para avisos, canal e local/link padrão);
--   * crm_slot_motivo: verificação única (dia, expediente [entrada, saída), almoço, ausência,
--     feriado e agenda). Usada por tudo abaixo;
--   * verificar_advogado_disponivel, crm_status_disponibilidade e
--     crm_sugerir_horarios_alternativos (EXATAMENTE as 2 próximas opções livres, LIMIT 2);
--   * crm_ofertar_alternativas (n8n): grava as 2 opções em slots_oferecidos, no formato do
--     dfu_ofertar, para o dfu_confirmar(telefone, 1|2) atual fechar o horário;
--   * bloqueio estrito: gatilho em agenda_advogados recusa reunião com cliente fora da grade, no
--     almoço ou em ausência, com o MESMO código do gatilho de sobreposição do bot (23505): o
--     dfu_confirmar já responde {ok:false, motivo:'ocupado'} e o n8n segue como hoje;
--   * dfu_ofertar não oferece horário no almoço nem em ausência;
--   * fila crm_notificacoes_reuniao (idempotente) + Edge notificar-reuniao-advogado.
--
-- PERMISSÕES: a grade e as ausências são editadas pelo próprio titular/sócio/desenvolvedor e
-- pelo sócio para toda a equipe real. Estagiário e marketing digital não editam grade.
-- NÃO MUDA: pode_acessar_ficha, dfu_confirmar, dfu_criar_ficha, rodízio, políticas de fichas.
BEGIN;

DO $crm15_preflight$
BEGIN
  IF to_regclass('public.crm_formularios') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique 20261202_v14_formularios_campanhas.sql antes.';
  END IF;
  IF to_regprocedure('public.dfu_ofertar(text)') IS NULL OR to_regclass('public.dfu_feriados') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: migração do bot (20261118_bot_unificado.sql) e v4.';
  END IF;
END $crm15_preflight$;


-- =====================================================================
-- 1. GRADE SEMANAL: pausa de almoço livre por dia
-- =====================================================================
ALTER TABLE public.disponibilidade_advogados
  ADD COLUMN IF NOT EXISTS tem_pausa_almoco boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS almoco_inicio time,
  ADD COLUMN IF NOT EXISTS almoco_fim time,
  ADD COLUMN IF NOT EXISTS atualizado_em timestamptz NOT NULL DEFAULT now();
DO $crm15_almoco$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'disp_almoco_valido') THEN
    ALTER TABLE public.disponibilidade_advogados ADD CONSTRAINT disp_almoco_valido CHECK (
      NOT tem_pausa_almoco
      OR (almoco_inicio IS NOT NULL AND almoco_fim IS NOT NULL
          AND almoco_inicio >= hora_inicio AND almoco_fim > almoco_inicio AND almoco_fim <= hora_fim));
  END IF;
END $crm15_almoco$;

CREATE OR REPLACE FUNCTION public.crm_disponibilidade_carimbo()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.atualizado_em := now();
  IF NOT NEW.tem_pausa_almoco THEN
    NEW.almoco_inicio := NULL;
    NEW.almoco_fim := NULL;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_disponibilidade_carimbo ON public.disponibilidade_advogados;
CREATE TRIGGER crm_disponibilidade_carimbo BEFORE INSERT OR UPDATE ON public.disponibilidade_advogados
  FOR EACH ROW EXECUTE FUNCTION public.crm_disponibilidade_carimbo();

-- Uma linha por advogado/dia: a primeira ATIVA por id (mesma regra de dfu_ofertar/dfu_confirmar).
CREATE OR REPLACE VIEW public.advogado_disponibilidade_semanal WITH (security_invoker = true) AS
  SELECT DISTINCT ON (d.advogado_id, d.dia_semana)
         d.id, d.advogado_id, d.dia_semana, d.ativo, d.hora_inicio, d.hora_fim, d.tem_pausa_almoco,
         d.almoco_inicio, d.almoco_fim, d.duracao_reuniao_min, d.max_reunioes_dia, d.atualizado_em
    FROM public.disponibilidade_advogados d
   ORDER BY d.advogado_id, d.dia_semana, d.ativo DESC, d.id;
REVOKE ALL ON public.advogado_disponibilidade_semanal FROM PUBLIC, anon;
GRANT SELECT ON public.advogado_disponibilidade_semanal TO authenticated, service_role;

-- Escrita na grade: o próprio (titular, sócio, desenvolvedor) ou o sócio para a equipe real.
-- Estagiário e marketing digital não editam (pedido do escritório).
DROP POLICY IF EXISTS "disponibilidade: criação pelo próprio" ON public.disponibilidade_advogados;
DROP POLICY IF EXISTS "disponibilidade: atualização pelo próprio" ON public.disponibilidade_advogados;
DROP POLICY IF EXISTS "disponibilidade: exclusão pelo próprio" ON public.disponibilidade_advogados;
DROP POLICY IF EXISTS "disponibilidade: criação (própria ou sócio)" ON public.disponibilidade_advogados;
CREATE POLICY "disponibilidade: criação (própria ou sócio)" ON public.disponibilidade_advogados
  FOR INSERT TO authenticated
  WITH CHECK ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor'))
              OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)));
DROP POLICY IF EXISTS "disponibilidade: atualização (própria ou sócio)" ON public.disponibilidade_advogados;
CREATE POLICY "disponibilidade: atualização (própria ou sócio)" ON public.disponibilidade_advogados
  FOR UPDATE TO authenticated
  USING ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor'))
         OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)))
  WITH CHECK ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor'))
              OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)));
DROP POLICY IF EXISTS "disponibilidade: exclusão (própria ou sócio)" ON public.disponibilidade_advogados;
CREATE POLICY "disponibilidade: exclusão (própria ou sócio)" ON public.disponibilidade_advogados
  FOR DELETE TO authenticated
  USING ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor'))
         OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)));


-- =====================================================================
-- 2. AUSÊNCIAS E PREFERÊNCIAS
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.advogado_ausencias (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  advogado_id uuid NOT NULL REFERENCES public.advogados(id) ON DELETE CASCADE,
  titulo      text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 2 AND 120 AND titulo !~ '[[:cntrl:]<>]'
                                   AND titulo !~ '[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}'),
  data_inicio timestamptz NOT NULL,
  data_fim    timestamptz NOT NULL,
  dia_inteiro boolean NOT NULL DEFAULT false,
  criado_por  uuid REFERENCES public.advogados(id),
  criado_em   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ausencia_periodo_valido CHECK (data_fim > data_inicio AND data_fim - data_inicio <= interval '366 days')
);
CREATE INDEX IF NOT EXISTS advogado_ausencias_periodo_idx ON public.advogado_ausencias (advogado_id, data_inicio, data_fim);

CREATE TABLE IF NOT EXISTS public.advogado_preferencias (
  advogado_id           uuid PRIMARY KEY REFERENCES public.advogados(id) ON DELETE CASCADE,
  -- WhatsApp pessoal do advogado (55 + DDD + número), onde chegam os avisos de reunião.
  whatsapp_notificacao  text CHECK (whatsapp_notificacao IS NULL OR whatsapp_notificacao ~ '^55[1-9][0-9]9?[0-9]{8}$'),
  canal_reuniao_padrao  text NOT NULL DEFAULT 'whatsapp' CHECK (canal_reuniao_padrao IN ('whatsapp', 'google_meet', 'presencial', 'telefone')),
  -- Link fixo da sala (só https) ou endereço do escritório.
  local_ou_link_padrao  text CHECK (local_ou_link_padrao IS NULL OR (char_length(local_ou_link_padrao) <= 300
                                    AND local_ou_link_padrao !~ '[[:cntrl:]<>]'
                                    AND local_ou_link_padrao !~* '^\s*(javascript|data|vbscript|file|http):')),
  atualizado_em         timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.crm_ausencia_carimbo()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.criado_por := coalesce(public.advogado_atual_id(), NEW.criado_por);
  NEW.criado_em := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_ausencia_carimbo ON public.advogado_ausencias;
CREATE TRIGGER crm_ausencia_carimbo BEFORE INSERT ON public.advogado_ausencias
  FOR EACH ROW EXECUTE FUNCTION public.crm_ausencia_carimbo();

CREATE OR REPLACE FUNCTION public.crm_preferencias_carimbo()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.atualizado_em := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_preferencias_carimbo ON public.advogado_preferencias;
CREATE TRIGGER crm_preferencias_carimbo BEFORE INSERT OR UPDATE ON public.advogado_preferencias
  FOR EACH ROW EXECUTE FUNCTION public.crm_preferencias_carimbo();

ALTER TABLE public.advogado_ausencias ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.advogado_preferencias ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.advogado_ausencias, public.advogado_preferencias FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.advogado_ausencias, public.advogado_preferencias TO service_role;
GRANT SELECT, INSERT, DELETE ON public.advogado_ausencias TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.advogado_preferencias TO authenticated;

DROP POLICY IF EXISTS "ausências: leitura pela equipe" ON public.advogado_ausencias;
CREATE POLICY "ausências: leitura pela equipe" ON public.advogado_ausencias
  FOR SELECT TO authenticated USING (public.pode_acessar_ficha(advogado_id));
DROP POLICY IF EXISTS "ausências: criação (própria ou sócio)" ON public.advogado_ausencias;
CREATE POLICY "ausências: criação (própria ou sócio)" ON public.advogado_ausencias
  FOR INSERT TO authenticated
  WITH CHECK ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor'))
              OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)));
DROP POLICY IF EXISTS "ausências: exclusão (própria ou sócio)" ON public.advogado_ausencias;
CREATE POLICY "ausências: exclusão (própria ou sócio)" ON public.advogado_ausencias
  FOR DELETE TO authenticated
  USING ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor'))
         OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)));

-- Preferências: o próprio (inclusive estagiário, que também recebe reuniões delegadas) ou o sócio.
DROP POLICY IF EXISTS "preferências: leitura pela equipe" ON public.advogado_preferencias;
CREATE POLICY "preferências: leitura pela equipe" ON public.advogado_preferencias
  FOR SELECT TO authenticated USING (public.pode_acessar_ficha(advogado_id));
DROP POLICY IF EXISTS "preferências: criação (própria ou sócio)" ON public.advogado_preferencias;
CREATE POLICY "preferências: criação (própria ou sócio)" ON public.advogado_preferencias
  FOR INSERT TO authenticated
  WITH CHECK ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'estagiario', 'desenvolvedor'))
              OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)));
DROP POLICY IF EXISTS "preferências: atualização (própria ou sócio)" ON public.advogado_preferencias;
CREATE POLICY "preferências: atualização (própria ou sócio)" ON public.advogado_preferencias
  FOR UPDATE TO authenticated
  USING ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'estagiario', 'desenvolvedor'))
         OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)))
  WITH CHECK ((advogado_id = (SELECT public.advogado_atual_id()) AND public.crm_cargo_atual() IN ('advogado', 'socio', 'estagiario', 'desenvolvedor'))
              OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(advogado_id)));


-- =====================================================================
-- 3. SALVAR A GRADE (atômico; SECURITY INVOKER: valem as políticas acima)
-- p_dias: [{dia_semana, ativo, hora_inicio, hora_fim, tem_pausa_almoco, almoco_inicio, almoco_fim}]
-- Reaproveita a linha usada pelo bot em cada dia; duplicatas antigas do mesmo dia são desativadas.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_disponibilidade_salvar(p_advogado uuid, p_dias jsonb, p_duracao integer, p_max integer)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  d jsonb;
  v_dia int;
  v_linha uuid;
  v_dur int;
  v_max int;
  v_n int := 0;
BEGIN
  IF NOT ((p_advogado = public.advogado_atual_id() AND public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor'))
          OR (public.crm_cargo_atual() = 'socio' AND public.pode_acessar_ficha(p_advogado))) THEN
    RAISE EXCEPTION 'Sem permissão para alterar esta grade.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  IF jsonb_typeof(p_dias) <> 'array' OR jsonb_array_length(p_dias) NOT BETWEEN 1 AND 7 THEN
    RAISE EXCEPTION 'Envie de 1 a 7 dias.' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(p_duracao, max(duracao_reuniao_min), 60), coalesce(p_max, max(max_reunioes_dia), 6)
    INTO v_dur, v_max FROM public.disponibilidade_advogados WHERE advogado_id = p_advogado;
  IF v_dur NOT BETWEEN 10 AND 480 OR v_max NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Duração (10 a 480 min) ou limite diário (1 a 30) inválido.' USING ERRCODE = '22023';
  END IF;

  FOR d IN SELECT value FROM jsonb_array_elements(p_dias) LOOP
    v_dia := (d->>'dia_semana')::int;
    IF v_dia NOT BETWEEN 0 AND 6 THEN RAISE EXCEPTION 'Dia da semana inválido.' USING ERRCODE = '22023'; END IF;
    SELECT id INTO v_linha FROM public.disponibilidade_advogados
     WHERE advogado_id = p_advogado AND dia_semana = v_dia ORDER BY ativo DESC, id LIMIT 1;
    IF v_linha IS NULL THEN
      INSERT INTO public.disponibilidade_advogados (advogado_id, dia_semana, hora_inicio, hora_fim, duracao_reuniao_min,
        max_reunioes_dia, ativo, tem_pausa_almoco, almoco_inicio, almoco_fim)
      VALUES (p_advogado, v_dia, (d->>'hora_inicio')::time, (d->>'hora_fim')::time, v_dur, v_max,
              coalesce((d->>'ativo')::boolean, false), coalesce((d->>'tem_pausa_almoco')::boolean, false),
              (d->>'almoco_inicio')::time, (d->>'almoco_fim')::time);
    ELSE
      UPDATE public.disponibilidade_advogados SET hora_inicio = (d->>'hora_inicio')::time, hora_fim = (d->>'hora_fim')::time,
             ativo = coalesce((d->>'ativo')::boolean, false), tem_pausa_almoco = coalesce((d->>'tem_pausa_almoco')::boolean, false),
             almoco_inicio = (d->>'almoco_inicio')::time, almoco_fim = (d->>'almoco_fim')::time
       WHERE id = v_linha;
      UPDATE public.disponibilidade_advogados SET ativo = false
       WHERE advogado_id = p_advogado AND dia_semana = v_dia AND id <> v_linha AND ativo;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  UPDATE public.disponibilidade_advogados SET duracao_reuniao_min = v_dur, max_reunioes_dia = v_max
   WHERE advogado_id = p_advogado AND (duracao_reuniao_min <> v_dur OR max_reunioes_dia <> v_max);
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_disponibilidade_salvar(uuid, jsonb, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_disponibilidade_salvar(uuid, jsonb, integer, integer) TO authenticated;


-- =====================================================================
-- 4. VERIFICAÇÃO ÚNICA DE HORÁRIO (motor). SECURITY INVOKER, só para uso interno.
-- NULL = livre. Senão: advogado_inativo, sem_grade, dia_inativo, fora_expediente, almoco,
-- ausencia, feriado, agenda_ocupada. Expediente é [entrada, saída): a reunião precisa caber nele.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_slot_motivo(p_advogado uuid, p_inicio timestamptz, p_fim timestamptz, p_checar_agenda boolean)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_ini timestamp := p_inicio AT TIME ZONE 'America/Sao_Paulo';
  v_fim timestamp := p_fim AT TIME ZONE 'America/Sao_Paulo';
  v_meia_noite timestamp := date_trunc('day', p_inicio AT TIME ZONE 'America/Sao_Paulo');
  g public.disponibilidade_advogados%ROWTYPE;
BEGIN
  IF p_inicio IS NULL OR p_fim IS NULL OR p_fim <= p_inicio THEN RETURN 'fora_expediente'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = p_advogado AND a.ativo IS TRUE
                  AND a.cargo IN ('advogado', 'socio', 'estagiario')) THEN
    RETURN 'advogado_inativo';  -- inclui contas de desenvolvedor e marketing
  END IF;
  SELECT * INTO g FROM public.disponibilidade_advogados
   WHERE advogado_id = p_advogado AND dia_semana = extract(dow FROM v_ini)::int ORDER BY ativo DESC, id LIMIT 1;
  IF NOT FOUND THEN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.disponibilidade_advogados WHERE advogado_id = p_advogado)
                THEN 'dia_inativo' ELSE 'sem_grade' END;
  END IF;
  IF NOT g.ativo THEN RETURN 'dia_inativo'; END IF;
  IF v_ini - v_meia_noite < g.hora_inicio - time '00:00' OR v_fim - v_meia_noite > g.hora_fim - time '00:00' THEN
    RETURN 'fora_expediente';
  END IF;
  IF g.tem_pausa_almoco AND v_ini - v_meia_noite < g.almoco_fim - time '00:00'
     AND v_fim - v_meia_noite > g.almoco_inicio - time '00:00' THEN
    RETURN 'almoco';
  END IF;
  IF EXISTS (SELECT 1 FROM public.advogado_ausencias x
              WHERE x.advogado_id = p_advogado AND x.data_inicio < p_fim AND x.data_fim > p_inicio) THEN
    RETURN 'ausencia';
  END IF;
  IF EXISTS (SELECT 1 FROM public.dfu_feriados f WHERE f.dia = v_ini::date) THEN RETURN 'feriado'; END IF;
  IF p_checar_agenda AND EXISTS (
      SELECT 1 FROM public.agenda_advogados ag
       WHERE ag.advogado_id = p_advogado AND ag.status IN ('agendado', 'confirmado')
         AND ag.data_hora_inicio < p_fim
         AND coalesce(ag.data_hora_fim, ag.data_hora_inicio + interval '60 minutes') > p_inicio) THEN
    RETURN 'agenda_ocupada';
  END IF;
  RETURN NULL;
END;
$$;

-- Chamada do servidor (service_role: n8n/Edge), pelo JWT ou pelo papel da sessão.
CREATE OR REPLACE FUNCTION public.crm_chamada_servidor()
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(auth.jwt() ->> 'role', '') = 'service_role' OR coalesce(current_setting('role', true), '') = 'service_role';
$$;
REVOKE ALL ON FUNCTION public.crm_slot_motivo(uuid, timestamptz, timestamptz, boolean), public.crm_chamada_servidor()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_slot_motivo(uuid, timestamptz, timestamptz, boolean), public.crm_chamada_servidor() TO service_role;


-- =====================================================================
-- 5. RPCs DE DISPONIBILIDADE (SECURITY DEFINER; servidor ou quem enxerga o advogado)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.verificar_advogado_disponivel(p_advogado_id uuid, p_momento timestamptz DEFAULT now())
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (public.crm_chamada_servidor() OR public.pode_acessar_ficha(p_advogado_id)) THEN
    RAISE EXCEPTION 'Sem acesso a este advogado.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  RETURN public.crm_slot_motivo(p_advogado_id, coalesce(p_momento, now()), coalesce(p_momento, now()) + interval '1 minute', true) IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_status_disponibilidade(p_advogado_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_motivo text;
BEGIN
  IF NOT (public.crm_chamada_servidor() OR public.pode_acessar_ficha(p_advogado_id)) THEN
    RAISE EXCEPTION 'Sem acesso a este advogado.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  v_motivo := public.crm_slot_motivo(p_advogado_id, now(), now() + interval '1 minute', true);
  RETURN jsonb_build_object('status', CASE
           WHEN v_motivo IS NULL THEN 'disponivel'
           WHEN v_motivo = 'almoco' THEN 'almoco'
           WHEN v_motivo = 'agenda_ocupada' THEN 'em_reuniao'
           WHEN v_motivo IN ('ausencia', 'feriado', 'advogado_inativo') THEN 'ausente'
           ELSE 'fora_expediente' END,
         'motivo', v_motivo, 'verificado_em', now());
END;
$$;

-- EXATAMENTE as 2 próximas opções livres depois do horário recusado (LIMIT 2), na grade do
-- advogado (passo = duração da reunião, a partir da entrada, como o dfu_ofertar), com 2 h de
-- antecedência mínima, respeitando dias ativos, expediente, almoço, ausências, feriados, agenda
-- e o limite diário. p_duracao_minutos NULL = duração da grade (a que o dfu_confirmar exige).
CREATE OR REPLACE FUNCTION public.crm_sugerir_horarios_alternativos(p_advogado_id uuid,
  p_horario_recusado timestamptz DEFAULT now(), p_duracao_minutos integer DEFAULT NULL)
RETURNS TABLE (opcao integer, inicio timestamptz, fim timestamptz, exibicao text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_dur int;
  v_min timestamptz;
BEGIN
  IF NOT (public.crm_chamada_servidor() OR public.pode_acessar_ficha(p_advogado_id)) THEN
    RAISE EXCEPTION 'Sem acesso a este advogado.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  SELECT coalesce(p_duracao_minutos, (SELECT d.duracao_reuniao_min FROM public.disponibilidade_advogados d
                                       WHERE d.advogado_id = p_advogado_id AND d.ativo ORDER BY d.id LIMIT 1), 30)
    INTO v_dur;
  IF v_dur NOT BETWEEN 10 AND 480 THEN
    RAISE EXCEPTION 'Duração inválida (10 a 480 minutos).' USING ERRCODE = '22023';
  END IF;
  v_min := greatest(coalesce(p_horario_recusado, now()) + make_interval(mins => v_dur), now() + interval '2 hours');

  RETURN QUERY
  WITH grade AS (
    SELECT DISTINCT ON (d.dia_semana) d.dia_semana, d.hora_inicio, d.hora_fim, d.max_reunioes_dia
      FROM public.disponibilidade_advogados d
     WHERE d.advogado_id = p_advogado_id AND d.ativo
     ORDER BY d.dia_semana, d.id
  ), dias AS (
    SELECT ((v_min AT TIME ZONE 'America/Sao_Paulo')::date + k) AS dia FROM generate_series(0, 30) k
  ), candidatos AS (
    SELECT ((dd.dia + g.hora_inicio + make_interval(mins => st.m)) AT TIME ZONE 'America/Sao_Paulo') AS s_ini,
           ((dd.dia + g.hora_inicio + make_interval(mins => st.m + v_dur)) AT TIME ZONE 'America/Sao_Paulo') AS s_fim,
           dd.dia AS s_dia, g.max_reunioes_dia AS s_max
      FROM dias dd JOIN grade g ON g.dia_semana = extract(dow FROM dd.dia)::int
     CROSS JOIN LATERAL generate_series(0, floor(extract(epoch FROM (g.hora_fim - g.hora_inicio)) / 60)::int - v_dur, v_dur) st(m)
  ), livres AS (
    SELECT c.s_ini, c.s_fim FROM candidatos c
     WHERE c.s_ini >= v_min
       AND public.crm_slot_motivo(p_advogado_id, c.s_ini, c.s_fim, true) IS NULL
       AND (SELECT count(*) FROM public.agenda_advogados ag
             WHERE ag.advogado_id = p_advogado_id AND ag.status IN ('agendado', 'confirmado')
               AND (ag.data_hora_inicio AT TIME ZONE 'America/Sao_Paulo')::date = c.s_dia) < c.s_max
     ORDER BY c.s_ini
     LIMIT 2
  )
  SELECT (row_number() OVER (ORDER BY l.s_ini))::int, l.s_ini, l.s_fim,
         to_char(l.s_ini AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY "às" HH24:MI')
    FROM livres l ORDER BY l.s_ini;
END;
$$;

REVOKE ALL ON FUNCTION public.verificar_advogado_disponivel(uuid, timestamptz), public.crm_status_disponibilidade(uuid),
  public.crm_sugerir_horarios_alternativos(uuid, timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verificar_advogado_disponivel(uuid, timestamptz), public.crm_status_disponibilidade(uuid),
  public.crm_sugerir_horarios_alternativos(uuid, timestamptz, integer) TO authenticated, service_role;
COMMENT ON FUNCTION public.verificar_advogado_disponivel(uuid, timestamptz) IS
  'Advogado livre no momento (dia, expediente, almoço, ausência, feriado, agenda). Servidor ou quem enxerga o advogado. Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_status_disponibilidade(uuid) IS
  'Status ao vivo (disponivel, almoco, em_reuniao, ausente, fora_expediente). Servidor ou quem enxerga o advogado. Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_sugerir_horarios_alternativos(uuid, timestamptz, integer) IS
  'As 2 próximas opções livres após um horário recusado (LIMIT 2). Servidor ou quem enxerga o advogado. Aviso 0029: intencional.';


-- =====================================================================
-- 6. BOT (n8n): 2 alternativas no formato do dfu_ofertar → dfu_confirmar(telefone, 1|2).
-- SECURITY INVOKER, só service_role.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_ofertar_alternativas(p_telefone text, p_horario_recusado timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  a public.dfu_atendimentos%ROWTYPE;
  v_recusado timestamptz;
  v_slots jsonb;
BEGIN
  SELECT * INTO a FROM public.dfu_atendimentos WHERE telefone = p_telefone FOR UPDATE;
  IF NOT FOUND OR a.bloqueado OR a.status NOT IN ('em_andamento', 'aguardando_horario') THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'atendimento_indisponivel');
  END IF;
  IF a.advogado_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'motivo', 'sem_advogado'); END IF;
  v_recusado := coalesce(p_horario_recusado, (a.slots_oferecidos -> 0 ->> 'inicio')::timestamptz, now());
  SELECT coalesce(jsonb_agg(jsonb_build_object('opcao', s.opcao, 'advogado_id', a.advogado_id, 'inicio', s.inicio,
                                               'fim', s.fim, 'exibicao', s.exibicao) ORDER BY s.opcao), '[]'::jsonb)
    INTO v_slots FROM public.crm_sugerir_horarios_alternativos(a.advogado_id, v_recusado, NULL) s;
  IF jsonb_array_length(v_slots) = 0 THEN RETURN jsonb_build_object('ok', false, 'motivo', 'sem_horarios'); END IF;
  UPDATE public.dfu_outbox SET status = 'BLOQUEADO', concluido_em = now()
   WHERE telefone = p_telefone AND tipo = 'horarios' AND status = 'PENDENTE';
  UPDATE public.dfu_atendimentos SET slots_oferecidos = v_slots, slots_expiram_em = now() + interval '30 minutes',
         status = 'aguardando_horario', atualizado_em = now()
   WHERE telefone = p_telefone;
  RETURN jsonb_build_object('ok', true, 'slots', v_slots, 'advogado_id', a.advogado_id);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_ofertar_alternativas(text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_ofertar_alternativas(text, timestamptz) TO service_role;


-- =====================================================================
-- 7. BLOQUEIO ESTRITO NA AGENDA (reunião com cliente). Mesmo código do gatilho de sobreposição
-- do bot (23505): dfu_confirmar devolve {ok:false, motivo:'ocupado'}. Advogado sem grade: livre.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_agenda_horario_estrito()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_motivo text;
BEGIN
  IF NEW.status NOT IN ('agendado', 'confirmado') OR NEW.ficha_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('agendado', 'confirmado')
     AND NEW.advogado_id IS NOT DISTINCT FROM OLD.advogado_id
     AND NEW.data_hora_inicio IS NOT DISTINCT FROM OLD.data_hora_inicio
     AND NEW.data_hora_fim IS NOT DISTINCT FROM OLD.data_hora_fim THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.disponibilidade_advogados WHERE advogado_id = NEW.advogado_id) THEN
    RETURN NEW;
  END IF;
  v_motivo := public.crm_slot_motivo(NEW.advogado_id, NEW.data_hora_inicio,
                coalesce(NEW.data_hora_fim, NEW.data_hora_inicio + interval '60 minutes'), false);
  IF v_motivo IN ('dia_inativo', 'fora_expediente', 'almoco', 'ausencia') THEN
    RAISE EXCEPTION 'Horário indisponível para o advogado (%).', CASE v_motivo
        WHEN 'almoco' THEN 'pausa de almoço' WHEN 'ausencia' THEN 'ausência/bloqueio'
        WHEN 'dia_inativo' THEN 'não atende neste dia' ELSE 'fora do expediente' END
      USING ERRCODE = '23505', HINT = 'crm_horario_indisponivel';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_agenda_horario_estrito ON public.agenda_advogados;
CREATE TRIGGER crm_agenda_horario_estrito
  BEFORE INSERT OR UPDATE OF advogado_id, data_hora_inicio, data_hora_fim, status ON public.agenda_advogados
  FOR EACH ROW EXECUTE FUNCTION public.crm_agenda_horario_estrito();
REVOKE EXECUTE ON FUNCTION public.crm_agenda_horario_estrito() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 8. dfu_ofertar: cópia LITERAL da v4 com UMA condição a mais em "livres"
--    (não oferece horário no almoço nem em ausência). Mesma assinatura e mesmo retorno.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.dfu_ofertar(p_telefone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.dfu_atendimentos%ROWTYPE; v_advogado uuid; v_slots jsonb; v_texto text;
BEGIN
 SELECT * INTO a FROM public.dfu_atendimentos WHERE telefone=p_telefone FOR UPDATE;
 IF NOT FOUND OR a.bloqueado OR a.area IS NULL THEN
   RETURN jsonb_build_object('ok',false,'motivo','sem_area');
 END IF;
 WITH candidatos AS (
   SELECT DISTINCT ON (adv.id,disp.dia_semana) adv.id, adv.ultima_atribuicao, disp.dia_semana,disp.hora_inicio,
     disp.hora_fim,disp.duracao_reuniao_min,disp.max_reunioes_dia
   FROM public.advogados adv JOIN public.disponibilidade_advogados disp ON disp.advogado_id=adv.id
   WHERE adv.ativo IS TRUE AND adv.cargo IN ('advogado','socio')
     AND a.area=ANY(adv.areas_atuacao) AND disp.ativo IS TRUE
     AND disp.duracao_reuniao_min BETWEEN 10 AND 480
   ORDER BY adv.id,disp.dia_semana,disp.id
 ), dias AS (
   SELECT x::date AS dia FROM generate_series(
     (now() AT TIME ZONE 'America/Sao_Paulo')::date,
     (now() AT TIME ZONE 'America/Sao_Paulo')::date+6,interval '1 day') x
 ), possibilidades AS (
   SELECT c.id AS advogado_id,c.ultima_atribuicao,d.dia,
     (d.dia+c.hora_inicio+make_interval(mins=>step.minutos)) AT TIME ZONE 'America/Sao_Paulo' AS inicio,
     (d.dia+c.hora_inicio+make_interval(mins=>step.minutos+c.duracao_reuniao_min)) AT TIME ZONE 'America/Sao_Paulo' AS fim,
     c.max_reunioes_dia
   FROM candidatos c JOIN dias d ON extract(dow from d.dia)::int=c.dia_semana
   CROSS JOIN LATERAL generate_series(0,
     floor(extract(epoch from (c.hora_fim-c.hora_inicio))/60)::int-c.duracao_reuniao_min,
     c.duracao_reuniao_min) step(minutos)
   WHERE NOT EXISTS(SELECT 1 FROM public.dfu_feriados f WHERE f.dia=d.dia)
 ), livres AS (
  SELECT p.* FROM possibilidades p WHERE p.inicio>=now()+interval '2 hours'
  AND (SELECT count(*) FROM public.agenda_advogados g
       WHERE g.advogado_id=p.advogado_id AND g.status IN ('agendado','confirmado')
         AND (g.data_hora_inicio AT TIME ZONE 'America/Sao_Paulo')::date=p.dia) < p.max_reunioes_dia
  AND NOT EXISTS(SELECT 1 FROM public.agenda_advogados g WHERE g.advogado_id=p.advogado_id
       AND g.status IN ('agendado','confirmado') AND g.data_hora_inicio<p.fim
       AND coalesce(g.data_hora_fim,g.data_hora_inicio+interval '60 minutes')>p.inicio)
  -- v15: almoço e ausências do advogado não são oferecidos.
  AND coalesce(public.crm_slot_motivo(p.advogado_id,p.inicio,p.fim,false),'') NOT IN ('almoco','ausencia')
 ), vencedor AS (
   SELECT advogado_id FROM livres GROUP BY advogado_id
   ORDER BY count(*) DESC,
     min(ultima_atribuicao) NULLS FIRST, advogado_id LIMIT 1
 ), por_dia AS (
   SELECT l.*,row_number() OVER(PARTITION BY l.dia ORDER BY l.inicio) dia_ord
   FROM livres l JOIN vencedor v ON v.advogado_id=l.advogado_id
 ), opcoes AS (
   SELECT *,row_number() OVER(ORDER BY inicio) AS opcao FROM por_dia WHERE dia_ord=1
   ORDER BY inicio LIMIT 3
 )
 SELECT (array_agg(advogado_id ORDER BY opcao))[1],coalesce(jsonb_agg(jsonb_build_object(
   'opcao',opcao,'advogado_id',advogado_id,'inicio',inicio,'fim',fim,
   'exibicao',to_char(inicio AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY "às" HH24:MI')
 ) ORDER BY opcao),'[]'::jsonb)
 INTO v_advogado,v_slots FROM opcoes;
 IF v_advogado IS NULL OR jsonb_array_length(v_slots)=0 THEN
   RETURN jsonb_build_object('ok',false,'motivo','sem_horarios');
 END IF;
 -- Ofertas antigas ainda não expedidas não devem chegar fora de ordem.
 UPDATE public.dfu_outbox SET status='BLOQUEADO',concluido_em=now()
 WHERE telefone=p_telefone AND tipo='horarios' AND status='PENDENTE';
 UPDATE public.dfu_atendimentos SET advogado_id=v_advogado,
  slots_oferecidos=v_slots,slots_expiram_em=now()+interval '30 minutes',
  status='aguardando_horario',atualizado_em=now() WHERE telefone=p_telefone;
 UPDATE public.advogados SET ultima_atribuicao=now() WHERE id=v_advogado;
 RETURN jsonb_build_object('ok',true,'slots',v_slots,'advogado_id',v_advogado);
END;
$$;
-- Mesmos privilégios de antes (só a service_role do n8n).
REVOKE ALL ON FUNCTION public.dfu_ofertar(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dfu_ofertar(text) TO service_role;


-- =====================================================================
-- 9. AVISO DE REUNIÃO NO WHATSAPP DO ADVOGADO (fila idempotente)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_notificacoes_reuniao (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agenda_id            uuid NOT NULL REFERENCES public.agenda_advogados(id) ON DELETE CASCADE,
  advogado_id          uuid NOT NULL REFERENCES public.advogados(id) ON DELETE CASCADE,
  inicio               timestamptz NOT NULL,
  -- agenda + advogado + horário: remarcar gera aviso novo; confirmar o mesmo horário, não.
  chave                text NOT NULL UNIQUE,
  status_envio         text NOT NULL DEFAULT 'pendente'
                       CHECK (status_envio IN ('pendente', 'enviado', 'erro', 'sem_whatsapp_configurado')),
  tentativas           integer NOT NULL DEFAULT 0,
  reenvios             integer NOT NULL DEFAULT 0,
  erro_tecnico         text CHECK (erro_tecnico IS NULL OR erro_tecnico ~ '^[a-z0-9_]{1,60}$'),
  proxima_tentativa_em timestamptz NOT NULL DEFAULT now(),
  criado_em            timestamptz NOT NULL DEFAULT now(),
  enviado_em           timestamptz
);
CREATE INDEX IF NOT EXISTS crm_notificacoes_fila_idx ON public.crm_notificacoes_reuniao (status_envio, proxima_tentativa_em);
CREATE INDEX IF NOT EXISTS crm_notificacoes_adv_idx ON public.crm_notificacoes_reuniao (advogado_id, criado_em DESC);

ALTER TABLE public.crm_notificacoes_reuniao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_notificacoes_reuniao FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_notificacoes_reuniao TO service_role;
GRANT SELECT ON public.crm_notificacoes_reuniao TO authenticated;
DROP POLICY IF EXISTS "avisos de reunião: leitura pela equipe" ON public.crm_notificacoes_reuniao;
CREATE POLICY "avisos de reunião: leitura pela equipe" ON public.crm_notificacoes_reuniao
  FOR SELECT TO authenticated USING (public.pode_acessar_ficha(advogado_id));

-- Gatilho: reunião marcada/confirmada/remarcada (CRM ou bot). Nunca impede gravar a agenda.
CREATE OR REPLACE FUNCTION public.crm_agenda_notificar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status NOT IN ('agendado', 'confirmado') OR NEW.data_hora_inicio <= now() THEN RETURN NULL; END IF;
  BEGIN
    IF EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = NEW.advogado_id AND a.cargo IN ('advogado', 'socio', 'estagiario')) THEN
      INSERT INTO public.crm_notificacoes_reuniao (agenda_id, advogado_id, inicio, chave, status_envio)
      VALUES (NEW.id, NEW.advogado_id, NEW.data_hora_inicio,
              NEW.id::text || ':' || NEW.advogado_id::text || ':' || floor(extract(epoch FROM NEW.data_hora_inicio))::bigint::text,
              CASE WHEN EXISTS (SELECT 1 FROM public.advogado_preferencias p
                                 WHERE p.advogado_id = NEW.advogado_id AND p.whatsapp_notificacao IS NOT NULL)
                   THEN 'pendente' ELSE 'sem_whatsapp_configurado' END)
      ON CONFLICT (chave) DO NOTHING;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'crm_agenda_notificar falhou (SQLSTATE %)', SQLSTATE;
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS crm_agenda_notificar ON public.agenda_advogados;
CREATE TRIGGER crm_agenda_notificar AFTER INSERT OR UPDATE OF advogado_id, data_hora_inicio, status ON public.agenda_advogados
  FOR EACH ROW EXECUTE FUNCTION public.crm_agenda_notificar();
REVOKE EXECUTE ON FUNCTION public.crm_agenda_notificar() FROM PUBLIC, anon, authenticated;

-- Reenvio manual pelo CRM (quem enxerga o advogado; até 5 reenvios por aviso).
CREATE OR REPLACE FUNCTION public.crm_notificacao_reenviar(p_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n public.crm_notificacoes_reuniao%ROWTYPE; v_status text;
BEGIN
  SELECT * INTO n FROM public.crm_notificacoes_reuniao WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR public.advogado_atual_id() IS NULL OR NOT public.pode_acessar_ficha(n.advogado_id) THEN
    RAISE EXCEPTION 'Aviso não encontrado.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agenda_advogados g WHERE g.id = n.agenda_id
                  AND g.status IN ('agendado', 'confirmado') AND g.data_hora_inicio = n.inicio AND g.data_hora_inicio > now()) THEN
    RAISE EXCEPTION 'A reunião foi cancelada, remarcada ou já passou.' USING ERRCODE = '22023', HINT = 'crm_reuniao_inativa';
  END IF;
  IF n.reenvios >= 5 THEN
    RAISE EXCEPTION 'Limite de 5 reenvios deste aviso.' USING ERRCODE = '54000', HINT = 'crm_limite';
  END IF;
  v_status := CASE WHEN EXISTS (SELECT 1 FROM public.advogado_preferencias p
                                 WHERE p.advogado_id = n.advogado_id AND p.whatsapp_notificacao IS NOT NULL)
                   THEN 'pendente' ELSE 'sem_whatsapp_configurado' END;
  UPDATE public.crm_notificacoes_reuniao SET status_envio = v_status, tentativas = 0, erro_tecnico = NULL,
         proxima_tentativa_em = now(), reenvios = reenvios + 1 WHERE id = p_id;
  RETURN v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_notificacao_reenviar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_notificacao_reenviar(uuid) TO authenticated;
COMMENT ON FUNCTION public.crm_notificacao_reenviar(uuid) IS
  'Devolve um aviso de reunião à fila. Só quem enxerga o advogado; até 5 reenvios. Aviso 0029: intencional.';

-- Worker (Edge notificar-reuniao-advogado, service_role): reserva por 5 min e devolve os dados
-- da mensagem. agenda_ativa = false se a reunião foi cancelada ou remarcada depois do aviso.
CREATE OR REPLACE FUNCTION public.crm_notificacoes_retirar(p_limite integer)
RETURNS TABLE (id uuid, whatsapp text, advogado_nome text, inicio timestamptz, fim timestamptz, cliente_nome text,
               cliente_telefone text, area text, canal text, local_ou_link text, agenda_ativa boolean)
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
         (g.status IN ('agendado', 'confirmado') AND g.data_hora_inicio = r.inicio AND g.advogado_id = r.advogado_id)
    FROM reservados r
    JOIN public.agenda_advogados g ON g.id = r.agenda_id
    JOIN public.advogados a ON a.id = r.advogado_id
    LEFT JOIN public.advogado_preferencias p ON p.advogado_id = r.advogado_id
    LEFT JOIN public.fichas_clientes f ON f.id = g.ficha_id;
$$;

CREATE OR REPLACE FUNCTION public.crm_notificacoes_concluir(p_id uuid, p_resultado text, p_erro text)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_erro text := CASE WHEN p_erro ~ '^[a-z0-9_]{1,60}$' THEN p_erro END;
BEGIN
  IF p_resultado = 'enviado' THEN
    UPDATE public.crm_notificacoes_reuniao SET status_envio = 'enviado', enviado_em = now(), erro_tecnico = NULL,
           tentativas = tentativas + 1 WHERE id = p_id;
  ELSIF p_resultado IN ('erro', 'sem_whatsapp_configurado') THEN
    UPDATE public.crm_notificacoes_reuniao SET status_envio = p_resultado, erro_tecnico = v_erro,
           tentativas = tentativas + 1 WHERE id = p_id;
  ELSIF p_resultado = 'reagendar' THEN
    UPDATE public.crm_notificacoes_reuniao SET tentativas = tentativas + 1, erro_tecnico = v_erro,
           status_envio = CASE WHEN tentativas + 1 >= 5 THEN 'erro' ELSE 'pendente' END,
           proxima_tentativa_em = now() + make_interval(mins => 2 * (2 ^ least(tentativas, 5))::int)
     WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Resultado inválido.' USING ERRCODE = '22023';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_notificacoes_retirar(integer), public.crm_notificacoes_concluir(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_notificacoes_retirar(integer), public.crm_notificacoes_concluir(uuid, text, text)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
