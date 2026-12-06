-- Dias & Fernandes | CRM v21 — Hardening de segurança (auditoria AppSec v18–v20) | 2026-12-06
--
-- PRÉ-REQUISITO: v20. Incremental e REAPLICÁVEL (só CREATE OR REPLACE FUNCTION; não mexe em dados,
-- tabelas, políticas nem GRANTs de tabela). Nenhuma função SECURITY DEFINER nova.
-- Redefine funções da v18, v19 e v20: SE A v18, A v19 OU A v20 FOREM REAPLICADAS, REAPLIQUE A v21 DEPOIS.
--
-- ACHADOS CORRIGIDOS
--   1. Kanban: escrita com regra de leitura (escalonamento horizontal).
--      crm_kanban_mover_card, crm_kanban_tarefa_atualizar e crm_kanban_checklist_salvar autorizavam a
--      ESCRITA pela regra de VISIBILIDADE. Com isso:
--        * o titular da área movia ficha SEM RESPONSÁVEL (o RLS só lhe dá SELECT nela), inclusive para
--          "Perdido" ou "Cliente ativo", o que dispara a conversão de anúncio (crm_conversao_na_etapa),
--          sem passar por crm_ficha_assumir;
--        * quem via uma tarefa só porque a ficha ligada lhe é visível alterava, movia e mexia no
--          checklist de uma tarefa de outra carteira.
--      Agora a escrita exige crm_kanban_pode_editar: ficha com responsável e pode_acessar_ficha (a mesma
--      regra da política de UPDATE de fichas_clientes); tarefa pelo responsável (ou sem responsável:
--      quem criou / titular da área), sem o atalho da ficha ligada. Desenvolvedor: só as próprias de
--      teste. A LEITURA e os comentários (append-only) continuam pela visibilidade da v20.
--   2. Kanban: texto livre aceitava CPF sem pontuação ("52998224725") e CPF/CNPJ com espaços.
--      crm_kanban_texto passa a recusar também CPF/CNPJ com dígitos verificadores válidos, com ou sem
--      pontuação (mesma regra de contemDocumentoPessoal no CRM). Número CNJ (20 dígitos) continua aceito.
--   3. LGPD (marketing_digital): a qualificação (qualificacao_dados), que o marketing lê pela jornada,
--      só removia CPF/CNPJ no formato com pontos. crm_qualificacao_normalizar e as respostas de texto do
--      formulário (crm_form_enviar) passam a remover também o documento válido escrito com espaço,
--      barra ou sem pontuação (crm_remover_documento).
--   4. Forja de prioridade (defesa em profundidade): a Edge já recusa os campos do diagnóstico em
--      "qualificacao"; agora o banco também descarta essas chaves (e prioridade/classificação) de
--      p_qualificacao em crm_form_enviar. O diagnóstico só vem das respostas das perguntas.
--
-- NÃO MUDA: pode_acessar_ficha, políticas/GRANTs, crm_fichas_lead, crm_fichas_qualificacao, dfu_*,
-- views, crm_kanban_comercial, crm_kanban_tarefa_criar, crm_kanban_comentario_criar.
BEGIN;

