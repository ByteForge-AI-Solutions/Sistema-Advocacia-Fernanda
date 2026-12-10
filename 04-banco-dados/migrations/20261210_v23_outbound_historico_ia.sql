-- Dias & Fernandes | CRM v23 — Prospecção Outbound: conversa completa com a IA (Cláudia) e resumo da
-- qualificação | 2026-12-10
--
-- PRÉ-REQUISITO: v22. Incremental e REAPLICÁVEL (ADD COLUMN/CREATE ... IF NOT EXISTS, DROP/ADD de
-- CHECK, CREATE OR REPLACE). Nenhuma função SECURITY DEFINER nova.
-- SE A v22 FOR REAPLICADA, REAPLIQUE A v23 DEPOIS (a v22 volta a RPC para a versão sem histórico).
--
-- O QUE FAZ
--   O Motor Outbound passou a mandar no aviso ao CRM (PayloadHandoffCrm, _shared/crm.ts do Motor):
--     lead_id (id do lead no Motor), origem (resposta_lead | agente_ia | falha_agente_ia | reenvio_manual),
--     resumo_qualificacao (feito pelo agente de IA) e historico[] (conversa completa, em ordem:
--     { direcao, autor: lead | ia | operador | campanha | cadencia | crm, template_nome, conteudo, created_at }).
--   * crm_outbound_mensagens ganha autor, template_nome e enviado_em (horário da mensagem no Motor).
--     A mesma mensagem (direção + autor + horário + texto) não duplica no reenvio; mensagens iguais em
--     horários diferentes (ex.: "ok" duas vezes) agora são guardadas. A linha antiga da v22 (só a
--     primeira resposta, sem horário) é completada, não duplicada.
--   * crm_outbound_leads: uma linha por ficha + lead do Motor, com a origem do aviso, o resumo da
--     qualificação e quantas vezes o Motor avisou.
--   * crm_outbound_receber_lead (mesma assinatura): grava o histórico e o resumo; ficha nova traz o
--     resumo da IA no resumo_fatos.
--
-- ACESSO: as duas tabelas são SÓ LEITURA para authenticated, pela visibilidade da ficha
--   (crm_pode_acessar_ficha_id, igual à v22): sócio, responsável/supervisor e titular da área nas fichas
--   sem responsável. Marketing digital, desenvolvedor (fora das próprias) e anon não leem. Escrita só
--   pela RPC da chave de servidor.
--
-- LGPD: todo texto do Motor passa por crm_remover_documento (v21). dados_extras continua fora do banco.
--
-- NÃO MUDA: pode_acessar_ficha, políticas e GRANTs de fichas_clientes, funções dfu_*, conversas_memoria,
-- crm_atendimento_liga_formulario.
BEGIN;

DO $crm23_preflight$
BEGIN
  IF to_regclass('public.crm_outbound_mensagens') IS NULL
     OR to_regprocedure('public.crm_outbound_receber_lead(jsonb, text)') IS NULL
     OR to_regprocedure('public.crm_remover_documento(text)') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique as migrações até 20261208_v22_prospeccao_outbound.sql antes.';
  END IF;
END $crm23_preflight$;


-- =====================================================================
-- 1. HISTÓRICO: autor, template e horário de cada mensagem
-- =====================================================================
ALTER TABLE public.crm_outbound_mensagens
  ADD COLUMN IF NOT EXISTS autor text,
  ADD COLUMN IF NOT EXISTS template_nome text,
  ADD COLUMN IF NOT EXISTS enviado_em timestamptz;

ALTER TABLE public.crm_outbound_mensagens DROP CONSTRAINT IF EXISTS crm_outbound_mensagens_autor_valido;
ALTER TABLE public.crm_outbound_mensagens ADD CONSTRAINT crm_outbound_mensagens_autor_valido
  CHECK (autor IS NULL OR autor IN ('lead', 'ia', 'operador', 'campanha', 'cadencia', 'crm'));
ALTER TABLE public.crm_outbound_mensagens DROP CONSTRAINT IF EXISTS crm_outbound_mensagens_template_valido;
ALTER TABLE public.crm_outbound_mensagens ADD CONSTRAINT crm_outbound_mensagens_template_valido
  CHECK (template_nome IS NULL OR (template_nome ~ '^[a-z0-9_]+$' AND char_length(template_nome) <= 512));

