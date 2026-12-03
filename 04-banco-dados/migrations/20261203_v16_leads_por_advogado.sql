-- Dias & Fernandes | CRM v16 — Leads por advogado, link individual de campanha e limpeza do
-- que foi criado direto no Supabase | 2026-12-03
--
-- PRÉ-REQUISITOS: 20261202_v15_disponibilidade_notificacoes.sql. Incremental e REAPLICÁVEL.
-- ATENÇÃO: redefine dfu_ofertar (cópia LITERAL da v15 + 1 condição). Se a migração do bot, a v4
-- ou a v15 forem reaplicadas, reaplique esta v16 depois.
--
-- TRAZ PARA O REPOSITÓRIO (antes só existia no banco) e CORRIGE:
--   * advogados.slug (link individual: /f/<formulário>?adv=<slug>), único e preenchido para
--     advogados e sócios ativos; crm_atribuicao_leads.advogado_id (advogado da campanha/cadastro);
--     crm_formularios.advogado_id (advogado padrão do formulário, só o sócio define).
--   * crm_adicionar_lead_advogado: autoria pelo e-mail do JWT (advogado_atual_id/crm_cargo_atual,
--     não auth.uid(), que nunca casa com advogados.id) e cria a FICHA (fichas_clientes) + atribuição.
--     A versão anterior gravava um ficha_id inexistente em dfu_atendimentos (violava a FK e o
--     estado do bot). O CRM continua sem escrever em dfu_*.
--   * vw_marketing_leads_advogados / vw_resumo_marketing_advogados (security_invoker): base em
--     fichas_clientes; qualificado = horário confirmado ou depois; convertido (fechado) = cliente
--     ativo ou contrato de honorários/êxito (mesma definição da v13).
--   * crm_form_enviar: link individual (?adv=slug de advogado/sócio ativo) ou o advogado padrão do
--     formulário viram o responsável da ficha e o advogado da atribuição (sem rodízio nem área).
--   * Bot: o atendimento do lead que já tem ficha (formulário ou cadastro no CRM, 7 dias) cai na
--     mesma ficha e no mesmo advogado; dfu_ofertar oferece a agenda desse advogado se ele atende
--     a área (dfu_confirmar exige a área), senão segue o rodízio.
--
-- REMOVE (desvios aplicados direto no banco, fora do padrão de RLS do repositório):
--   * política "Advogados ativos leem equipe" (USING true: anulava o isolamento do desenvolvedor);
--   * políticas atribuicao_select/insert/update_policy e a função eh_socio_ou_dev();
--   * gatilho trg_sync_advogado_atribuicao (dfu_atendimentos) e sync_advogado_atribuicao().
--
-- LGPD: o desenvolvedor continua vendo só os próprios registros de teste; o marketing digital não
-- lê as views de leads (o RLS de fichas_clientes não entrega nada a ele).
-- NÃO MUDA: pode_acessar_ficha, políticas de fichas_clientes, dfu_confirmar, dfu_criar_ficha,
-- dfu_receber, GRANT de UPDATE da v9.
BEGIN;

DO $crm16_preflight$
BEGIN
  IF to_regprocedure('public.crm_slot_motivo(uuid, timestamp with time zone, timestamp with time zone, boolean)') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique 20261202_v15_disponibilidade_notificacoes.sql antes.';
  END IF;
END $crm16_preflight$;


-- =====================================================================
-- 1. LIMPEZA DO QUE FOI CRIADO FORA DO REPOSITÓRIO
-- =====================================================================
DROP POLICY IF EXISTS "Advogados ativos leem equipe" ON public.advogados;
DROP POLICY IF EXISTS atribuicao_select_policy ON public.crm_atribuicao_leads;
DROP POLICY IF EXISTS atribuicao_insert_policy ON public.crm_atribuicao_leads;
DROP POLICY IF EXISTS atribuicao_update_policy ON public.crm_atribuicao_leads;
DROP TRIGGER IF EXISTS trg_sync_advogado_atribuicao ON public.dfu_atendimentos;

DO $crm16_funcoes_soltas$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS assinatura FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('eh_socio_ou_dev', 'sync_advogado_atribuicao') LOOP
    BEGIN
      EXECUTE format('DROP FUNCTION %s', r.assinatura);
    EXCEPTION WHEN dependent_objects_still_exist THEN
      RAISE WARNING 'Não removi % (ainda há objeto que depende dela). Confira com: SELECT * FROM pg_depend WHERE refobjid = %::regprocedure;', r.assinatura, quote_literal(r.assinatura::text);
    END;
  END LOOP;
END $crm16_funcoes_soltas$;

-- Atribuição: o CRM só lê (v13). Escrita só por RPC/gatilho do servidor.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.crm_atribuicao_leads FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.crm_atribuicao_leads TO authenticated;