DO $crm21_preflight$
BEGIN
  IF to_regprocedure('public.crm_kanban_mover_card(text, uuid, text, text)') IS NULL
     OR to_regprocedure('public.crm_diagnostico_classificar(jsonb)') IS NULL
     OR to_regprocedure('public.crm_form_enviar(text, jsonb, text, jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique a v20 (20261205_v20_kanban_projuris.sql) antes.';
  END IF;
END $crm21_preflight$;


-- =====================================================================
-- 1. CPF/CNPJ em texto livre (funções puras, SECURITY INVOKER)
-- =====================================================================
-- Dígitos verificadores de CPF (11) e CNPJ (14). Sequência repetida (000...) não vale.
CREATE OR REPLACE FUNCTION public.crm_documento_valido(p_digitos text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  d text := coalesce(p_digitos, '');
  s integer;
  r integer;
  i integer;
  p1 integer[] := ARRAY[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  p2 integer[] := ARRAY[6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
BEGIN
  IF d !~ '^[0-9]+$' OR d ~ '^(.)\1*$' THEN RETURN false; END IF;
  IF char_length(d) = 11 THEN
    s := 0;
    FOR i IN 1..9 LOOP s := s + substr(d, i, 1)::int * (11 - i); END LOOP;
    r := (s * 10) % 11;
    IF r = 10 THEN r := 0; END IF;
    IF r <> substr(d, 10, 1)::int THEN RETURN false; END IF;
    s := 0;
    FOR i IN 1..10 LOOP s := s + substr(d, i, 1)::int * (12 - i); END LOOP;
    r := (s * 10) % 11;
    IF r = 10 THEN r := 0; END IF;
    RETURN r = substr(d, 11, 1)::int;
  ELSIF char_length(d) = 14 THEN
    s := 0;
    FOR i IN 1..12 LOOP s := s + substr(d, i, 1)::int * p1[i]; END LOOP;
    r := CASE WHEN s % 11 < 2 THEN 0 ELSE 11 - s % 11 END;
    IF r <> substr(d, 13, 1)::int THEN RETURN false; END IF;
    s := 0;
    FOR i IN 1..13 LOOP s := s + substr(d, i, 1)::int * p2[i]; END LOOP;
    r := CASE WHEN s % 11 < 2 THEN 0 ELSE 11 - s % 11 END;
    RETURN r = substr(d, 14, 1)::int;
  END IF;
  RETURN false;
END;
$$;

-- Trechos de dígitos com separadores (espaço, ponto, barra, hífen): o documento é válido?
-- Como contemDocumentoPessoal (src/lib/leads.ts). Processo CNJ (20 dígitos) e telefone não casam.
CREATE OR REPLACE FUNCTION public.crm_documento_no_texto(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM regexp_matches(coalesce(p, ''), '([0-9][0-9 ./-]{9,22}[0-9])', 'g') m
                  WHERE public.crm_documento_valido(regexp_replace(m[1], '[^0-9]', '', 'g')));
$$;

-- Remove CPF/CNPJ de texto livre: os formatos com pontuação de sempre + documento válido escrito de
-- qualquer jeito (com espaço, barra ou sem pontuação).
CREATE OR REPLACE FUNCTION public.crm_remover_documento(p text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v text := p;
  m text;
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  v := regexp_replace(v, '[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}', '[documento removido]', 'g');
  v := regexp_replace(v, '[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}', '[documento removido]', 'g');
  FOR m IN SELECT DISTINCT x[1] FROM regexp_matches(v, '([0-9][0-9 ./-]{9,22}[0-9])', 'g') x LOOP
    IF public.crm_documento_valido(regexp_replace(m, '[^0-9]', '', 'g')) THEN
      v := replace(v, m, '[documento removido]');
    END IF;
  END LOOP;
  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_documento_valido(text), public.crm_documento_no_texto(text),
  public.crm_remover_documento(text) FROM PUBLIC, anon;
-- crm_qualificacao_normalizar (que chama estas) já é executável por authenticated (v19).
GRANT EXECUTE ON FUNCTION public.crm_documento_valido(text), public.crm_documento_no_texto(text),
  public.crm_remover_documento(text) TO authenticated, service_role;


-- =====================================================================
-- 2. QUALIFICAÇÃO: cópia LITERAL da v19, só com crm_remover_documento nos campos de texto
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_qualificacao_normalizar(p jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  k text;
  v text;
  c text;
  d text;
  o jsonb := '{}'::jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RETURN '{}'::jsonb; END IF;
  FOR k, v IN SELECT e.key, CASE jsonb_typeof(e.value) WHEN 'string' THEN e.value #>> '{}' WHEN 'number' THEN e.value::text END
                FROM jsonb_each(p) e LOOP
    CONTINUE WHEN v IS NULL;
    v := btrim(regexp_replace(regexp_replace(left(v, 500), '[\x01-\x1F\x7F<>]', ' ', 'g'), '\s+', ' ', 'g'));
    CONTINUE WHEN v = '';
    c := translate(lower(v), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc');
    d := regexp_replace(v, '[^0-9]', '', 'g');
    IF k = 'idade' THEN
      IF v ~ '^[0-9]{1,3}$' AND v::int BETWEEN 14 AND 120 THEN o := o || jsonb_build_object(k, v::int); END IF;
    ELSIF k = 'eh_responsavel' THEN
      v := CASE WHEN c ~ 'interesse' THEN 'sem_interesse' WHEN c ~ '^nao' THEN 'nao' WHEN c ~ '^(sim|sou)' THEN 'sim' END;
      IF v IS NOT NULL THEN o := o || jsonb_build_object(k, v); END IF;
    ELSIF k = 'conhecimento_previo' THEN
      v := CASE WHEN c ~ 'especialista' THEN 'falar_especialista' WHEN c ~ '^nao' THEN 'nao_sabia' WHEN c ~ '^(sim|ja)' THEN 'ja_sabia' END;
      IF v IS NOT NULL THEN o := o || jsonb_build_object(k, v); END IF;
    ELSIF k = 'interesse_analise' THEN
      v := CASE WHEN c ~ '^(agora[ _]nao|nao)' THEN 'agora_nao' WHEN c ~ '^(sim|quero)' THEN 'sim' END;
      IF v IS NOT NULL THEN o := o || jsonb_build_object(k, v); END IF;
    ELSIF k = 'melhor_horario' THEN
      v := CASE WHEN c ~ '^manha' THEN 'manha' WHEN c ~ '^tarde' THEN 'tarde' WHEN c ~ '^agora' THEN 'agora' END;
      IF v IS NOT NULL THEN o := o || jsonb_build_object(k, v); END IF;
    ELSIF k = 'telefone_responsavel_terceiro' THEN
      IF char_length(d) IN (10, 11) THEN d := '55' || d; END IF;
      IF d ~ '^55[1-9][0-9]9?[0-9]{8}$' THEN o := o || jsonb_build_object(k, d); END IF;
    ELSIF k = 'numero_processo' THEN
      -- Número CNJ (20 dígitos), formatado: NNNNNNN-DD.AAAA.J.TR.OOOO. Fora disso, descarta.
      IF char_length(d) = 20 THEN
        o := o || jsonb_build_object(k, substr(d, 1, 7) || '-' || substr(d, 8, 2) || '.' || substr(d, 10, 4) || '.'
                                        || substr(d, 14, 1) || '.' || substr(d, 15, 2) || '.' || substr(d, 17, 4));
      END IF;
    ELSIF k = 'data_distribuicao' THEN
      IF v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR v ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' THEN o := o || jsonb_build_object(k, v); END IF;
    ELSIF k = 'valor_causa' THEN
      IF v ~ '^(R\$ ?)?[0-9][0-9., ]*$' AND char_length(v) <= 30 THEN o := o || jsonb_build_object(k, v); END IF;
    ELSIF k IN ('razao_social', 'cidade', 'nome_responsavel_terceiro', 'tribunal', 'exequente', 'situacao_citacao') THEN
      -- LGPD: CPF/CNPJ não entram (a Receita põe o CPF do titular na razão social de MEI).
      v := public.crm_remover_documento(v);  -- v21: também CPF/CNPJ válido com espaço, barra ou sem pontuação
      o := o || jsonb_build_object(k, left(v, 150));
    ELSIF k IN ('tipo_divida', 'valor_divida', 'regime_tributario', 'situacao_divida', 'maior_problema',
                'resultado_buscado', 'decisor_financeiro', 'prazo_resolucao') THEN  -- v19: lista fechada de códigos
      v := public.crm_diagnostico_codigo(k, v);
      IF v IS NOT NULL THEN o := o || jsonb_build_object(k, v); END IF;
    END IF;
  END LOOP;
  RETURN o || public.crm_diagnostico_classificar(o);  -- v19
END;
$$;


-- =====================================================================
-- 3. FORMULÁRIO: crm_form_enviar (4 argumentos) = cópia LITERAL da v18 com 2 trocas:
--    respostas de texto passam por crm_remover_documento; p_qualificacao perde as chaves do diagnóstico.
--    As versões de 2 e 3 argumentos (wrappers da v14/v18) chamam esta e não mudam.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb, p_advogado_slug text, p_qualificacao jsonb)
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
  v_qualif jsonb := '{}'::jsonb;  -- v18: respostas das perguntas com "salvar como"
  v_q jsonb;  -- v18
  v_nova boolean := false;  -- v18
  v_whats text;  -- v18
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
      v_resp := public.crm_remover_documento(v_resp);  -- v21
    END IF;
    limpas := limpas || jsonb_build_object(q.id::text, v_resp);
    IF q.campo IS NOT NULL THEN v_qualif := v_qualif || jsonb_build_object(q.campo, v_resp); END IF;  -- v18
    IF q.tipo NOT IN ('nome', 'telefone') AND q.campo IS NULL THEN  -- v18: campos vão no bloco de qualificação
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
  -- v18: qualificação estruturada (as respostas do formulário vencem os parâmetros do link).
  v_q := public.crm_qualificacao_normalizar(
           CASE WHEN jsonb_typeof(p_qualificacao) = 'object'
                -- v21: o diagnóstico (e a prioridade dele) só vem das respostas, nunca do link/corpo.
                THEN p_qualificacao - ARRAY['tipo_divida', 'valor_divida', 'regime_tributario', 'situacao_divida', 'maior_problema',
               'resultado_buscado', 'decisor_financeiro', 'prazo_resolucao', 'prioridade_diagnostico', 'classificacao_diagnostico']
                ELSE '{}'::jsonb END || v_qualif);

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
                                          advogado_id, origem_cadastro, proxima_acao, proxima_acao_em,
                                          qualificacao_dados)  -- v18 (o gatilho deriva status, idade e horário)
      VALUES (v_nome, v_tel, f.area_juridica, 'media',
              left('Lead do formulário "' || f.titulo || '".' || v_resumo || public.crm_qualificacao_resumo(v_q), 3000),
              v_adv, 'formulario', 'Fazer o primeiro contato', now(),
              v_q)
      RETURNING id INTO v_ficha;
      v_nova := true;  -- v18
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
    ELSIF v_q <> '{}'::jsonb THEN
      -- v18: o mesmo lead respondeu de novo em 24 h: soma a qualificação na ficha já aberta.
      UPDATE public.fichas_clientes SET qualificacao_dados = qualificacao_dados || v_q WHERE id = v_ficha;
    END IF;
  END IF;

  -- v18: aviso ao advogado responsável (só ficha nova): WhatsApp de "Disponibilidade & notificações"
  -- (advogado_preferencias) ou, na falta, advogados.telefone_whatsapp.
  IF v_nova AND v_adv IS NOT NULL THEN
    SELECT coalesce(pr.whatsapp_notificacao, a.telefone_whatsapp) INTO v_whats
      FROM public.advogados a LEFT JOIN public.advogado_preferencias pr ON pr.advogado_id = a.id
     WHERE a.id = v_adv;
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
    'telefone', CASE WHEN v_status = 'qualificado' THEN v_tel END,
    -- v18
    'status_qualificacao', CASE WHEN v_status = 'qualificado' THEN public.crm_qualificacao_status(v_q) END,
    'notificar', CASE WHEN v_whats IS NOT NULL THEN jsonb_build_object(
                   'ficha_id', v_ficha, 'whatsapp', v_whats, 'area', f.area_juridica, 'formulario', f.titulo,
                   'qualificacao', v_q, 'status_qualificacao', public.crm_qualificacao_status(v_q),
                   'canal', v_canal, 'campanha', s.utm_campaign, 'fonte', s.utm_source) END);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_form_enviar(text, jsonb, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_form_enviar(text, jsonb, text, jsonb) TO service_role;


-- =====================================================================
-- 4. KANBAN
-- =====================================================================
-- Quem EDITA o card (mover, alterar, checklist). Mais estrito que a leitura (crm_kanban_pode_ver /
-- crm_kanban_tarefa_visivel): ver a ficha sem responsável da área, ou ver a tarefa só porque a ficha
-- ligada é visível, não dá direito de alterá-la. Só as RPCs abaixo chamam (sem EXECUTE para a API).
CREATE OR REPLACE FUNCTION public.crm_kanban_pode_editar(p_tipo text, p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN c.cargo IS NULL OR c.cargo NOT IN ('socio', 'advogado', 'estagiario', 'desenvolvedor') THEN false
    -- Ficha: a mesma regra da política de UPDATE de fichas_clientes (pode_acessar_ficha do responsável).
    WHEN p_tipo = 'ficha' THEN EXISTS (
           SELECT 1 FROM public.fichas_clientes f
            WHERE f.id = p_id AND f.advogado_id IS NOT NULL AND public.pode_acessar_ficha(f.advogado_id))
    WHEN p_tipo = 'tarefa' THEN EXISTS (
           SELECT 1 FROM public.crm_kanban_tarefas t
            WHERE t.id = p_id AND CASE
              WHEN c.cargo = 'desenvolvedor' THEN t.is_teste AND (t.advogado_id = c.eu OR t.criado_por = c.eu)
              ELSE NOT t.is_teste AND (
                   (t.advogado_id IS NOT NULL AND public.pode_acessar_ficha(t.advogado_id))
                   OR (t.advogado_id IS NULL AND (t.criado_por = c.eu OR public.crm_titular_da_area(t.area_juridica))))
            END)
    ELSE false END
  FROM (SELECT public.crm_cargo_atual() AS cargo, public.advogado_atual_id() AS eu) c;
$$;
REVOKE ALL ON FUNCTION public.crm_kanban_pode_editar(text, uuid) FROM PUBLIC, anon, authenticated;

-- Texto livre: cópia LITERAL da v20 + CPF/CNPJ válido sem pontuação.
CREATE OR REPLACE FUNCTION public.crm_kanban_texto(p_valor text, p_rotulo text, p_min integer, p_max integer, p_multilinha boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v text;
BEGIN
  v := regexp_replace(coalesce(p_valor, ''), '[\x01-\x09\x0B-\x1F\x7F]', ' ', 'g');
  v := CASE WHEN p_multilinha THEN btrim(regexp_replace(v, '[ ]{2,}', ' ', 'g')) ELSE btrim(regexp_replace(v, '\s+', ' ', 'g')) END;
  IF char_length(v) < p_min OR char_length(v) > p_max THEN
    RAISE EXCEPTION '%: de % a % caracteres.', p_rotulo, p_min, p_max USING ERRCODE = '22023', HINT = 'crm_kanban_texto_invalido';
  END IF;
  IF v ~ '(^|[^0-9])[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}([^0-9]|$)'
     OR v ~ '(^|[^0-9])[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}([^0-9]|$)'
     OR public.crm_documento_no_texto(v) THEN  -- v21: CPF/CNPJ válido sem pontuação ou com espaços
    RAISE EXCEPTION 'Não registre CPF/CNPJ em texto livre (LGPD).' USING ERRCODE = '23514', HINT = 'crm_dado_pessoal';
  END IF;
  RETURN nullif(v, '');
END;
$$;
REVOKE ALL ON FUNCTION public.crm_kanban_texto(text, text, integer, integer, boolean) FROM PUBLIC, anon, authenticated;

-- RPCs: cópias LITERAIS da v20 + conferência de quem edita depois da de quem vê.
CREATE OR REPLACE FUNCTION public.crm_kanban_mover_card(p_entidade_tipo text, p_entidade_id uuid, p_coluna_destino text,
  p_motivo_perda text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.crm_kanban_exigir_operador();
  v_nome text;
  v_origem text;
  v_destino text := btrim(coalesce(p_coluna_destino, ''));
  t public.crm_kanban_tarefas%ROWTYPE;
BEGIN
  IF p_entidade_tipo NOT IN ('ficha', 'tarefa') OR public.crm_kanban_rotulo_coluna(p_entidade_tipo, v_destino) IS NULL THEN
    RAISE EXCEPTION 'Coluna de destino inválida.' USING ERRCODE = '22023', HINT = 'crm_kanban_coluna_invalida';
  END IF;
  SELECT nome INTO v_nome FROM public.advogados WHERE id = v_eu;

  IF p_entidade_tipo = 'ficha' THEN
    SELECT etapa_funil INTO v_origem FROM public.fichas_clientes WHERE id = p_entidade_id FOR UPDATE;
    IF NOT FOUND OR NOT public.crm_pode_acessar_ficha_id(p_entidade_id) THEN
      RAISE EXCEPTION 'Card não encontrado ou sem permissão.' USING ERRCODE = '42501', HINT = 'crm_kanban_sem_acesso';
    END IF;
    IF NOT public.crm_kanban_pode_editar('ficha', p_entidade_id) THEN  -- v21
      RAISE EXCEPTION 'Ficha sem responsável: assuma a ficha na fila antes de movê-la.' USING ERRCODE = '42501', HINT = 'crm_kanban_assumir_antes';
    END IF;
    IF v_origem = v_destino THEN RETURN jsonb_build_object('ok', true, 'mudou', false); END IF;
    IF v_destino = 'perdido' AND coalesce(p_motivo_perda, '') NOT IN
       ('preco', 'ja_tem_advogado', 'resolveu_sozinho', 'divida_pequena', 'sem_urgencia', 'nao_respondeu', 'desconfianca') THEN
      RAISE EXCEPTION 'Informe o motivo de perda.' USING ERRCODE = '23514', HINT = 'crm_kanban_motivo_perda';
    END IF;
    UPDATE public.fichas_clientes SET
      etapa_funil = v_destino,
      motivo_perda = CASE WHEN v_destino = 'perdido' THEN p_motivo_perda END,
      proxima_acao = CASE WHEN v_destino NOT IN ('encerrado', 'perdido')
                          THEN coalesce(proxima_acao, 'Dar andamento ao lead (movido no Kanban)') ELSE proxima_acao END,
      proxima_acao_em = CASE WHEN v_destino NOT IN ('encerrado', 'perdido') THEN coalesce(proxima_acao_em, now()) ELSE proxima_acao_em END
    WHERE id = p_entidade_id;
  ELSE
    SELECT * INTO t FROM public.crm_kanban_tarefas WHERE id = p_entidade_id FOR UPDATE;
    IF NOT FOUND OR NOT public.crm_kanban_tarefa_visivel(t.advogado_id, t.ficha_id, t.area_juridica, t.criado_por, t.is_teste) THEN
      RAISE EXCEPTION 'Card não encontrado ou sem permissão.' USING ERRCODE = '42501', HINT = 'crm_kanban_sem_acesso';
    END IF;
    IF NOT public.crm_kanban_pode_editar('tarefa', p_entidade_id) THEN  -- v21
      RAISE EXCEPTION 'Só a equipe responsável altera esta tarefa.' USING ERRCODE = '42501', HINT = 'crm_kanban_somente_responsavel';
    END IF;
    v_origem := t.coluna;
    IF v_origem = v_destino THEN RETURN jsonb_build_object('ok', true, 'mudou', false); END IF;
    UPDATE public.crm_kanban_tarefas SET coluna = v_destino,
      posicao = coalesce((SELECT max(x.posicao) FROM public.crm_kanban_tarefas x WHERE x.coluna = v_destino), 0) + 1
    WHERE id = p_entidade_id;
  END IF;

  INSERT INTO public.crm_kanban_comentarios (entidade_tipo, entidade_id, autor_id, tipo, texto, coluna_origem, coluna_destino)
  VALUES (p_entidade_tipo, p_entidade_id, v_eu, 'movimentacao',
          left(coalesce(v_nome, 'Alguém') || ' moveu de "' || coalesce(public.crm_kanban_rotulo_coluna(p_entidade_tipo, v_origem), v_origem)
               || '" para "' || public.crm_kanban_rotulo_coluna(p_entidade_tipo, v_destino) || '".', 2000),
          v_origem, v_destino);
  RETURN jsonb_build_object('ok', true, 'mudou', true, 'origem', v_origem, 'destino', v_destino);
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_kanban_tarefa_atualizar(p_id uuid, p_dados jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.crm_kanban_exigir_operador();
  t public.crm_kanban_tarefas%ROWTYPE;
  n public.crm_kanban_tarefas%ROWTYPE;
  v_mudou text[] := '{}';
  v_nome text;
BEGIN
  IF p_dados IS NULL OR jsonb_typeof(p_dados) <> 'object' OR p_dados - ARRAY['titulo', 'descricao', 'area_juridica', 'prioridade',
       'prazo_fatal', 'numero_processo', 'ficha_id', 'advogado_id'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Campo não permitido.' USING ERRCODE = '22023', HINT = 'crm_kanban_campo_invalido';
  END IF;
  SELECT * INTO t FROM public.crm_kanban_tarefas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.crm_kanban_tarefa_visivel(t.advogado_id, t.ficha_id, t.area_juridica, t.criado_por, t.is_teste) THEN
    RAISE EXCEPTION 'Card não encontrado ou sem permissão.' USING ERRCODE = '42501', HINT = 'crm_kanban_sem_acesso';
  END IF;
  IF NOT public.crm_kanban_pode_editar('tarefa', p_id) THEN  -- v21
    RAISE EXCEPTION 'Só a equipe responsável altera esta tarefa.' USING ERRCODE = '42501', HINT = 'crm_kanban_somente_responsavel';
  END IF;
  n := t;
  IF p_dados ? 'titulo' THEN n.titulo := public.crm_kanban_texto(p_dados ->> 'titulo', 'Título', 2, 200); END IF;
  IF p_dados ? 'descricao' THEN n.descricao := public.crm_kanban_texto(p_dados ->> 'descricao', 'Descrição', 0, 2000, true); END IF;
  IF p_dados ? 'area_juridica' THEN n.area_juridica := p_dados ->> 'area_juridica'; END IF;
  IF p_dados ? 'prioridade' THEN n.prioridade := p_dados ->> 'prioridade'; END IF;
  IF p_dados ? 'prazo_fatal' THEN n.prazo_fatal := (p_dados ->> 'prazo_fatal')::timestamptz; END IF;
  IF p_dados ? 'numero_processo' THEN n.numero_processo := public.crm_kanban_processo(p_dados ->> 'numero_processo'); END IF;
  IF p_dados ? 'ficha_id' THEN
    n.ficha_id := (p_dados ->> 'ficha_id')::uuid;
    IF n.ficha_id IS NOT NULL AND n.ficha_id IS DISTINCT FROM t.ficha_id AND NOT public.crm_pode_acessar_ficha_id(n.ficha_id) THEN
      RAISE EXCEPTION 'Ficha não encontrada ou sem permissão.' USING ERRCODE = '42501', HINT = 'crm_kanban_ficha_invalida';
    END IF;
  END IF;
  IF p_dados ? 'advogado_id' THEN
    n.advogado_id := (p_dados ->> 'advogado_id')::uuid;
    IF n.advogado_id IS DISTINCT FROM t.advogado_id THEN PERFORM public.crm_kanban_validar_responsavel(v_eu, n.advogado_id); END IF;
  END IF;

  IF n.titulo IS DISTINCT FROM t.titulo THEN v_mudou := array_append(v_mudou, 'título'); END IF;
  IF n.descricao IS DISTINCT FROM t.descricao THEN v_mudou := array_append(v_mudou, 'descrição'); END IF;
  IF n.area_juridica IS DISTINCT FROM t.area_juridica THEN v_mudou := array_append(v_mudou, 'área'); END IF;
  IF n.prioridade IS DISTINCT FROM t.prioridade THEN v_mudou := array_append(v_mudou, 'prioridade'); END IF;
  IF n.prazo_fatal IS DISTINCT FROM t.prazo_fatal THEN v_mudou := array_append(v_mudou, 'prazo fatal'); END IF;
  IF n.numero_processo IS DISTINCT FROM t.numero_processo THEN v_mudou := array_append(v_mudou, 'processo'); END IF;
  IF n.ficha_id IS DISTINCT FROM t.ficha_id THEN v_mudou := array_append(v_mudou, 'ficha'); END IF;
  IF n.advogado_id IS DISTINCT FROM t.advogado_id THEN v_mudou := array_append(v_mudou, 'responsável'); END IF;
  IF cardinality(v_mudou) = 0 THEN RETURN p_id; END IF;

  UPDATE public.crm_kanban_tarefas SET titulo = n.titulo, descricao = n.descricao, area_juridica = n.area_juridica,
    prioridade = n.prioridade, prazo_fatal = n.prazo_fatal, numero_processo = n.numero_processo,
    ficha_id = n.ficha_id, advogado_id = n.advogado_id
  WHERE id = p_id;

  SELECT nome INTO v_nome FROM public.advogados WHERE id = v_eu;
  INSERT INTO public.crm_kanban_comentarios (entidade_tipo, entidade_id, autor_id, tipo, texto)
  VALUES ('tarefa', p_id, v_eu, 'movimentacao', coalesce(v_nome, 'Alguém') || ' alterou: ' || array_to_string(v_mudou, ', ') || '.');
  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_kanban_checklist_salvar(p_entidade_tipo text, p_entidade_id uuid, p_item_id uuid DEFAULT NULL,
  p_titulo text DEFAULT NULL, p_concluido boolean DEFAULT NULL, p_excluir boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.crm_kanban_exigir_operador();
  c public.crm_kanban_checklists%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_entidade_tipo NOT IN ('ficha', 'tarefa') OR NOT public.crm_kanban_pode_ver(p_entidade_tipo, p_entidade_id) THEN
    RAISE EXCEPTION 'Card não encontrado ou sem permissão.' USING ERRCODE = '42501', HINT = 'crm_kanban_sem_acesso';
  END IF;
  IF NOT public.crm_kanban_pode_editar(p_entidade_tipo, p_entidade_id) THEN  -- v21
    IF p_entidade_tipo = 'ficha' THEN
      RAISE EXCEPTION 'Ficha sem responsável: assuma a ficha na fila antes de mexer no checklist.' USING ERRCODE = '42501', HINT = 'crm_kanban_assumir_antes';
    END IF;
    RAISE EXCEPTION 'Só a equipe responsável altera esta tarefa.' USING ERRCODE = '42501', HINT = 'crm_kanban_somente_responsavel';
  END IF;
  IF p_item_id IS NULL THEN
    IF (SELECT count(*) FROM public.crm_kanban_checklists WHERE entidade_tipo = p_entidade_tipo AND entidade_id = p_entidade_id) >= 100 THEN
      RAISE EXCEPTION 'Limite de 100 itens por card.' USING ERRCODE = '54000', HINT = 'crm_kanban_limite';
    END IF;
    INSERT INTO public.crm_kanban_checklists (entidade_tipo, entidade_id, titulo, concluido, ordem, criado_por, concluido_por, concluido_em)
    VALUES (p_entidade_tipo, p_entidade_id, public.crm_kanban_texto(p_titulo, 'Item', 1, 200), coalesce(p_concluido, false),
            coalesce((SELECT max(x.ordem) FROM public.crm_kanban_checklists x WHERE x.entidade_tipo = p_entidade_tipo AND x.entidade_id = p_entidade_id), 0) + 1,
            v_eu, CASE WHEN p_concluido THEN v_eu END, CASE WHEN p_concluido THEN now() END)
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  SELECT * INTO c FROM public.crm_kanban_checklists
   WHERE id = p_item_id AND entidade_tipo = p_entidade_tipo AND entidade_id = p_entidade_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item não encontrado.' USING ERRCODE = '42501', HINT = 'crm_kanban_sem_acesso';
  END IF;
  IF p_excluir THEN
    DELETE FROM public.crm_kanban_checklists WHERE id = p_item_id;
    RETURN p_item_id;
  END IF;
  UPDATE public.crm_kanban_checklists SET
    titulo = CASE WHEN p_titulo IS NULL THEN titulo ELSE public.crm_kanban_texto(p_titulo, 'Item', 1, 200) END,
    concluido = coalesce(p_concluido, concluido),
    concluido_por = CASE WHEN p_concluido IS NULL THEN concluido_por WHEN p_concluido THEN coalesce(CASE WHEN c.concluido THEN concluido_por END, v_eu) END,
    concluido_em = CASE WHEN p_concluido IS NULL THEN concluido_em WHEN p_concluido THEN coalesce(CASE WHEN c.concluido THEN concluido_em END, now()) END
  WHERE id = p_item_id;
  RETURN p_item_id;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_kanban_mover_card(text, uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_kanban_tarefa_atualizar(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_kanban_checklist_salvar(text, uuid, uuid, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_kanban_mover_card(text, uuid, text, text), public.crm_kanban_tarefa_atualizar(uuid, jsonb),
  public.crm_kanban_checklist_salvar(text, uuid, uuid, text, boolean, boolean) TO authenticated, service_role;
COMMENT ON FUNCTION public.crm_kanban_mover_card(text, uuid, text, text) IS
  'v20/v21: move card (etapa da ficha ou coluna da tarefa) e registra a movimentação. Ver não basta: exige quem edita (crm_kanban_pode_editar). Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_kanban_tarefa_atualizar(uuid, jsonb) IS
  'v20/v21: atualiza tarefa (lista fechada de campos) e registra no histórico. Exige quem edita (crm_kanban_pode_editar). Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_kanban_checklist_salvar(text, uuid, uuid, text, boolean, boolean) IS
  'v20/v21: checklist de ficha ou tarefa. Exige quem edita (crm_kanban_pode_editar). Aviso 0029: intencional.';

NOTIFY pgrst, 'reload schema';
COMMIT;