-- Mesmo nome do índice da v22 (assim, reaplicar a v22 não recria a versão antiga por cima).
-- A chave nova é mais fina que a antiga: recriar nunca falha com os dados existentes.
DROP INDEX IF EXISTS public.crm_outbound_mensagens_unica;
CREATE UNIQUE INDEX crm_outbound_mensagens_unica
  ON public.crm_outbound_mensagens (ficha_id, direcao, autor, enviado_em, md5(conteudo)) NULLS NOT DISTINCT;


-- =====================================================================
-- 2. LEAD DO MOTOR NA FICHA: origem do aviso e resumo da qualificação da IA
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_outbound_leads (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ficha_id            uuid NOT NULL REFERENCES public.fichas_clientes (id) ON DELETE CASCADE,
  motor_lead_id       uuid,
  origem              text CHECK (origem IS NULL OR origem IN ('resposta_lead', 'agente_ia', 'falha_agente_ia', 'reenvio_manual')),
  resumo_qualificacao text CHECK (resumo_qualificacao IS NULL OR char_length(resumo_qualificacao) BETWEEN 1 AND 4000),
  campanha_nome       text CHECK (campanha_nome IS NULL OR char_length(campanha_nome) <= 120),
  recebimentos        integer NOT NULL DEFAULT 1 CHECK (recebimentos >= 1),
  criado_em           timestamptz NOT NULL DEFAULT now(),
  atualizado_em       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS crm_outbound_leads_unico
  ON public.crm_outbound_leads (ficha_id, motor_lead_id) NULLS NOT DISTINCT;

ALTER TABLE public.crm_outbound_leads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_outbound_leads FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.crm_outbound_leads TO authenticated;
DROP POLICY IF EXISTS "crm outbound leads: leitura" ON public.crm_outbound_leads;
CREATE POLICY "crm outbound leads: leitura" ON public.crm_outbound_leads
  FOR SELECT TO authenticated USING (public.crm_pode_acessar_ficha_id(ficha_id));


-- =====================================================================
-- 3. GRAVAÇÃO DE UMA MENSAGEM (interna; só a RPC do webhook a chama)
-- =====================================================================
-- Devolve true se gravou ou completou uma linha. Texto já limpo pela RPC.
CREATE OR REPLACE FUNCTION public.crm_outbound_gravar_mensagem(
  p_ficha uuid, p_direcao text, p_autor text, p_template text, p_quando timestamptz, p_conteudo text, p_campanha text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_conteudo IS NULL OR p_conteudo = '' OR p_direcao NOT IN ('entrada', 'saida') THEN
    RETURN false;
  END IF;
  -- Já gravada exatamente assim (reenvio do Motor): nada a fazer.
  IF EXISTS (SELECT 1 FROM public.crm_outbound_mensagens m
              WHERE m.ficha_id = p_ficha AND m.direcao = p_direcao AND md5(m.conteudo) = md5(p_conteudo)
                AND m.autor IS NOT DISTINCT FROM p_autor AND m.enviado_em IS NOT DISTINCT FROM p_quando) THEN
    RETURN false;
  END IF;
  -- Linha sem horário (v22, ou só a primeira resposta) do mesmo texto: completa em vez de duplicar.
  SELECT m.id INTO v_id
    FROM public.crm_outbound_mensagens m
   WHERE m.ficha_id = p_ficha AND m.direcao = p_direcao AND md5(m.conteudo) = md5(p_conteudo)
     AND m.enviado_em IS NULL AND (m.autor IS NULL OR m.autor = p_autor)
   ORDER BY m.recebido_em
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    UPDATE public.crm_outbound_mensagens
       SET autor = coalesce(p_autor, autor), enviado_em = p_quando, template_nome = coalesce(template_nome, p_template)
     WHERE id = v_id;
    RETURN true;
  END IF;
  INSERT INTO public.crm_outbound_mensagens (ficha_id, direcao, conteudo, campanha_nome, autor, template_nome, enviado_em)
  VALUES (p_ficha, p_direcao, p_conteudo, nullif(p_campanha, ''), p_autor, p_template, p_quando)
  ON CONFLICT (ficha_id, direcao, autor, enviado_em, md5(conteudo)) DO NOTHING;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_outbound_gravar_mensagem(uuid, text, text, text, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_outbound_gravar_mensagem(uuid, text, text, text, timestamptz, text, text) TO service_role;


-- =====================================================================
-- 4. RPC DA EDGE receber-lead-outbound (só a chave de servidor). Cópia da v22 + histórico e resumo.
-- =====================================================================
-- Devolve { ok, ficha_id, nova, mensagens } ou { ok: false, motivo } (telefone_invalido, area_invalida, limite).
CREATE OR REPLACE FUNCTION public.crm_outbound_receber_lead(p_lead jsonb, p_area text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  l jsonb := CASE WHEN jsonb_typeof(p_lead) = 'object' THEN p_lead ELSE '{}'::jsonb END;
  v_tel text := regexp_replace(coalesce(l->>'telefone', ''), '[^0-9]', '', 'g');
  v_tel_antigo text;
  v_area text := lower(btrim(coalesce(p_area, '')));
  v_nome text;
  v_empresa text;
  v_segmento text;
  v_campanha text;
  v_resposta text;
  v_resumo text;
  v_ficha uuid;
  v_nova boolean := false;
  -- v23
  v_hist jsonb := CASE WHEN jsonb_typeof(l->'historico') = 'array' THEN l->'historico' ELSE '[]'::jsonb END;
  v_motor_lead uuid;
  v_origem text;
  v_resumo_ia text;
  v_item jsonb;
  v_autor text;
  v_dir text;
  v_txt text;
  v_tpl text;
  v_quando timestamptz;
  v_bruto text;
  v_existentes integer;
  v_gravadas integer := 0;
  v_tem_entrada boolean := false;
BEGIN
  IF v_tel !~ '^55[1-9][0-9]9[0-9]{8}$' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'telefone_invalido');
  END IF;
  -- O bot pode ter gravado o wa_id antigo, sem o nono dígito (55 + DDD + 8).
  v_tel_antigo := substr(v_tel, 1, 4) || substr(v_tel, 6);
  IF v_area NOT IN ('trabalhista', 'empresarial', 'civil', 'cartorario_reurb', 'previdenciario', 'tributario') THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'area_invalida');
  END IF;

  -- Textos: sem caracteres de controle e sem CPF/CNPJ (LGPD).
  v_empresa  := left(btrim(regexp_replace(public.crm_remover_documento(regexp_replace(coalesce(l->>'empresa', ''), '[[:cntrl:]]', ' ', 'g')), '\s+', ' ', 'g')), 200);
  v_segmento := left(btrim(regexp_replace(public.crm_remover_documento(regexp_replace(coalesce(l->>'segmento', ''), '[[:cntrl:]]', ' ', 'g')), '\s+', ' ', 'g')), 120);
  -- A campanha também vai para utm_campaign (CHECK da v13: sem < > ").
  v_campanha := left(btrim(regexp_replace(translate(public.crm_remover_documento(coalesce(l->>'campanha_nome', '')), '<>"', ''), '[[:cntrl:][:space:]]+', ' ', 'g')), 120);
  v_resposta := left(btrim(public.crm_remover_documento(regexp_replace(coalesce(l->>'primeira_resposta', ''), '[\x01-\x09\x0B-\x1F\x7F]', ' ', 'g'))), 4096);
  v_nome     := left(btrim(regexp_replace(public.crm_remover_documento(regexp_replace(coalesce(l->>'nome', ''), '[[:cntrl:]]', ' ', 'g')), '\s+', ' ', 'g')), 120);
  IF char_length(v_nome) < 2 OR v_nome !~ '[[:alpha:]]' THEN
    v_nome := coalesce(nullif(left(v_empresa, 120), ''), 'Lead da prospecção outbound');
  END IF;

  -- v23: dados do aviso novo do Motor (valores fora do contrato são ignorados, nunca derrubam o aviso).
  IF coalesce(l->>'lead_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_motor_lead := (l->>'lead_id')::uuid;
  END IF;
  IF l->>'origem' IN ('resposta_lead', 'agente_ia', 'falha_agente_ia', 'reenvio_manual') THEN
    v_origem := l->>'origem';
  END IF;
  v_resumo_ia := nullif(left(btrim(public.crm_remover_documento(regexp_replace(coalesce(l->>'resumo_qualificacao', ''), '[\x01-\x09\x0B-\x1F\x7F]', ' ', 'g'))), 4000), '');
  -- Sem primeira_resposta, o resumo da ficha usa a 1ª mensagem do lead no histórico.
  IF v_resposta = '' THEN
    SELECT left(btrim(public.crm_remover_documento(regexp_replace(e->>'conteudo', '[\x01-\x09\x0B-\x1F\x7F]', ' ', 'g'))), 4096)
      INTO v_resposta
      FROM jsonb_array_elements(v_hist) WITH ORDINALITY AS x(e, ord)
     WHERE jsonb_typeof(e) = 'object' AND (e->>'autor' = 'lead' OR (e->>'autor' IS NULL AND e->>'direcao' = 'entrada'))
       AND coalesce(btrim(e->>'conteudo'), '') <> ''
     ORDER BY ord LIMIT 1;
    v_resposta := coalesce(v_resposta, '');
  END IF;

  -- Ficha ativa do mesmo telefone (bot, formulário, cadastro ou outbound): reaproveita, sem duplicar.
  -- Fichas de conta de desenvolvedor (teste) nunca recebem lead real.
  SELECT f.id INTO v_ficha
    FROM public.fichas_clientes f
   WHERE f.telefone IN (v_tel, v_tel_antigo)
     AND coalesce(f.etapa_funil, 'novo_lead') NOT IN ('encerrado', 'perdido')
     AND NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = f.advogado_id AND a.cargo = 'desenvolvedor')
   ORDER BY f.created_at DESC
   LIMIT 1;

  IF v_ficha IS NULL THEN
    -- Anti-enxurrada (token vazado ou laço no Motor): no máximo 300 fichas outbound por hora.
    IF (SELECT count(*) FROM public.fichas_clientes f
         WHERE f.origem_cadastro = 'outbound' AND f.created_at > now() - interval '1 hour') >= 300 THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'limite');
    END IF;

    v_resumo := 'Lead da Prospecção Outbound (WhatsApp)'
             || CASE WHEN v_campanha <> '' THEN ', campanha "' || v_campanha || '"' ELSE '' END || '.'
             || CASE WHEN v_empresa <> '' THEN E'\n• Empresa: ' || v_empresa ELSE '' END
             || CASE WHEN v_segmento <> '' THEN E'\n• Segmento: ' || v_segmento ELSE '' END
             || CASE WHEN v_resposta <> '' THEN E'\n• Primeira resposta do lead: "' || v_resposta || '"' ELSE '' END
             || CASE WHEN v_resumo_ia IS NOT NULL THEN E'\n• Resumo da qualificação (IA Cláudia): ' || v_resumo_ia ELSE '' END;

    INSERT INTO public.fichas_clientes (nome_cliente, telefone, area_identificada, prioridade, resumo_fatos,
                                        advogado_id, origem_cadastro, proxima_acao, proxima_acao_em)
    VALUES (v_nome, v_tel, v_area, 'media', left(v_resumo, 3000),
            NULL, 'outbound', 'Responder o lead da prospecção outbound no WhatsApp', now())
    RETURNING id INTO v_ficha;
    v_nova := true;

    -- O gatilho crm_atribuicao_na_ficha já gravou 'organico' (ou o anúncio, se o telefone clicou num).
    INSERT INTO public.crm_atribuicao_leads AS a (ficha_id, canal, utm_source, utm_medium, utm_campaign)
    VALUES (v_ficha, 'outbound', 'motor_outbound', 'whatsapp', nullif(v_campanha, ''))
    ON CONFLICT (ficha_id) DO UPDATE SET canal = EXCLUDED.canal, utm_source = EXCLUDED.utm_source,
      utm_medium = EXCLUDED.utm_medium, utm_campaign = EXCLUDED.utm_campaign
    WHERE a.canal = 'organico';
  END IF;

  -- Conversa completa (até 300 mensagens por aviso e 5.000 por ficha).
  SELECT count(*) INTO v_existentes FROM public.crm_outbound_mensagens m WHERE m.ficha_id = v_ficha;
  FOR v_item IN
    SELECT e FROM jsonb_array_elements(v_hist) WITH ORDINALITY AS x(e, ord)
     WHERE jsonb_typeof(e) = 'object' ORDER BY ord LIMIT 300
  LOOP
    EXIT WHEN v_existentes + v_gravadas >= 5000;
    v_autor := CASE WHEN v_item->>'autor' IN ('lead', 'ia', 'operador', 'campanha', 'cadencia', 'crm') THEN v_item->>'autor' END;
    -- O autor define a direção (lead = entrada; IA, operador, campanha, cadência e CRM = saída).
    v_dir := CASE WHEN v_autor = 'lead' THEN 'entrada'
                  WHEN v_autor IS NOT NULL THEN 'saida'
                  WHEN v_item->>'direcao' IN ('entrada', 'saida') THEN v_item->>'direcao' END;
    CONTINUE WHEN v_dir IS NULL;
    v_txt := left(btrim(public.crm_remover_documento(regexp_replace(coalesce(v_item->>'conteudo', ''), '[\x01-\x09\x0B-\x1F\x7F]', ' ', 'g'))), 4096);
    CONTINUE WHEN v_txt = '';
    v_tpl := CASE WHEN v_item->>'template_nome' ~ '^[a-z0-9_]+$' AND char_length(v_item->>'template_nome') <= 512 THEN v_item->>'template_nome' END;
    v_quando := NULL;
    v_bruto := v_item->>'created_at';
    IF v_bruto ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}' AND char_length(v_bruto) <= 40 THEN
      BEGIN
        v_quando := v_bruto::timestamptz;
      EXCEPTION WHEN others THEN
        v_quando := NULL;
      END;
    END IF;
    IF v_dir = 'entrada' THEN v_tem_entrada := true; END IF;
    IF public.crm_outbound_gravar_mensagem(v_ficha, v_dir, v_autor, v_tpl, v_quando, v_txt, v_campanha) THEN
      v_gravadas := v_gravadas + 1;
    END IF;
  END LOOP;

  -- Motor antigo (sem histórico) ou histórico sem mensagem do lead: guarda a primeira resposta,
  -- a menos que o mesmo texto já esteja no histórico da ficha.
  IF NOT v_tem_entrada AND v_resposta <> '' AND v_existentes + v_gravadas < 5000
     AND NOT EXISTS (SELECT 1 FROM public.crm_outbound_mensagens m
                      WHERE m.ficha_id = v_ficha AND m.direcao = 'entrada' AND md5(m.conteudo) = md5(v_resposta)) THEN
    IF public.crm_outbound_gravar_mensagem(v_ficha, 'entrada', 'lead', NULL, NULL, v_resposta, v_campanha) THEN
      v_gravadas := v_gravadas + 1;
    END IF;
  END IF;

  -- Origem do aviso e resumo da qualificação (o resumo novo vence; vazio não apaga o anterior).
  IF v_motor_lead IS NOT NULL OR v_origem IS NOT NULL OR v_resumo_ia IS NOT NULL THEN
    INSERT INTO public.crm_outbound_leads AS o (ficha_id, motor_lead_id, origem, resumo_qualificacao, campanha_nome)
    VALUES (v_ficha, v_motor_lead, v_origem, v_resumo_ia, nullif(v_campanha, ''))
    ON CONFLICT (ficha_id, motor_lead_id) DO UPDATE SET
      origem = coalesce(EXCLUDED.origem, o.origem),
      resumo_qualificacao = coalesce(EXCLUDED.resumo_qualificacao, o.resumo_qualificacao),
      campanha_nome = coalesce(EXCLUDED.campanha_nome, o.campanha_nome),
      recebimentos = o.recebimentos + 1,
      atualizado_em = now();
  END IF;

  RETURN jsonb_build_object('ok', true, 'ficha_id', v_ficha, 'nova', v_nova, 'mensagens', v_gravadas);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_outbound_receber_lead(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_outbound_receber_lead(jsonb, text) TO service_role;
COMMENT ON FUNCTION public.crm_outbound_receber_lead(jsonb, text) IS
  'v23: lead do Motor Outbound vira ficha sem responsável (origem outbound) ou soma à ficha ativa do telefone; grava a conversa completa (autor, horário) e o resumo da qualificação da IA. Só a Edge receber-lead-outbound (chave de servidor).';

NOTIFY pgrst, 'reload schema';
COMMIT;
