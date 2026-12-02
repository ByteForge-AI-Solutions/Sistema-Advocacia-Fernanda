-- Dias & Fernandes | CRM v14 — Formulários externos de qualificação e campanhas | 2026-12-02
--
-- PRÉ-REQUISITOS: 20261202_v13_marketing_ads.sql. Incremental e reaplicável.
--
-- O QUE FAZ
--   1. Fecha a v13: crm_marketing_painel só devolve "valor contratado" para sócio (marketing
--      digital não infere o honorário de quem fechou numa campanha com um único fechamento).
--   2. Formulários: crm_formularios, crm_formulario_perguntas, crm_formulario_regras_qualificacao
--      e crm_formulario_submissoes. Edição por sócio e marketing (RPC crm_formulario_salvar,
--      SECURITY INVOKER, atômica). Respostas (com nome e telefone) só para sócio.
--   3. Página pública /f/[slug]: tudo passa pela Edge Function submeter-formulario-campanha com
--      a service_role (RPCs crm_form_*). A anon não tem privilégio em nenhuma tabela.
--      Progresso parcial grava só a etapa (nada de resposta de quem não enviou: LGPD).
--   4. Lead qualificado vira ficha SEM responsável da área (titulares da área e sócios veem e
--      assumem), com origem_cadastro = 'formulario' e atribuição de marketing. Ao chamar no
--      WhatsApp, o atendimento do bot é ligado a essa ficha pelo telefone (gatilho em
--      dfu_atendimentos, sem redefinir nenhuma função dfu_*): sem ficha duplicada.
--   5. Segredos (token da CAPI): crm_integracoes_segredos, só service_role. O CRM grava pela RPC
--      crm_segredo_definir e só recebe "configurado" + 4 últimos caracteres.
--
-- NÃO MUDA: pode_acessar_ficha, políticas de fichas_clientes, funções dfu_*, rodízio do bot.
BEGIN;

DO $crm14_preflight$
BEGIN
  IF to_regclass('public.crm_atribuicao_leads') IS NULL OR to_regprocedure('public.crm_pode_marketing()') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique 20261202_v13_marketing_ads.sql antes.';
  END IF;
END $crm14_preflight$;


-- =====================================================================
-- 1. ORIGEM 'formulario' (ficha) e canal 'formulario' (atribuição sem anúncio identificado)
-- =====================================================================
ALTER TABLE public.fichas_clientes DROP CONSTRAINT IF EXISTS fichas_origem_cadastro_valida;
ALTER TABLE public.fichas_clientes ADD CONSTRAINT fichas_origem_cadastro_valida
  CHECK (origem_cadastro IS NULL OR origem_cadastro IN ('manual_crm', 'formulario'));

ALTER TABLE public.crm_atribuicao_leads DROP CONSTRAINT IF EXISTS crm_atribuicao_leads_canal_check;
ALTER TABLE public.crm_atribuicao_leads ADD CONSTRAINT crm_atribuicao_leads_canal_check
  CHECK (canal IN ('meta_ads', 'google_ads', 'organico', 'manual', 'formulario'));
ALTER TABLE public.crm_atribuicao_leads ADD COLUMN IF NOT EXISTS fbclid text;
DO $crm14_fbclid$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'crm_atribuicao_fbclid_valido') THEN
    ALTER TABLE public.crm_atribuicao_leads ADD CONSTRAINT crm_atribuicao_fbclid_valido
      CHECK (fbclid IS NULL OR (fbclid ~ '^[A-Za-z0-9._-]+$' AND char_length(fbclid) <= 500));
  END IF;
END $crm14_fbclid$;