-- =====================================================================
-- 2. COLUNAS (idempotente: no banco real algumas já existem)
-- =====================================================================
ALTER TABLE public.advogados ADD COLUMN IF NOT EXISTS slug text;
ALTER TABLE public.crm_atribuicao_leads ADD COLUMN IF NOT EXISTS advogado_id uuid;
ALTER TABLE public.crm_formularios ADD COLUMN IF NOT EXISTS advogado_id uuid;

DO $crm16_fks$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('crm_atribuicao_leads', 'crm_atribuicao_advogado_fk'), ('crm_formularios', 'crm_formularios_advogado_fk')) x(tabela, nome) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid = format('public.%I', t.tabela)::regclass AND c.contype = 'f' AND a.attname = 'advogado_id') THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (advogado_id) REFERENCES public.advogados(id) ON DELETE SET NULL', t.tabela, t.nome);
    END IF;
  END LOOP;
END $crm16_fks$;
CREATE INDEX IF NOT EXISTS crm_atribuicao_advogado_idx ON public.crm_atribuicao_leads (advogado_id) WHERE advogado_id IS NOT NULL;

-- Slug: preenche advogados e sócios ativos que ainda não têm (nome sem acento, minúsculo, hífens).
DO $crm16_slug$
DECLARE r record; v text; n int;
BEGIN
  FOR r IN SELECT id, nome FROM public.advogados WHERE slug IS NULL AND ativo IS TRUE AND cargo IN ('advogado', 'socio') ORDER BY created_at, id LOOP
    v := btrim(lower(regexp_replace(translate(r.nome,
           'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
           'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'), '[^A-Za-z0-9]+', '-', 'g')), '-');
    v := left(v, 70);
    n := 1;
    WHILE v <> '' AND EXISTS (SELECT 1 FROM public.advogados WHERE slug = CASE WHEN n = 1 THEN v ELSE v || '-' || n END) LOOP
      n := n + 1;
    END LOOP;
    IF v <> '' THEN
      UPDATE public.advogados SET slug = CASE WHEN n = 1 THEN v ELSE v || '-' || n END WHERE id = r.id;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'advogados_slug_valido') THEN
    ALTER TABLE public.advogados ADD CONSTRAINT advogados_slug_valido
      CHECK (slug IS NULL OR (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80)) NOT VALID;
    IF NOT EXISTS (SELECT 1 FROM public.advogados WHERE slug IS NOT NULL AND (slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR char_length(slug) > 80)) THEN
      ALTER TABLE public.advogados VALIDATE CONSTRAINT advogados_slug_valido;
    ELSE
      RAISE NOTICE 'Há slug fora do formato em advogados; o CHECK vale só para gravações novas.';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'advogados_slug_unico') THEN
    IF EXISTS (SELECT slug FROM public.advogados WHERE slug IS NOT NULL GROUP BY slug HAVING count(*) > 1) THEN
      RAISE WARNING 'Há slug repetido em advogados: o índice único advogados_slug_unico NÃO foi criado. Corrija e reaplique.';
    ELSE
      CREATE UNIQUE INDEX advogados_slug_unico ON public.advogados (slug) WHERE slug IS NOT NULL;
    END IF;
  END IF;
END $crm16_slug$;

-- Canal 'indicacao' (cadastro manual com origem informada pelo advogado).
ALTER TABLE public.crm_atribuicao_leads DROP CONSTRAINT IF EXISTS crm_atribuicao_leads_canal_check;
ALTER TABLE public.crm_atribuicao_leads ADD CONSTRAINT crm_atribuicao_leads_canal_check
  CHECK (canal IN ('meta_ads', 'google_ads', 'organico', 'manual', 'formulario', 'indicacao'));

-- Auditoria: cadastro de lead pelo CRM entra na conta do limite por pessoa.
ALTER TABLE public.crm_marketing_auditoria DROP CONSTRAINT IF EXISTS crm_marketing_auditoria_acao_check;
ALTER TABLE public.crm_marketing_auditoria ADD CONSTRAINT crm_marketing_auditoria_acao_check
  CHECK (acao IN ('reprocessar', 'configurar', 'adicionar_lead'));


-- =====================================================================
-- 3. ADVOGADO PADRÃO DO FORMULÁRIO: só o sócio define; só advogado ou sócio ativo.
-- SECURITY DEFINER: o marketing não lê advogados, mas o gatilho precisa conferir o cargo.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_formularios_valida_advogado()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.advogado_id IS NOT DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.advogado_id END) THEN RETURN NEW; END IF;
  IF NOT (public.crm_cargo_atual() = 'socio'
          OR coalesce(auth.jwt() ->> 'role', '') = 'service_role'
          OR coalesce(current_setting('role', true), '') = 'service_role') THEN
    RAISE EXCEPTION 'Só um sócio define o advogado padrão do formulário.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  IF NEW.advogado_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.advogados a WHERE a.id = NEW.advogado_id AND a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio')) THEN
    RAISE EXCEPTION 'Escolha um advogado ou sócio ativo.' USING ERRCODE = '23514', HINT = 'crm_responsavel_invalido';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_formularios_valida_advogado ON public.crm_formularios;
