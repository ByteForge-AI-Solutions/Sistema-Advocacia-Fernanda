-- Dias & Fernandes | CRM v22 — Prospecção Outbound (Motor Outbound WhatsApp) | 2026-12-08
--
-- PRÉ-REQUISITO: v21. Incremental e REAPLICÁVEL (DROP/ADD de CHECK, CREATE ... IF NOT EXISTS e
-- CREATE OR REPLACE). Nenhuma função SECURITY DEFINER nova.
--
-- O QUE FAZ
--   O "Motor Outbound" (microserviço externo de prospecção ativa pela WhatsApp Cloud API) avisa o CRM
--   quando um lead prospectado responde. A Edge Function receber-lead-outbound recebe esse aviso e chama
--   a RPC crm_outbound_receber_lead (só a chave de servidor), que:
--     * cria a ficha SEM RESPONSÁVEL na área configurada, com origem_cadastro = 'outbound' (selo
--       "Prospecção Outbound" na fila). Ela aparece na fila dos titulares da área e dos sócios, como a
--       ficha de formulário (v14), e quem atende chama crm_ficha_assumir;
--     * se o telefone já tem uma ficha ATIVA (qualquer origem, fora de contas de desenvolvedor), não
--       duplica: só registra a mensagem nessa ficha;
--     * marca a atribuição de marketing como canal 'outbound' com a campanha (sobrescreve só o
--       'organico' que o gatilho crm_atribuicao_na_ficha grava por padrão; anúncio identificado vence);
--     * guarda a resposta do lead em crm_outbound_mensagens (histórico, sem duplicar no reenvio).
--
-- NÃO MUDA: pode_acessar_ficha, políticas e GRANTs de fichas_clientes, funções dfu_* (bot receptivo),
-- conversas_memoria, crm_form_enviar nem o gatilho crm_atendimento_liga_formulario.
--
-- LGPD: textos livres passam por crm_remover_documento (v21); dados_extras da planilha do Motor NÃO
-- são gravados (podem trazer qualquer coluna).
BEGIN;

DO $crm22_preflight$
BEGIN
  IF to_regprocedure('public.crm_remover_documento(text)') IS NULL
     OR to_regprocedure('public.crm_pode_acessar_ficha_id(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique as migrações até 20261206_v21_hardening_seguranca.sql antes.';
  END IF;
END $crm22_preflight$;


-- =====================================================================
-- 1. ORIGEM 'outbound' (ficha) e CANAL 'outbound' (atribuição)
-- =====================================================================
ALTER TABLE public.fichas_clientes DROP CONSTRAINT IF EXISTS fichas_origem_cadastro_valida;
ALTER TABLE public.fichas_clientes ADD CONSTRAINT fichas_origem_cadastro_valida
  CHECK (origem_cadastro IS NULL OR origem_cadastro IN ('manual_crm', 'formulario', 'outbound'));
CREATE INDEX IF NOT EXISTS fichas_clientes_outbound_idx
  ON public.fichas_clientes (created_at) WHERE origem_cadastro = 'outbound';

ALTER TABLE public.crm_atribuicao_leads DROP CONSTRAINT IF EXISTS crm_atribuicao_leads_canal_check;
ALTER TABLE public.crm_atribuicao_leads ADD CONSTRAINT crm_atribuicao_leads_canal_check
  CHECK (canal IN ('meta_ads', 'google_ads', 'organico', 'manual', 'formulario', 'indicacao', 'outbound'));


-- =====================================================================
-- 2. HISTÓRICO DE MENSAGENS DA PROSPECÇÃO
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_outbound_mensagens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ficha_id      uuid NOT NULL REFERENCES public.fichas_clientes (id) ON DELETE CASCADE,
  direcao       text NOT NULL DEFAULT 'entrada' CHECK (direcao IN ('entrada', 'saida')),
  conteudo      text NOT NULL CHECK (char_length(conteudo) BETWEEN 1 AND 4096),
  campanha_nome text CHECK (campanha_nome IS NULL OR char_length(campanha_nome) <= 120),
  recebido_em   timestamptz NOT NULL DEFAULT now()
);
-- O Motor pode reenviar o mesmo aviso ("reenviar_crm"): a mesma mensagem na mesma ficha não duplica.
CREATE UNIQUE INDEX IF NOT EXISTS crm_outbound_mensagens_unica
  ON public.crm_outbound_mensagens (ficha_id, direcao, md5(conteudo));
CREATE INDEX IF NOT EXISTS crm_outbound_mensagens_ficha_idx
  ON public.crm_outbound_mensagens (ficha_id, recebido_em);

ALTER TABLE public.crm_outbound_mensagens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_outbound_mensagens FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.crm_outbound_mensagens TO authenticated;
-- Mesma visibilidade da ficha (v7): sócio, responsável/supervisor e titular da área nas fichas sem
-- responsável. Marketing digital, desenvolvedor (fora das próprias) e anon não leem. Escrita só pela RPC.
DROP POLICY IF EXISTS "crm outbound mensagens: leitura" ON public.crm_outbound_mensagens;
CREATE POLICY "crm outbound mensagens: leitura" ON public.crm_outbound_mensagens
  FOR SELECT TO authenticated USING (public.crm_pode_acessar_ficha_id(ficha_id));


-- =====================================================================
-- 3. RPC DA EDGE receber-lead-outbound (só a chave de servidor)
-- =====================================================================
-- Payload do Motor (PayloadHandoffCrm): nome, telefone (55 + DDD + 9 dígitos), empresa, segmento,
-- campanha_nome, primeira_resposta e dados_extras (ignorado). p_area: uma das 6 áreas canônicas.
-- Devolve { ok, ficha_id, nova } ou { ok: false, motivo } (telefone_invalido, area_invalida, limite).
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
             || CASE WHEN v_resposta <> '' THEN E'\n• Primeira resposta do lead: "' || v_resposta || '"' ELSE '' END;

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

  IF v_resposta <> '' THEN
    INSERT INTO public.crm_outbound_mensagens (ficha_id, direcao, conteudo, campanha_nome)
    VALUES (v_ficha, 'entrada', v_resposta, nullif(v_campanha, ''))
    ON CONFLICT (ficha_id, direcao, md5(conteudo)) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('ok', true, 'ficha_id', v_ficha, 'nova', v_nova);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_outbound_receber_lead(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_outbound_receber_lead(jsonb, text) TO service_role;
COMMENT ON FUNCTION public.crm_outbound_receber_lead(jsonb, text) IS
  'v22: lead do Motor Outbound que respondeu vira ficha sem responsável (origem outbound) ou soma a mensagem à ficha ativa do telefone. Só a Edge receber-lead-outbound (chave de servidor).';

NOTIFY pgrst, 'reload schema';
COMMIT;