-- =====================================================================
-- 2. FORMULÁRIOS
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_formularios (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                  text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 60),
  titulo                text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 3 AND 120 AND titulo !~ '[[:cntrl:]<>]'),
  subtitulo             text CHECK (subtitulo IS NULL OR (char_length(subtitulo) <= 300 AND subtitulo !~ '[\x01-\x09\x0B-\x1F<>]')),
  texto_botao           text NOT NULL DEFAULT 'Começar' CHECK (char_length(btrim(texto_botao)) BETWEEN 1 AND 40 AND texto_botao !~ '[[:cntrl:]<>]'),
  status                text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('no_ar', 'rascunho', 'pausado')),
  area_juridica         text NOT NULL CHECK (area_juridica IN ('trabalhista', 'empresarial', 'civil', 'cartorario_reurb', 'previdenciario', 'tributario')),
  redirecionar_whatsapp_apenas_qualificados boolean NOT NULL DEFAULT true,
  whatsapp_destino      text CHECK (whatsapp_destino IS NULL OR whatsapp_destino ~ '^55[1-9][0-9]9?[0-9]{8}$'),
  -- Texto que o LEAD envia ao escritório no wa.me. Variáveis: {nome} e {ref}.
  mensagem_whatsapp_template text NOT NULL DEFAULT 'Olá! Acabei de preencher o formulário do site. Meu nome é {nome}. [Ref: {ref}]'
                        CHECK (char_length(mensagem_whatsapp_template) BETWEEN 1 AND 500 AND mensagem_whatsapp_template !~ '[\x01-\x09\x0B-\x1F]'),
  mensagem_sucesso      text NOT NULL DEFAULT 'Obrigado! Vamos continuar pelo WhatsApp com um advogado da área.'
                        CHECK (char_length(mensagem_sucesso) BETWEEN 1 AND 300 AND mensagem_sucesso !~ '[\x01-\x09\x0B-\x1F<>]'),
  mensagem_desqualificado text NOT NULL DEFAULT 'Obrigado pelas respostas! Pelo que você contou, este atendimento não é o mais indicado para o seu caso agora. Se a situação mudar, estamos à disposição.'
                        CHECK (char_length(mensagem_desqualificado) BETWEEN 1 AND 500 AND mensagem_desqualificado !~ '[\x01-\x09\x0B-\x1F<>]'),
  pontuacao_minima      integer NOT NULL DEFAULT 0 CHECK (pontuacao_minima BETWEEN -100 AND 1000),
  usar_pixel_global     boolean NOT NULL DEFAULT true,
  meta_pixel_id         text CHECK (meta_pixel_id IS NULL OR meta_pixel_id ~ '^[0-9]{5,20}$'),
  -- Preenchido = modo teste da CAPI (eventos só aparecem em "Testar eventos" da Meta).
  meta_test_event_code  text CHECK (meta_test_event_code IS NULL OR meta_test_event_code ~ '^TEST[0-9A-Za-z]{1,20}$'),
  google_sheets_ativo   boolean NOT NULL DEFAULT false,
  -- Só Web App do Google Apps Script (anti-SSRF: a Edge confere de novo antes de chamar).
  google_sheets_webhook_url text CHECK (google_sheets_webhook_url IS NULL
                        OR google_sheets_webhook_url ~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]{20,200}/exec$'),
  config_aparencia      jsonb NOT NULL DEFAULT '{"cor": "#1e3a8a", "tema": "claro"}'::jsonb
                        CHECK (jsonb_typeof(config_aparencia) = 'object'
                               AND config_aparencia - 'cor' - 'tema' = '{}'::jsonb
                               AND coalesce(config_aparencia->>'cor', '#1e3a8a') ~ '^#[0-9a-fA-F]{6}$'
                               AND coalesce(config_aparencia->>'tema', 'claro') IN ('claro', 'escuro')),
  criado_por            uuid REFERENCES public.advogados(id),
  criado_em             timestamptz NOT NULL DEFAULT now(),
  atualizado_em         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT formulario_sheets_completo CHECK (NOT google_sheets_ativo OR google_sheets_webhook_url IS NOT NULL),
  CONSTRAINT formulario_pixel_proprio CHECK (usar_pixel_global OR meta_pixel_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS public.crm_formulario_perguntas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  formulario_id  uuid NOT NULL REFERENCES public.crm_formularios(id) ON DELETE CASCADE,
  ordem          integer NOT NULL CHECK (ordem BETWEEN 1 AND 30),
  texto_pergunta text NOT NULL CHECK (char_length(btrim(texto_pergunta)) BETWEEN 2 AND 300 AND texto_pergunta !~ '[[:cntrl:]<>]'),
  tipo           text NOT NULL CHECK (tipo IN ('texto_curto', 'texto_longo', 'multipla_escolha', 'telefone', 'nome')),
  -- Múltipla escolha: [{"rotulo": "...", "pontos": 0, "desqualifica": false}]
  opcoes         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(opcoes) = 'array' AND jsonb_array_length(opcoes) <= 12),
  obrigatoria    boolean NOT NULL DEFAULT true,
  CONSTRAINT perguntas_ordem_unica UNIQUE (formulario_id, ordem)
);

CREATE TABLE IF NOT EXISTS public.crm_formulario_regras_qualificacao (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  formulario_id uuid NOT NULL REFERENCES public.crm_formularios(id) ON DELETE CASCADE,
  pergunta_id   uuid NOT NULL REFERENCES public.crm_formulario_perguntas(id) ON DELETE CASCADE,
  operador      text NOT NULL CHECK (operador IN ('igual', 'diferente', 'contem')),
  valor         text NOT NULL CHECK (char_length(btrim(valor)) BETWEEN 1 AND 120 AND valor !~ '[[:cntrl:]]'),
  acao          text NOT NULL CHECK (acao IN ('qualificar', 'desqualificar')),
  ordem         integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS public.crm_formulario_submissoes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- RESTRICT: formulário com respostas não some (pause em vez de excluir).
  formulario_id    uuid NOT NULL REFERENCES public.crm_formularios(id) ON DELETE RESTRICT,
  sessao_token     text NOT NULL UNIQUE CHECK (sessao_token ~ '^[A-Za-z0-9_-]{32,64}$'),
  status_submissao text NOT NULL DEFAULT 'visitou' CHECK (status_submissao IN ('visitou', 'incompleto', 'qualificado', 'desqualificado')),
  etapa_atual      integer NOT NULL DEFAULT 0 CHECK (etapa_atual BETWEEN 0 AND 31),
  -- Só preenchido no envio final (quem desiste no meio não deixa resposta gravada).
  respostas        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(respostas) = 'object'),
  nome_lead        text CHECK (nome_lead IS NULL OR char_length(nome_lead) <= 120),
  telefone_lead    text CHECK (telefone_lead IS NULL OR telefone_lead ~ '^55[1-9][0-9]9[0-9]{8}$'),
  utm_source       text CHECK (utm_source IS NULL OR char_length(utm_source) <= 150),
  utm_medium       text CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 150),
  utm_campaign     text CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 150),
  utm_content      text CHECK (utm_content IS NULL OR char_length(utm_content) <= 150),
  gclid            text CHECK (gclid IS NULL OR (gclid ~ '^[A-Za-z0-9._-]+$' AND char_length(gclid) <= 300)),
  fbclid           text CHECK (fbclid IS NULL OR (fbclid ~ '^[A-Za-z0-9._-]+$' AND char_length(fbclid) <= 500)),
  ctwa_clid        text CHECK (ctwa_clid IS NULL OR (ctwa_clid ~ '^[A-Za-z0-9._-]+$' AND char_length(ctwa_clid) <= 500)),
  ficha_id         uuid REFERENCES public.fichas_clientes(id) ON DELETE SET NULL,
  ref_code         text CHECK (ref_code IS NULL OR ref_code ~ '^[A-Z0-9]{6}$'),
  event_id         text CHECK (event_id IS NULL OR event_id ~ '^formlead_[0-9a-f]{32}$'),
  criado_em        timestamptz NOT NULL DEFAULT now(),
  atualizado_em    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_form_submissoes_form_idx ON public.crm_formulario_submissoes (formulario_id, status_submissao);