CREATE TRIGGER crm_formularios_valida_advogado BEFORE INSERT OR UPDATE OF advogado_id ON public.crm_formularios
  FOR EACH ROW EXECUTE FUNCTION public.crm_formularios_valida_advogado();
REVOKE EXECUTE ON FUNCTION public.crm_formularios_valida_advogado() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 4. CADASTRO DE LEAD PELO CRM (mesma assinatura da versão aplicada no banco)
-- Responsável: advogado/estagiário/desenvolvedor = ele mesmo (p_advogado_id é ignorado);
-- sócio = quem ele escolher na equipe real (advogado, sócio ou estagiário ativo).
-- Cria a ficha (sem tocar no rodízio nem em dfu_*) e a atribuição com canal e campanha.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_adicionar_lead_advogado(p_nome_cliente text, p_telefone text,
  p_area text DEFAULT NULL::text, p_tipo_caso text DEFAULT NULL::text, p_canal text DEFAULT 'manual'::text,
  p_utm_campaign text DEFAULT NULL::text, p_utm_source text DEFAULT NULL::text, p_advogado_id uuid DEFAULT NULL::uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.advogado_atual_id();
  v_cargo text := public.crm_cargo_atual();
  v_alvo uuid;
  v_nome text := regexp_replace(btrim(coalesce(p_nome_cliente, '')), '\s+', ' ', 'g');
  v_tel text := regexp_replace(coalesce(p_telefone, ''), '[^0-9]', '', 'g');
  v_area text := lower(btrim(coalesce(p_area, '')));
  v_tipo text := nullif(regexp_replace(btrim(coalesce(p_tipo_caso, '')), '\s+', ' ', 'g'), '');
  v_canal text := lower(btrim(coalesce(nullif(p_canal, ''), 'manual')));
  v_camp text := nullif(btrim(coalesce(p_utm_campaign, '')), '');
  v_fonte text := nullif(btrim(coalesce(p_utm_source, '')), '');
  v_id uuid;
BEGIN
  IF v_eu IS NULL OR v_cargo IS NULL OR v_cargo NOT IN ('advogado', 'socio', 'estagiario', 'desenvolvedor') THEN
    RAISE EXCEPTION 'Sem permissão para cadastrar leads.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  v_alvo := v_eu;
  IF v_cargo = 'socio' AND p_advogado_id IS NOT NULL AND p_advogado_id <> v_eu THEN
    IF NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = p_advogado_id AND a.ativo IS TRUE
                    AND a.cargo IN ('advogado', 'socio', 'estagiario')) THEN
      RAISE EXCEPTION 'Responsável inválido: escolha alguém ativo da equipe.' USING ERRCODE = '42501', HINT = 'crm_responsavel_invalido';
    END IF;
    v_alvo := p_advogado_id;
  END IF;

  IF char_length(v_nome) < 2 OR char_length(v_nome) > 120 OR v_nome ~ '[[:cntrl:]<>]' OR v_nome !~ '[[:alpha:]]' THEN
    RAISE EXCEPTION 'Nome do cliente inválido (2 a 120 caracteres).' USING ERRCODE = '22023', HINT = 'crm_ficha_nome';
  END IF;
  IF char_length(v_tel) IN (10, 11) THEN v_tel := '55' || v_tel; END IF;
  IF v_tel !~ '^55[1-9][0-9]([2-8][0-9]{7}|9[0-9]{8})$' THEN
    RAISE EXCEPTION 'Telefone obrigatório: DDD + número.' USING ERRCODE = '22023', HINT = 'crm_ficha_telefone';
  END IF;
  IF v_area NOT IN ('trabalhista', 'empresarial', 'civil', 'cartorario_reurb', 'previdenciario', 'tributario') THEN
    RAISE EXCEPTION 'Área jurídica inválida.' USING ERRCODE = '22023', HINT = 'crm_ficha_area';
  END IF;
  IF v_tipo IS NOT NULL AND (char_length(v_tipo) > 120 OR v_tipo ~ '[[:cntrl:]<>]') THEN
    RAISE EXCEPTION 'Tipo de caso: até 120 caracteres.' USING ERRCODE = '22023', HINT = 'crm_lead_tipo';
  END IF;
  IF v_canal NOT IN ('manual', 'indicacao', 'meta_ads', 'google_ads') THEN
    RAISE EXCEPTION 'Canal inválido.' USING ERRCODE = '22023', HINT = 'crm_lead_canal';
  END IF;
  IF (v_camp IS NOT NULL AND (char_length(v_camp) > 150 OR v_camp ~ '[[:cntrl:]<>"]'))
     OR (v_fonte IS NOT NULL AND (char_length(v_fonte) > 150 OR v_fonte ~ '[[:cntrl:]<>"]')) THEN
    RAISE EXCEPTION 'Campanha/origem: até 150 caracteres, sem < > ".' USING ERRCODE = '22023', HINT = 'crm_lead_campanha';
  END IF;
  -- LGPD: CPF/CNPJ não vão para nome, tipo de caso nem campanha (aparecem em listas).
  IF concat_ws(' ', v_nome, v_tipo, v_camp, v_fonte) ~ '[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}'
     OR concat_ws(' ', v_tipo, v_camp, v_fonte) ~ '[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}' THEN
    RAISE EXCEPTION 'Não registre CPF/CNPJ aqui. Use o cadastro do cliente.' USING ERRCODE = '23514', HINT = 'crm_dado_pessoal';
  END IF;
  IF (SELECT count(*) FROM public.crm_marketing_auditoria x
       WHERE x.quem = v_eu AND x.acao = 'adicionar_lead' AND x.criado_em > now() - interval '1 hour') >= 30 THEN
    RAISE EXCEPTION 'Limite de 30 leads cadastrados por hora atingido.' USING ERRCODE = '54000', HINT = 'crm_ficha_limite';
  END IF;

  INSERT INTO public.fichas_clientes (nome_cliente, telefone, area_identificada, resumo_fatos, advogado_id,
                                      proxima_acao, proxima_acao_em, origem_cadastro)
  VALUES (v_nome, v_tel, v_area,
          'Lead cadastrado no CRM (origem: ' || CASE v_canal WHEN 'indicacao' THEN 'indicação' WHEN 'meta_ads' THEN 'Meta Ads'
                                                             WHEN 'google_ads' THEN 'Google Ads' ELSE 'manual' END || ').'
            || coalesce(' Tipo de caso: ' || v_tipo || '.', ''),
          v_alvo, 'Fazer o primeiro contato', now(), 'manual_crm')
  RETURNING id INTO v_id;

  -- O gatilho crm_atribuicao_na_ficha já criou a atribuição (manual, ou a do anúncio pendente
  -- pelo telefone). Aqui: canal/campanha informados (se não veio de anúncio) e o advogado.
  INSERT INTO public.crm_atribuicao_leads AS a (ficha_id, canal, utm_source, utm_campaign, advogado_id)
  VALUES (v_id, v_canal, v_fonte, v_camp, v_alvo)
  ON CONFLICT (ficha_id) DO UPDATE SET
    advogado_id = EXCLUDED.advogado_id,
    canal = CASE WHEN a.canal IN ('manual', 'organico') THEN EXCLUDED.canal ELSE a.canal END,
    utm_source = CASE WHEN a.canal IN ('manual', 'organico') THEN EXCLUDED.utm_source ELSE a.utm_source END,
    utm_campaign = CASE WHEN a.canal IN ('manual', 'organico') THEN EXCLUDED.utm_campaign ELSE a.utm_campaign END;

  INSERT INTO public.crm_marketing_auditoria (acao, quem, qtd) VALUES ('adicionar_lead', v_eu, 1);
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_adicionar_lead_advogado(text, text, text, text, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_adicionar_lead_advogado(text, text, text, text, text, text, text, uuid) TO authenticated;
COMMENT ON FUNCTION public.crm_adicionar_lead_advogado(text, text, text, text, text, text, text, uuid) IS
  'Cadastro de lead pelo CRM com canal/campanha. Responsável pelo JWT (sócio escolhe na equipe real); cria ficha + atribuição; 30/h. Aviso 0029: intencional.';


-- =====================================================================
-- 5. VIEWS DE LEADS POR ADVOGADO (security_invoker: valem o RLS de fichas, contratos e fila)
-- Recriadas do zero (a versão do banco tinha outra base e outra definição de conversão).
-- =====================================================================
DROP VIEW IF EXISTS public.vw_resumo_marketing_advogados;
DROP VIEW IF EXISTS public.vw_marketing_leads_advogados;

CREATE VIEW public.vw_marketing_leads_advogados WITH (security_invoker = true) AS
  SELECT f.id AS ficha_id,
         f.advogado_id,
         adv.nome AS advogado_nome,
         adv.slug AS advogado_slug,
         adv.cargo AS advogado_cargo,
         f.nome_cliente,
         f.telefone,
         f.area_identificada AS area,
         da.tipo_caso,
         f.etapa_funil AS etapa,
         f.status_atendimento AS status,
         f.created_at AS criado_em,
         greatest(f.created_at, f.etapa_desde, da.atualizado_em) AS atualizado_em,
         coalesce(cal.canal, CASE f.origem_cadastro WHEN 'manual_crm' THEN 'manual' WHEN 'formulario' THEN 'formulario' ELSE 'organico' END) AS canal,
         cal.utm_source, cal.utm_medium, cal.utm_campaign, cal.utm_content, cal.ad_id, cal.ad_headline,
         cal.gclid, cal.fbclid, cal.ctwa_clid,
         -- Fechado (v13): cliente ativo ou contrato de honorários/êxito.
         (f.etapa_funil = 'cliente_ativo' OR ct.ficha_id IS NOT NULL) AS convertido,
         -- Qualificado (v13): horário confirmado ou qualquer etapa depois.
         (f.etapa_funil IN ('horario_confirmado', 'diagnostico_ofertado', 'diagnostico_pago', 'em_analise', 'proposta', 'cliente_ativo')
          OR ct.ficha_id IS NOT NULL) AS qualificado,
         (f.etapa_funil NOT IN ('encerrado', 'perdido')) AS ativo,
         EXISTS (SELECT 1 FROM public.crm_conversoes_ads c WHERE c.ficha_id = f.id AND c.status_envio = 'enviado') AS conversao_ads_enviada,
         cal.advogado_id AS advogado_campanha_id
    FROM public.fichas_clientes f
    LEFT JOIN public.crm_atribuicao_leads cal ON cal.ficha_id = f.id
    LEFT JOIN public.advogados adv ON adv.id = f.advogado_id
    LEFT JOIN LATERAL (SELECT d.tipo_caso, d.atualizado_em FROM public.dfu_atendimentos d
                        WHERE d.ficha_id = f.id ORDER BY d.atualizado_em DESC LIMIT 1) da ON true
    LEFT JOIN LATERAL (SELECT c.ficha_id FROM public.fin_contratos c
                        WHERE c.ficha_id = f.id AND NOT c.cancelado AND c.tipo IN ('honorarios', 'exito') LIMIT 1) ct ON true;

CREATE VIEW public.vw_resumo_marketing_advogados WITH (security_invoker = true) AS
  SELECT adv.id AS advogado_id,
         adv.nome AS advogado_nome,
         adv.slug AS advogado_slug,
         adv.cargo AS advogado_cargo,
         count(v.ficha_id) AS total_leads,
         count(v.ficha_id) FILTER (WHERE v.convertido) AS leads_convertidos,
         count(v.ficha_id) FILTER (WHERE NOT v.convertido AND v.ativo) AS leads_em_andamento,
         count(v.ficha_id) FILTER (WHERE v.qualificado) AS leads_qualificados,
         count(v.ficha_id) FILTER (WHERE v.conversao_ads_enviada) AS conversoes_ads_disparadas,
         CASE WHEN count(v.ficha_id) = 0 THEN 0::numeric
              ELSE round(count(v.ficha_id) FILTER (WHERE v.convertido)::numeric / count(v.ficha_id)::numeric * 100, 1) END AS taxa_conversao_pct
    FROM public.advogados adv
    LEFT JOIN public.vw_marketing_leads_advogados v ON v.advogado_id = adv.id
   WHERE adv.ativo IS TRUE AND adv.cargo IN ('socio', 'advogado')
   GROUP BY adv.id, adv.nome, adv.slug, adv.cargo
   ORDER BY adv.nome;

REVOKE ALL ON public.vw_marketing_leads_advogados, public.vw_resumo_marketing_advogados FROM PUBLIC, anon;
GRANT SELECT ON public.vw_marketing_leads_advogados, public.vw_resumo_marketing_advogados TO authenticated, service_role;


-- =====================================================================
-- 6. FORMULÁRIO: link individual (?adv=slug) ou advogado padrão do formulário.
-- crm_form_enviar(sessão, respostas, slug): cópia LITERAL da v14 + a resolução do advogado.
-- A versão de 2 argumentos continua existindo (Edge antiga): repassa sem slug.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb, p_advogado_slug text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  s public.crm_formulario_submissoes%ROWTYPE;
  f public.crm_formularios%ROWTYPE;
  q record;
  regra record;
  r jsonb := CASE WHEN jsonb_typeof(p_respostas) = 'object' THEN p_respostas ELSE '{}'::jsonb END;
  limpas jsonb := '{}'::jsonb;
  v_resp text;
  v_nome text;
  v_tel text;
  v_pontos int := 0;
  v_desq boolean := false;
  v_qualif_regra boolean := false;
  v_status text;
  v_resumo text := '';
  v_ficha uuid;
  v_canal text;
  v_ref text;
  v_event text;
  v_resposta text;
  v_limite int;
  v_adv uuid;  -- v16
BEGIN
  SELECT * INTO s FROM public.crm_formulario_submissoes WHERE sessao_token = p_sessao FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'motivo', 'sessao_invalida'); END IF;
  SELECT * INTO f FROM public.crm_formularios WHERE id = s.formulario_id;
  -- Idempotente: reenviar a mesma sessão devolve o resultado já gravado (sem nova ficha).
  IF s.status_submissao IN ('qualificado', 'desqualificado') THEN
    RETURN jsonb_build_object('ok', true, 'status', s.status_submissao, 'repetido', true, 'ref', s.ref_code,
      'nome', s.nome_lead, 'event_id', s.event_id);
  END IF;
  IF f.status <> 'no_ar' THEN RETURN jsonb_build_object('ok', false, 'motivo', 'formulario_fora_do_ar'); END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(r)) > 30 THEN RETURN jsonb_build_object('ok', false, 'motivo', 'respostas_invalidas'); END IF;

  FOR q IN SELECT * FROM public.crm_formulario_perguntas WHERE formulario_id = f.id ORDER BY ordem LOOP
    v_resp := btrim(coalesce(r->>q.id::text, ''));
    IF jsonb_typeof(r->q.id::text) NOT IN ('string') AND r ? q.id::text THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'respostas_invalidas', 'pergunta', q.ordem);
    END IF;
    IF v_resp = '' THEN
      IF q.obrigatoria OR q.tipo IN ('nome', 'telefone') THEN
        RETURN jsonb_build_object('ok', false, 'motivo', 'resposta_obrigatoria', 'pergunta', q.ordem);
      END IF;
      CONTINUE;
    END IF;
    v_resp := regexp_replace(v_resp, '[\x01-\x09\x0B-\x1F\x7F]', '', 'g');
    IF q.tipo = 'nome' THEN
      v_resp := regexp_replace(v_resp, '\s+', ' ', 'g');
      IF char_length(v_resp) NOT BETWEEN 2 AND 120 OR v_resp !~ '[[:alpha:]]' OR v_resp ~ '[0-9]{3}' THEN
        RETURN jsonb_build_object('ok', false, 'motivo', 'nome_invalido', 'pergunta', q.ordem);
      END IF;
      v_nome := v_resp;
    ELSIF q.tipo = 'telefone' THEN
      v_resp := regexp_replace(v_resp, '[^0-9]', '', 'g');
      IF char_length(v_resp) = 11 THEN v_resp := '55' || v_resp; END IF;
      IF v_resp !~ '^55[1-9][0-9]9[0-9]{8}$' THEN
        RETURN jsonb_build_object('ok', false, 'motivo', 'telefone_invalido', 'pergunta', q.ordem);
      END IF;
      v_tel := v_resp;
    ELSIF q.tipo = 'multipla_escolha' THEN
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(q.opcoes) o WHERE o->>'rotulo' = v_resp) THEN
        RETURN jsonb_build_object('ok', false, 'motivo', 'opcao_invalida', 'pergunta', q.ordem);
      END IF;
      SELECT v_pontos + coalesce((o->>'pontos')::int, 0), v_desq OR coalesce((o->>'desqualifica')::boolean, false)
        INTO v_pontos, v_desq FROM jsonb_array_elements(q.opcoes) o WHERE o->>'rotulo' = v_resp LIMIT 1;
    ELSE
      v_limite := CASE WHEN q.tipo = 'texto_curto' THEN 200 ELSE 3000 END;
      IF char_length(v_resp) > v_limite THEN
        RETURN jsonb_build_object('ok', false, 'motivo', 'resposta_longa', 'pergunta', q.ordem);
      END IF;
      -- LGPD: CPF/CNPJ digitado em texto livre não é gravado.
      v_resp := regexp_replace(v_resp, '[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}', '[documento removido]', 'g');
      v_resp := regexp_replace(v_resp, '[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}', '[documento removido]', 'g');
    END IF;
    limpas := limpas || jsonb_build_object(q.id::text, v_resp);
    IF q.tipo NOT IN ('nome', 'telefone') THEN
      v_resumo := v_resumo || E'\n• ' || q.texto_pergunta || ': ' || v_resp;
    END IF;
  END LOOP;

  -- Qualificação: desqualificar vence; depois "qualificar"; depois pontuação mínima.
  FOR regra IN SELECT rq.*, q2.id AS pid FROM public.crm_formulario_regras_qualificacao rq
                 JOIN public.crm_formulario_perguntas q2 ON q2.id = rq.pergunta_id
                WHERE rq.formulario_id = f.id ORDER BY rq.ordem LOOP
    v_resposta := lower(coalesce(limpas->>regra.pid::text, ''));
    IF (regra.operador = 'igual' AND v_resposta = lower(btrim(regra.valor)))
       OR (regra.operador = 'diferente' AND v_resposta <> lower(btrim(regra.valor)))
       OR (regra.operador = 'contem' AND position(lower(btrim(regra.valor)) IN v_resposta) > 0) THEN
      IF regra.acao = 'desqualificar' THEN v_desq := true; ELSE v_qualif_regra := true; END IF;
    END IF;
  END LOOP;
  v_status := CASE WHEN v_desq THEN 'desqualificado'
                   WHEN v_qualif_regra OR v_pontos >= f.pontuacao_minima THEN 'qualificado'
                   ELSE 'desqualificado' END;
  v_ref := upper(substr(md5(s.id::text || clock_timestamp()::text), 1, 6));
  v_event := 'formlead_' || md5(s.id::text);

  -- v16: link individual (?adv=slug de advogado ou sócio ativo); senão, o advogado padrão do
  -- formulário. Sem rodízio nem conferência de área (pedido do escritório para campanhas).
  IF v_status = 'qualificado' THEN
    IF p_advogado_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(p_advogado_slug) <= 80 THEN
      SELECT a.id INTO v_adv FROM public.advogados a
       WHERE a.slug = p_advogado_slug AND a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio');
    END IF;
    IF v_adv IS NULL AND f.advogado_id IS NOT NULL THEN
      SELECT a.id INTO v_adv FROM public.advogados a
       WHERE a.id = f.advogado_id AND a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio');
    END IF;
  END IF;

  IF v_status = 'qualificado' THEN
    -- Mesmo telefone já virou ficha por formulário nas últimas 24 h: reaproveita (sem duplicar).
    SELECT id INTO v_ficha FROM public.fichas_clientes
     WHERE telefone = v_tel AND origem_cadastro = 'formulario' AND created_at > now() - interval '24 hours'
     ORDER BY created_at DESC LIMIT 1;
    IF v_ficha IS NULL THEN
      IF (SELECT count(*) FROM public.crm_formulario_submissoes x
           WHERE x.formulario_id = f.id AND x.ficha_id IS NOT NULL AND x.atualizado_em > now() - interval '1 hour') >= 60 THEN
        RETURN jsonb_build_object('ok', false, 'motivo', 'limite');
      END IF;
      INSERT INTO public.fichas_clientes (nome_cliente, telefone, area_identificada, prioridade, resumo_fatos,
                                          advogado_id, origem_cadastro, proxima_acao, proxima_acao_em)
      VALUES (v_nome, v_tel, f.area_juridica, 'media',
              left('Lead do formulário "' || f.titulo || '".' || v_resumo, 3000),
              v_adv, 'formulario', 'Fazer o primeiro contato', now())
      RETURNING id INTO v_ficha;
      v_canal := CASE WHEN s.gclid IS NOT NULL THEN 'google_ads'
                      WHEN s.fbclid IS NOT NULL OR s.ctwa_clid IS NOT NULL
                           OR lower(coalesce(s.utm_source, '')) IN ('facebook', 'instagram', 'fb', 'ig', 'meta') THEN 'meta_ads'
                      ELSE 'formulario' END;
      INSERT INTO public.crm_atribuicao_leads AS a (ficha_id, canal, ctwa_clid, gclid, fbclid, utm_source, utm_medium,
                                                    utm_campaign, utm_content, ref_code)
      VALUES (v_ficha, v_canal, s.ctwa_clid, s.gclid, s.fbclid, s.utm_source, s.utm_medium, s.utm_campaign, s.utm_content, v_ref)
      ON CONFLICT (ficha_id) DO UPDATE SET canal = EXCLUDED.canal, ctwa_clid = EXCLUDED.ctwa_clid, gclid = EXCLUDED.gclid,
        fbclid = EXCLUDED.fbclid, utm_source = EXCLUDED.utm_source, utm_medium = EXCLUDED.utm_medium,
        utm_campaign = EXCLUDED.utm_campaign, utm_content = EXCLUDED.utm_content, ref_code = EXCLUDED.ref_code
      WHERE a.canal IN ('organico', 'manual', 'formulario');
      UPDATE public.crm_atribuicao_leads SET advogado_id = v_adv WHERE ficha_id = v_ficha AND v_adv IS NOT NULL;  -- v16
    END IF;
  END IF;

  UPDATE public.crm_formulario_submissoes SET status_submissao = v_status, respostas = limpas, nome_lead = v_nome,
         telefone_lead = v_tel, ficha_id = v_ficha, ref_code = v_ref, event_id = v_event, atualizado_em = now()
   WHERE id = s.id;

  RETURN jsonb_build_object(
    'ok', true, 'status', v_status, 'repetido', false, 'ref', v_ref, 'nome', v_nome, 'event_id', v_event,
    'formulario_id', f.id, 'slug', f.slug, 'criado_em', now(),
    'redirecionar', (v_status = 'qualificado' OR NOT f.redirecionar_whatsapp_apenas_qualificados),
    'whatsapp_destino', f.whatsapp_destino, 'mensagem_whatsapp', f.mensagem_whatsapp_template,
    'mensagem', CASE WHEN v_status = 'qualificado' THEN f.mensagem_sucesso ELSE f.mensagem_desqualificado END,
    'capi', CASE WHEN v_status <> 'qualificado' THEN NULL ELSE jsonb_build_object(
              'pixel_id', CASE WHEN f.usar_pixel_global THEN (SELECT i.meta_pixel_id FROM public.crm_integracoes_ads i WHERE i.meta_ativo)
                               ELSE f.meta_pixel_id END,
              'escopo_token', CASE WHEN f.usar_pixel_global THEN 'global' ELSE f.id::text END,
              'test_event_code', f.meta_test_event_code, 'fbclid', s.fbclid, 'criado_em', s.criado_em) END,
    'sheets_url', CASE WHEN v_status = 'qualificado' AND f.google_sheets_ativo THEN f.google_sheets_webhook_url END,
    'utm', jsonb_build_object('source', s.utm_source, 'medium', s.utm_medium, 'campaign', s.utm_campaign, 'content', s.utm_content),
    'telefone', CASE WHEN v_status = 'qualificado' THEN v_tel END);
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb)
RETURNS jsonb LANGUAGE sql SET search_path = '' AS $$
  SELECT public.crm_form_enviar(p_sessao, p_respostas, NULL::text);