CREATE INDEX IF NOT EXISTS crm_form_submissoes_tel_idx ON public.crm_formulario_submissoes (telefone_lead, criado_em) WHERE telefone_lead IS NOT NULL;

-- Segredos de integração (token da CAPI). escopo = 'global' ou o id do formulário (pixel próprio).
CREATE TABLE IF NOT EXISTS public.crm_integracoes_segredos (
  escopo         text NOT NULL CHECK (escopo = 'global' OR escopo ~ '^[0-9a-f-]{36}$'),
  chave          text NOT NULL CHECK (chave IN ('meta_capi_token')),
  valor          text NOT NULL,
  final4         text NOT NULL,
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  atualizado_por uuid REFERENCES public.advogados(id),
  PRIMARY KEY (escopo, chave)
);

-- Carimbo: autoria pelo JWT; data de criação e autor não são forjáveis.
CREATE OR REPLACE FUNCTION public.crm_formularios_carimbo()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.atualizado_em := now();
  IF TG_OP = 'INSERT' THEN
    NEW.criado_por := coalesce(public.advogado_atual_id(), NEW.criado_por);
    NEW.criado_em := now();
  ELSE
    NEW.criado_por := OLD.criado_por;
    NEW.criado_em := OLD.criado_em;
    NEW.id := OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_formularios_carimbo ON public.crm_formularios;
CREATE TRIGGER crm_formularios_carimbo BEFORE INSERT OR UPDATE ON public.crm_formularios
  FOR EACH ROW EXECUTE FUNCTION public.crm_formularios_carimbo();


-- =====================================================================
-- 3. RLS E PRIVILÉGIOS
-- =====================================================================
ALTER TABLE public.crm_formularios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_formulario_perguntas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_formulario_regras_qualificacao ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_formulario_submissoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_integracoes_segredos ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_formularios, public.crm_formulario_perguntas, public.crm_formulario_regras_qualificacao,
  public.crm_formulario_submissoes, public.crm_integracoes_segredos FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_formularios, public.crm_formulario_perguntas, public.crm_formulario_regras_qualificacao,
  public.crm_formulario_submissoes, public.crm_integracoes_segredos TO service_role;

-- Construtor: sócio e marketing (crm_pode_marketing).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_formularios, public.crm_formulario_perguntas,
  public.crm_formulario_regras_qualificacao TO authenticated;
-- Respostas: só leitura, só sócio (nome, telefone e respostas do lead).
GRANT SELECT ON public.crm_formulario_submissoes TO authenticated;

DROP POLICY IF EXISTS "formulários: equipe de marketing" ON public.crm_formularios;
CREATE POLICY "formulários: equipe de marketing" ON public.crm_formularios
  FOR ALL TO authenticated USING (public.crm_pode_marketing()) WITH CHECK (public.crm_pode_marketing());
DROP POLICY IF EXISTS "perguntas: equipe de marketing" ON public.crm_formulario_perguntas;
CREATE POLICY "perguntas: equipe de marketing" ON public.crm_formulario_perguntas
  FOR ALL TO authenticated USING (public.crm_pode_marketing()) WITH CHECK (public.crm_pode_marketing());
DROP POLICY IF EXISTS "regras: equipe de marketing" ON public.crm_formulario_regras_qualificacao;
CREATE POLICY "regras: equipe de marketing" ON public.crm_formulario_regras_qualificacao
  FOR ALL TO authenticated USING (public.crm_pode_marketing()) WITH CHECK (public.crm_pode_marketing());
DROP POLICY IF EXISTS "respostas: só sócio" ON public.crm_formulario_submissoes;
CREATE POLICY "respostas: só sócio" ON public.crm_formulario_submissoes
  FOR SELECT TO authenticated USING (public.crm_cargo_atual() = 'socio');
-- crm_integracoes_segredos: RLS sem política = nega tudo (só service_role).
COMMENT ON TABLE public.crm_integracoes_segredos IS 'Tokens de integração. Só servidor (service_role). RLS sem política = nega tudo a anon/authenticated. Aviso 0008: intencional.';


-- =====================================================================
-- 4. SALVAR FORMULÁRIO (atômico; SECURITY INVOKER: valem as políticas acima)
-- p_form: campos do formulário; p_perguntas: [{ordem, texto_pergunta, tipo, opcoes, obrigatoria}];
-- p_regras: [{pergunta_ordem, operador, valor, acao}].
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_formulario_salvar(p_id uuid, p_form jsonb, p_perguntas jsonb, p_regras jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_id uuid := p_id;
  p jsonb;
  r jsonb;
  o jsonb;
  v_tipo text;
  v_ordem int;
  v_status text := coalesce(p_form->>'status', 'rascunho');
  v_pergunta uuid;
  v_nomes int := 0;
  v_telefones int := 0;
BEGIN
  IF NOT public.crm_pode_marketing() THEN
    RAISE EXCEPTION 'Formulários: só sócios e marketing digital.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  IF jsonb_typeof(p_form) <> 'object' OR jsonb_typeof(p_perguntas) <> 'array' OR jsonb_typeof(coalesce(p_regras, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Formato inválido.' USING ERRCODE = '22023';
  END IF;
  IF p_form - ARRAY['slug', 'titulo', 'subtitulo', 'texto_botao', 'status', 'area_juridica',
      'redirecionar_whatsapp_apenas_qualificados', 'whatsapp_destino', 'mensagem_whatsapp_template', 'mensagem_sucesso',
      'mensagem_desqualificado', 'pontuacao_minima', 'usar_pixel_global', 'meta_pixel_id', 'meta_test_event_code',
      'google_sheets_ativo', 'google_sheets_webhook_url', 'config_aparencia'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Campo não permitido no formulário.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_perguntas) NOT BETWEEN 1 AND 30 OR jsonb_array_length(coalesce(p_regras, '[]'::jsonb)) > 50 THEN
    RAISE EXCEPTION 'Use de 1 a 30 perguntas e até 50 regras.' USING ERRCODE = '22023';
  END IF;

  FOR p IN SELECT value FROM jsonb_array_elements(p_perguntas) LOOP
    v_tipo := p->>'tipo';
    IF v_tipo = 'nome' THEN v_nomes := v_nomes + 1; END IF;
    IF v_tipo = 'telefone' THEN v_telefones := v_telefones + 1; END IF;
    IF v_tipo = 'multipla_escolha' THEN
      IF jsonb_typeof(p->'opcoes') <> 'array' OR jsonb_array_length(p->'opcoes') NOT BETWEEN 2 AND 12 THEN
        RAISE EXCEPTION 'Múltipla escolha precisa de 2 a 12 opções.' USING ERRCODE = '22023';
      END IF;
      FOR o IN SELECT value FROM jsonb_array_elements(p->'opcoes') LOOP
        IF jsonb_typeof(o) <> 'object' OR o - ARRAY['rotulo', 'pontos', 'desqualifica'] <> '{}'::jsonb
           OR char_length(btrim(coalesce(o->>'rotulo', ''))) NOT BETWEEN 1 AND 120 OR o->>'rotulo' ~ '[[:cntrl:]<>]'
           OR coalesce(o->>'pontos', '0') !~ '^-?[0-9]{1,3}$'
           OR coalesce(o->>'desqualifica', 'false') NOT IN ('true', 'false') THEN
          RAISE EXCEPTION 'Opção inválida (rótulo de 1 a 120 caracteres, pontos de -999 a 999).' USING ERRCODE = '22023';
        END IF;
      END LOOP;
    ELSIF coalesce(jsonb_array_length(p->'opcoes'), 0) > 0 THEN
      RAISE EXCEPTION 'Só múltipla escolha tem opções.' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF v_nomes > 1 OR v_telefones > 1 THEN
    RAISE EXCEPTION 'Use no máximo uma pergunta de nome e uma de telefone.' USING ERRCODE = '22023';
  END IF;
  IF v_status = 'no_ar' AND (v_nomes = 0 OR v_telefones = 0) THEN
    RAISE EXCEPTION 'Para publicar, o formulário precisa das perguntas de nome e de telefone.' USING ERRCODE = '22023', HINT = 'crm_form_sem_contato';
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.crm_formularios (slug, titulo, area_juridica) VALUES (p_form->>'slug', p_form->>'titulo', p_form->>'area_juridica')
    RETURNING id INTO v_id;
  ELSIF NOT EXISTS (SELECT 1 FROM public.crm_formularios WHERE id = v_id) THEN
    RAISE EXCEPTION 'Formulário não encontrado.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;

  UPDATE public.crm_formularios SET
    slug = p_form->>'slug',
    titulo = btrim(p_form->>'titulo'),
    subtitulo = nullif(btrim(coalesce(p_form->>'subtitulo', '')), ''),
    texto_botao = coalesce(nullif(btrim(coalesce(p_form->>'texto_botao', '')), ''), 'Começar'),
    status = v_status,
    area_juridica = p_form->>'area_juridica',
    redirecionar_whatsapp_apenas_qualificados = coalesce((p_form->>'redirecionar_whatsapp_apenas_qualificados')::boolean, true),
    whatsapp_destino = nullif(regexp_replace(coalesce(p_form->>'whatsapp_destino', ''), '[^0-9]', '', 'g'), ''),
    mensagem_whatsapp_template = coalesce(nullif(btrim(coalesce(p_form->>'mensagem_whatsapp_template', '')), ''), mensagem_whatsapp_template),
    mensagem_sucesso = coalesce(nullif(btrim(coalesce(p_form->>'mensagem_sucesso', '')), ''), mensagem_sucesso),
    mensagem_desqualificado = coalesce(nullif(btrim(coalesce(p_form->>'mensagem_desqualificado', '')), ''), mensagem_desqualificado),
    pontuacao_minima = coalesce((p_form->>'pontuacao_minima')::int, 0),
    usar_pixel_global = coalesce((p_form->>'usar_pixel_global')::boolean, true),
    meta_pixel_id = nullif(btrim(coalesce(p_form->>'meta_pixel_id', '')), ''),
    meta_test_event_code = nullif(btrim(coalesce(p_form->>'meta_test_event_code', '')), ''),
    google_sheets_ativo = coalesce((p_form->>'google_sheets_ativo')::boolean, false),
    google_sheets_webhook_url = nullif(btrim(coalesce(p_form->>'google_sheets_webhook_url', '')), ''),
    config_aparencia = coalesce(p_form->'config_aparencia', config_aparencia)
  WHERE id = v_id;

  DELETE FROM public.crm_formulario_perguntas WHERE formulario_id = v_id;  -- regras vão junto (cascade)
  FOR p IN SELECT value FROM jsonb_array_elements(p_perguntas) LOOP
    INSERT INTO public.crm_formulario_perguntas (formulario_id, ordem, texto_pergunta, tipo, opcoes, obrigatoria)
    VALUES (v_id, (p->>'ordem')::int, btrim(p->>'texto_pergunta'), p->>'tipo',
            CASE WHEN p->>'tipo' = 'multipla_escolha' THEN (
              SELECT jsonb_agg(jsonb_build_object('rotulo', btrim(x->>'rotulo'), 'pontos', coalesce((x->>'pontos')::int, 0),
                                                  'desqualifica', coalesce((x->>'desqualifica')::boolean, false)))
                FROM jsonb_array_elements(p->'opcoes') x)
            ELSE '[]'::jsonb END,
            coalesce((p->>'obrigatoria')::boolean, true));
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(p_regras, '[]'::jsonb)) LOOP
    v_ordem := (r->>'pergunta_ordem')::int;
    SELECT id INTO v_pergunta FROM public.crm_formulario_perguntas WHERE formulario_id = v_id AND ordem = v_ordem;
    IF v_pergunta IS NULL THEN
      RAISE EXCEPTION 'Regra aponta para uma pergunta inexistente (%).', v_ordem USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.crm_formulario_regras_qualificacao (formulario_id, pergunta_id, operador, valor, acao, ordem)
    VALUES (v_id, v_pergunta, r->>'operador', btrim(r->>'valor'), r->>'acao', coalesce((r->>'ordem')::int, 1));
  END LOOP;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_formulario_salvar(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_formulario_salvar(uuid, jsonb, jsonb, jsonb) TO authenticated;


-- =====================================================================
-- 5. MÉTRICAS (agregadas: marketing não lê respostas)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_formularios_metricas()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.crm_pode_marketing() THEN
    RAISE EXCEPTION 'Métricas de formulários: só sócios e marketing digital.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(m)), '[]'::jsonb) FROM (
            SELECT f.id AS formulario_id,
                   count(s.id) AS visitas,
                   count(s.id) FILTER (WHERE s.status_submissao = 'incompleto') AS incompletos,
                   count(s.id) FILTER (WHERE s.status_submissao IN ('qualificado', 'desqualificado')) AS leads,
                   count(s.id) FILTER (WHERE s.status_submissao = 'qualificado') AS qualificados,
                   count(s.id) FILTER (WHERE s.status_submissao = 'desqualificado') AS desqualificados
              FROM public.crm_formularios f LEFT JOIN public.crm_formulario_submissoes s ON s.formulario_id = f.id
             GROUP BY f.id) m);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_formularios_metricas() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_formularios_metricas() TO authenticated;