$$;
REVOKE ALL ON FUNCTION public.crm_form_enviar(text, jsonb), public.crm_form_enviar(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_form_enviar(text, jsonb), public.crm_form_enviar(text, jsonb, text) TO service_role;


-- =====================================================================
-- 7. BOT: atendimento novo cai na ficha já aberta para o telefone (formulário ou cadastro no
-- CRM, 7 dias) e no advogado dela. Fichas de conta de desenvolvedor nunca são ligadas.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_atendimento_liga_formulario()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_ficha uuid; v_adv uuid;
BEGIN
  IF NEW.ficha_id IS NULL THEN
    BEGIN
      SELECT f.id, f.advogado_id INTO v_ficha, v_adv FROM public.fichas_clientes f
        LEFT JOIN public.advogados r ON r.id = f.advogado_id
       WHERE f.telefone = NEW.telefone AND f.origem_cadastro IN ('formulario', 'manual_crm')
         AND f.created_at > now() - interval '7 days'
         AND f.etapa_funil NOT IN ('encerrado', 'perdido')
         AND (f.advogado_id IS NULL OR r.cargo IN ('advogado', 'socio', 'estagiario'))
         AND NOT EXISTS (SELECT 1 FROM public.dfu_atendimentos a WHERE a.ficha_id = f.id)
       ORDER BY f.created_at DESC LIMIT 1;
      IF v_ficha IS NOT NULL THEN
        NEW.ficha_id := v_ficha;
        NEW.advogado_id := coalesce(NEW.advogado_id, v_adv);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'crm_atendimento_liga_formulario falhou (SQLSTATE %)', SQLSTATE;
    END;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_atendimento_liga_formulario() FROM PUBLIC, anon, authenticated;

-- dfu_ofertar: cópia LITERAL da v15 + o advogado fixo da campanha/cadastro.
CREATE OR REPLACE FUNCTION public.dfu_ofertar(p_telefone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.dfu_atendimentos%ROWTYPE; v_advogado uuid; v_slots jsonb; v_texto text; v_fixo uuid;
BEGIN
 SELECT * INTO a FROM public.dfu_atendimentos WHERE telefone=p_telefone FOR UPDATE;
 IF NOT FOUND OR a.bloqueado OR a.area IS NULL THEN
   RETURN jsonb_build_object('ok',false,'motivo','sem_area');
 END IF;
 -- v16: lead de campanha individual ou cadastrado pelo advogado no CRM: só a agenda desse
 -- advogado, se ele atende a área (o dfu_confirmar exige). Senão, o rodízio de sempre.
 SELECT al.advogado_id INTO v_fixo FROM public.crm_atribuicao_leads al
   JOIN public.fichas_clientes fc ON fc.id=al.ficha_id
   JOIN public.advogados x ON x.id=al.advogado_id
  WHERE al.ficha_id=a.ficha_id AND fc.origem_cadastro IN ('formulario','manual_crm')
    AND x.ativo IS TRUE AND x.cargo IN ('advogado','socio') AND a.area=ANY(x.areas_atuacao);
 WITH candidatos AS (
   SELECT DISTINCT ON (adv.id,disp.dia_semana) adv.id, adv.ultima_atribuicao, disp.dia_semana,disp.hora_inicio,
     disp.hora_fim,disp.duracao_reuniao_min,disp.max_reunioes_dia
   FROM public.advogados adv JOIN public.disponibilidade_advogados disp ON disp.advogado_id=adv.id
   WHERE adv.ativo IS TRUE AND adv.cargo IN ('advogado','socio')
     AND a.area=ANY(adv.areas_atuacao) AND disp.ativo IS TRUE
     AND disp.duracao_reuniao_min BETWEEN 10 AND 480
     AND (v_fixo IS NULL OR adv.id=v_fixo)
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
REVOKE ALL ON FUNCTION public.dfu_ofertar(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dfu_ofertar(text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