COMMENT ON FUNCTION public.crm_formularios_metricas() IS
  'Contadores por formulário (visitas, incompletos, leads, qualificados), sem resposta nem dado pessoal. Só sócio e marketing. Aviso 0029: intencional.';


-- =====================================================================
-- 6. SEGREDOS: grava pelo CRM, nunca devolve o valor
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_segredo_definir(p_formulario uuid, p_valor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_escopo text := coalesce(p_formulario::text, 'global');
  v_valor text := btrim(coalesce(p_valor, ''));
BEGIN
  IF NOT public.crm_pode_marketing() THEN
    RAISE EXCEPTION 'Só sócios e marketing digital configuram integrações.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  IF p_formulario IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_formularios WHERE id = p_formulario) THEN
    RAISE EXCEPTION 'Formulário não encontrado.' USING ERRCODE = '22023';
  END IF;
  IF v_valor = '' THEN
    DELETE FROM public.crm_integracoes_segredos WHERE escopo = v_escopo AND chave = 'meta_capi_token';
    RETURN jsonb_build_object('token_configurado', false, 'final', NULL);
  END IF;
  IF v_valor !~ '^[A-Za-z0-9_|-]+$' OR char_length(v_valor) NOT BETWEEN 20 AND 1000 THEN
    RAISE EXCEPTION 'Token da Conversions API em formato inválido.' USING ERRCODE = '22023', HINT = 'crm_token_invalido';
  END IF;
  INSERT INTO public.crm_integracoes_segredos (escopo, chave, valor, final4, atualizado_por)
  VALUES (v_escopo, 'meta_capi_token', v_valor, right(v_valor, 4), public.advogado_atual_id())
  ON CONFLICT (escopo, chave) DO UPDATE SET valor = EXCLUDED.valor, final4 = EXCLUDED.final4,
    atualizado_em = now(), atualizado_por = EXCLUDED.atualizado_por;
  INSERT INTO public.crm_marketing_auditoria (acao, quem, qtd) VALUES ('configurar', public.advogado_atual_id(), 1);
  RETURN jsonb_build_object('token_configurado', true, 'final', '••••' || right(v_valor, 4));
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_segredo_status(p_formulario uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_final text;
BEGIN
  IF NOT public.crm_pode_marketing() THEN
    RAISE EXCEPTION 'Só sócios e marketing digital.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  SELECT final4 INTO v_final FROM public.crm_integracoes_segredos
   WHERE escopo = coalesce(p_formulario::text, 'global') AND chave = 'meta_capi_token';
  RETURN jsonb_build_object('token_configurado', v_final IS NOT NULL, 'final', CASE WHEN v_final IS NULL THEN NULL ELSE '••••' || v_final END);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_segredo_definir(uuid, text), public.crm_segredo_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_segredo_definir(uuid, text), public.crm_segredo_status(uuid) TO authenticated;
COMMENT ON FUNCTION public.crm_segredo_definir(uuid, text) IS
  'Grava o token da CAPI (global ou do formulário) sem nunca devolvê-lo; só sócio e marketing; auditado. Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_segredo_status(uuid) IS
  'Diz se há token configurado e os 4 últimos caracteres. Só sócio e marketing. Aviso 0029: intencional.';


-- =====================================================================
-- 7. FLUXO PÚBLICO (só service_role, pela Edge Function). SECURITY INVOKER.
-- =====================================================================
-- 7.1 Definição pública do formulário (só "no ar" e com nome + telefone). Sem pontos nem regras.
CREATE OR REPLACE FUNCTION public.crm_form_publico(p_slug text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'id', f.id, 'slug', f.slug, 'titulo', f.titulo, 'subtitulo', f.subtitulo, 'texto_botao', f.texto_botao,
    'aparencia', f.config_aparencia, 'mensagem_desqualificado', f.mensagem_desqualificado,
    'mensagem_sucesso', f.mensagem_sucesso,
    'meta_pixel_id', CASE WHEN f.usar_pixel_global
                          THEN (SELECT i.meta_pixel_id FROM public.crm_integracoes_ads i WHERE i.meta_ativo)
                          ELSE f.meta_pixel_id END,
    'perguntas', (SELECT jsonb_agg(jsonb_build_object('id', q.id, 'ordem', q.ordem, 'texto', q.texto_pergunta,
                     'tipo', q.tipo, 'obrigatoria', q.obrigatoria,
                     'opcoes', (SELECT coalesce(jsonb_agg(o->>'rotulo'), '[]'::jsonb) FROM jsonb_array_elements(q.opcoes) o))
                     ORDER BY q.ordem)
                    FROM public.crm_formulario_perguntas q WHERE q.formulario_id = f.id))
    FROM public.crm_formularios f
   WHERE f.slug = p_slug AND f.status = 'no_ar'
     AND EXISTS (SELECT 1 FROM public.crm_formulario_perguntas q WHERE q.formulario_id = f.id AND q.tipo = 'nome')
     AND EXISTS (SELECT 1 FROM public.crm_formulario_perguntas q WHERE q.formulario_id = f.id AND q.tipo = 'telefone');
$$;

-- 7.2 Visita (abre a capa). Identificadores de clique fora do formato viram NULL.
CREATE OR REPLACE FUNCTION public.crm_form_visita(p_slug text, p_sessao text, p_origem jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_form uuid;
  o jsonb := CASE WHEN jsonb_typeof(p_origem) = 'object' THEN p_origem ELSE '{}'::jsonb END;
  utm text[] := ARRAY[]::text[];
  k text;
  v text;
BEGIN
  SELECT id INTO v_form FROM public.crm_formularios WHERE slug = p_slug AND status = 'no_ar';
  IF v_form IS NULL OR p_sessao !~ '^[A-Za-z0-9_-]{32,64}$' THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'] LOOP
    v := o->>k;
    utm := utm || CASE WHEN v IS NULL OR char_length(v) > 150 OR v ~ '[\x01-\x1F<>"]' THEN NULL ELSE nullif(btrim(v), '') END;
  END LOOP;
  INSERT INTO public.crm_formulario_submissoes (formulario_id, sessao_token, utm_source, utm_medium, utm_campaign,
                                                utm_content, gclid, fbclid, ctwa_clid)
  VALUES (v_form, p_sessao, utm[1], utm[2], utm[3], utm[4],
          CASE WHEN o->>'gclid' ~ '^[A-Za-z0-9._-]+$' AND char_length(o->>'gclid') <= 300 THEN o->>'gclid' END,
          CASE WHEN o->>'fbclid' ~ '^[A-Za-z0-9._-]+$' AND char_length(o->>'fbclid') <= 500 THEN o->>'fbclid' END,
          CASE WHEN o->>'ctwa_clid' ~ '^[A-Za-z0-9._-]+$' AND char_length(o->>'ctwa_clid') <= 500 THEN o->>'ctwa_clid' END)
  ON CONFLICT (sessao_token) DO NOTHING;
  RETURN FOUND;
END;
$$;

-- 7.3 Progresso: só a etapa (abandono etapa a etapa), nunca o conteúdo.
CREATE OR REPLACE FUNCTION public.crm_form_progresso(p_sessao text, p_etapa integer)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.crm_formulario_submissoes
     SET status_submissao = 'incompleto', etapa_atual = greatest(etapa_atual, least(greatest(coalesce(p_etapa, 0), 0), 31)),
         atualizado_em = now()
   WHERE sessao_token = p_sessao AND status_submissao IN ('visitou', 'incompleto');
  RETURN FOUND;
END;
$$;

-- 7.4 Envio final: valida, qualifica, cria a ficha (se qualificado) e devolve o que a Edge precisa.
CREATE OR REPLACE FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb)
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
              NULL, 'formulario', 'Fazer o primeiro contato', now())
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

-- 7.5 Token da CAPI para a Edge (service_role).
CREATE OR REPLACE FUNCTION public.crm_segredo_ler(p_escopo text)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT valor FROM public.crm_integracoes_segredos WHERE escopo = p_escopo AND chave = 'meta_capi_token';
$$;

REVOKE ALL ON FUNCTION public.crm_form_publico(text), public.crm_form_visita(text, text, jsonb),
  public.crm_form_progresso(text, integer), public.crm_form_enviar(text, jsonb), public.crm_segredo_ler(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_form_publico(text), public.crm_form_visita(text, text, jsonb),
  public.crm_form_progresso(text, integer), public.crm_form_enviar(text, jsonb), public.crm_segredo_ler(text)
  TO service_role;


-- =====================================================================
-- 8. CONTINUIDADE NO BOT: lead do formulário que chama no WhatsApp cai na MESMA ficha.
-- Gatilho em dfu_atendimentos (nenhuma função dfu_* é redefinida). dfu_criar_ficha, ao ver
-- ficha_id preenchido, só atualiza a ficha (com a triagem e o advogado do rodízio).
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_atendimento_liga_formulario()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.ficha_id IS NULL THEN
    BEGIN
      SELECT f.id INTO NEW.ficha_id FROM public.fichas_clientes f
       WHERE f.telefone = NEW.telefone AND f.origem_cadastro = 'formulario'
         AND f.created_at > now() - interval '7 days'
         AND NOT EXISTS (SELECT 1 FROM public.dfu_atendimentos a WHERE a.ficha_id = f.id)
       ORDER BY f.created_at DESC LIMIT 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'crm_atendimento_liga_formulario falhou (SQLSTATE %)', SQLSTATE;
    END;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_atendimento_liga_formulario ON public.dfu_atendimentos;
CREATE TRIGGER crm_atendimento_liga_formulario BEFORE INSERT ON public.dfu_atendimentos
  FOR EACH ROW EXECUTE FUNCTION public.crm_atendimento_liga_formulario();
REVOKE ALL ON FUNCTION public.crm_atendimento_liga_formulario() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 9. PAINEL DE MARKETING (fecha a v13): valor só para sócio; canal 'formulario' nas campanhas.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_marketing_painel(p_inicio timestamptz, p_fim timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v jsonb;
  v_socio boolean := public.crm_cargo_atual() = 'socio';
  v_qualificadas text[] := ARRAY['horario_confirmado', 'diagnostico_ofertado', 'diagnostico_pago',
                                 'em_analise', 'proposta', 'cliente_ativo'];
BEGIN
  IF NOT public.crm_pode_marketing() THEN
    RAISE EXCEPTION 'Painel de marketing disponível só para sócios e marketing digital.'
      USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  IF p_inicio IS NULL OR p_fim IS NULL OR p_fim <= p_inicio OR p_fim - p_inicio > interval '400 days' THEN
    RAISE EXCEPTION 'Período inválido (máximo de 400 dias).' USING ERRCODE = '22023', HINT = 'crm_periodo_invalido';
  END IF;

  WITH base AS (
    SELECT f.id, f.etapa_funil,
           coalesce(a.canal, CASE WHEN f.origem_cadastro = 'manual_crm' THEN 'manual'
                                  WHEN f.origem_cadastro = 'formulario' THEN 'formulario' ELSE 'organico' END) AS canal,
           coalesce(nullif(a.utm_campaign, ''), CASE WHEN a.canal = 'meta_ads' THEN a.ad_headline END) AS campanha,
           a.ad_id
      FROM public.fichas_clientes f
      LEFT JOIN public.crm_atribuicao_leads a ON a.ficha_id = f.id
      LEFT JOIN public.advogados r ON r.id = f.advogado_id
     WHERE f.created_at >= p_inicio AND f.created_at < p_fim
       AND (f.advogado_id IS NULL OR r.cargo IN ('advogado', 'socio', 'estagiario'))
  ), contratos AS (
    SELECT c.ficha_id, sum(c.valor_total) AS valor
      FROM public.fin_contratos c
     WHERE NOT c.cancelado AND c.tipo IN ('honorarios', 'exito') AND c.ficha_id IN (SELECT id FROM base)
     GROUP BY c.ficha_id
  ), leads AS (
    SELECT b.canal, b.campanha, b.ad_id, b.etapa_funil,
           (b.etapa_funil = 'cliente_ativo' OR ct.ficha_id IS NOT NULL) AS fechado,
           (b.etapa_funil = ANY(v_qualificadas) OR ct.ficha_id IS NOT NULL) AS qualificado,
           coalesce(ct.valor, 0) AS valor
      FROM base b LEFT JOIN contratos ct ON ct.ficha_id = b.id
  ), disparos AS (
    SELECT c.plataforma, c.status_envio, c.enviado_em
      FROM public.crm_conversoes_ads c
      JOIN public.fichas_clientes f ON f.id = c.ficha_id
      LEFT JOIN public.advogados r ON r.id = f.advogado_id
     WHERE c.criado_em >= p_inicio AND c.criado_em < p_fim
       AND (f.advogado_id IS NULL OR r.cargo IN ('advogado', 'socio', 'estagiario'))
  )
  SELECT jsonb_build_object(
    'leads', (SELECT count(*) FROM leads),
    'mostra_valor', v_socio,
    'por_canal', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                     'canal', s.canal, 'leads', s.leads, 'qualificados', s.qualificados,
                     'fechados', s.fechados, 'valor_fechado', CASE WHEN v_socio THEN s.valor END) ORDER BY s.leads DESC), '[]'::jsonb)
                    FROM (SELECT canal, count(*) AS leads, count(*) FILTER (WHERE qualificado) AS qualificados,
                                 count(*) FILTER (WHERE fechado) AS fechados, sum(valor) AS valor
                            FROM leads GROUP BY canal) s),
    'por_campanha', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'canal', s.canal, 'campanha', s.campanha, 'anuncio', s.ad_id, 'leads', s.leads,
                        'qualificados', s.qualificados, 'fechados', s.fechados,
                        'valor_fechado', CASE WHEN v_socio THEN s.valor END)
                        ORDER BY s.leads DESC, s.campanha), '[]'::jsonb)
                       FROM (SELECT canal, campanha, ad_id, count(*) AS leads,
                                    count(*) FILTER (WHERE qualificado) AS qualificados,
                                    count(*) FILTER (WHERE fechado) AS fechados, sum(valor) AS valor
                               FROM leads WHERE canal IN ('meta_ads', 'google_ads', 'formulario')
                              GROUP BY canal, campanha, ad_id
                              ORDER BY count(*) DESC LIMIT 100) s),
    'por_etapa', (SELECT coalesce(jsonb_object_agg(s.etapa_funil, s.n), '{}'::jsonb)
                    FROM (SELECT etapa_funil, count(*) AS n FROM leads GROUP BY 1) s),
    'disparos', (SELECT coalesce(jsonb_agg(jsonb_build_object('plataforma', s.plataforma,
                    'status', s.status_envio, 'total', s.n)), '[]'::jsonb)
                   FROM (SELECT plataforma, status_envio, count(*) AS n FROM disparos GROUP BY 1, 2) s),
    'ultimo_envio', jsonb_build_object(
       'meta', (SELECT max(enviado_em) FROM disparos WHERE plataforma = 'meta'),
       'google', (SELECT max(enviado_em) FROM disparos WHERE plataforma = 'google'))
  ) INTO v;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_marketing_painel(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_marketing_painel(timestamptz, timestamptz) TO authenticated;


-- =====================================================================
-- 10. MODELO INICIAL (rascunho): diagnóstico de dívida tributária. Só se ainda não existir.
-- =====================================================================
DO $crm14_modelo$
DECLARE v_id uuid; v_p uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_formularios WHERE slug = 'diagnostico-divida-tributaria') THEN RETURN; END IF;
  INSERT INTO public.crm_formularios (slug, titulo, subtitulo, area_juridica, pontuacao_minima)
  VALUES ('diagnostico-divida-tributaria', 'Sua empresa tem dívida com a Receita ou a PGFN?',
          'Responda 5 perguntas rápidas e veja se um advogado tributarista pode ajudar no seu caso.', 'tributario', 2)
  RETURNING id INTO v_id;
  INSERT INTO public.crm_formulario_perguntas (formulario_id, ordem, texto_pergunta, tipo, opcoes) VALUES
    (v_id, 1, 'Qual é o seu nome?', 'nome', '[]'),
    (v_id, 2, 'Qual é o valor aproximado da dívida?', 'multipla_escolha',
      '[{"rotulo": "Até R$ 50 mil", "pontos": 0, "desqualifica": false},
        {"rotulo": "De R$ 50 mil a R$ 100 mil", "pontos": 1, "desqualifica": false},
        {"rotulo": "De R$ 100 mil a R$ 500 mil", "pontos": 2, "desqualifica": false},
        {"rotulo": "Acima de R$ 500 mil", "pontos": 3, "desqualifica": false}]'),
    (v_id, 3, 'Houve bloqueio de conta, penhora ou citação?', 'multipla_escolha',
      '[{"rotulo": "Sim", "pontos": 2, "desqualifica": false}, {"rotulo": "Não", "pontos": 0, "desqualifica": false}]'),
    (v_id, 4, 'A dívida é de pessoa física ou jurídica?', 'multipla_escolha',
      '[{"rotulo": "Da empresa (CNPJ)", "pontos": 0, "desqualifica": false},
        {"rotulo": "Minha, pessoa física", "pontos": 0, "desqualifica": true}]'),
    (v_id, 5, 'Qual é o seu WhatsApp?', 'telefone', '[]');
  SELECT id INTO v_p FROM public.crm_formulario_perguntas WHERE formulario_id = v_id AND ordem = 3;
  INSERT INTO public.crm_formulario_regras_qualificacao (formulario_id, pergunta_id, operador, valor, acao)
  VALUES (v_id, v_p, 'igual', 'Sim', 'qualificar');
END $crm14_modelo$;

NOTIFY pgrst, 'reload schema';
COMMIT;
