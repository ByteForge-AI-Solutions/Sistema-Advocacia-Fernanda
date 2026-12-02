-- Dias & Fernandes | CRM v13 — Atribuição de marketing, conversões offline (Meta/Google) e cargo
-- marketing_digital | 2026-12-02
--
-- PRÉ-REQUISITOS: migrações até 20261126_v12_ficha_manual.sql. Incremental e reaplicável.
--
-- O QUE CRIA
--   * Cargo 'marketing_digital' (CHECK advogados_cargo_valido). Menor privilégio: NÃO entra em
--     pode_acessar_ficha (não vê ficha, relato, conversa, documento, cadastro, financeiro nem
--     prospecção) nem no rodízio do bot (dfu_* usam lista explícita 'advogado','socio').
--   * crm_integracoes_ads: configuração NÃO secreta (ids de pixel/WABA/conta/ação). Tokens ficam só
--     nos secrets da Edge Function disparar-conversao-ads.
--   * crm_atribuicao_leads (1:1 com a ficha): só metadados de marketing (canal, clids, UTMs, anúncio).
--   * crm_ponte_cliques: clique da landing page (gclid + UTMs) ↔ código curto [Ref: XXXXXX] que o
--     cliente manda no WhatsApp. Validade de 24 h. Só a service_role.
--   * crm_atribuicao_pendente: origem capturada pelo meta-webhook antes de a ficha existir
--     (chave = telefone). Consumida quando o bot cria a ficha. Só a service_role.
--   * crm_conversoes_ads: fila idempotente de disparos (event_id único e determinístico).
--   * crm_marketing_auditoria: quem reprocessou a fila / mudou a configuração.
--   * Gatilhos em fichas_clientes (AFTER, SECURITY DEFINER, à prova de falha): ligam a origem à
--     ficha nova e enfileiram 'Lead' (lead qualificado) e 'ContractClosed' (cliente ativo).
--     Nunca impedem a gravação da ficha: erro interno vira WARNING sem dado pessoal.
--   * RPCs para o CRM: crm_marketing_painel (agregados, sem PII) e crm_conversoes_reprocessar.
--   * RPCs só da service_role (Edge Functions): crm_ads_criar_ponte, crm_ads_registrar_contato,
--     crm_conversoes_retirar e crm_conversoes_concluir.
--
-- LGPD / OAB: nada de nome, telefone, CPF/CNPJ, relato, área ou mensagem sai para Meta/Google. A
-- fila guarda só click_id, evento, event_id (hash), horário e valor opcional; erro_tecnico aceita
-- só códigos (a-z0-9_), nunca o corpo de uma resposta. O valor do contrato só é enviado se
-- crm_integracoes_ads.enviar_valor = true (padrão: false).
--
-- NÃO MUDA: pode_acessar_ficha, políticas de fichas_clientes, funções dfu_* e crm_* existentes,
-- GRANT de UPDATE da v9. Funções de gatilho SECURITY DEFINER novas recebem o REVOKE da v10.
BEGIN;

DO $crm13_preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.fichas_clientes'::regclass
                  AND attname = 'origem_cadastro' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique 20261126_v12_ficha_manual.sql antes.';
  END IF;
  IF to_regprocedure('public.crm_cargo_atual()') IS NULL OR to_regprocedure('public.crm_pode_acessar_ficha_id(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique as migrações v7 e v8 antes.';
  END IF;
END $crm13_preflight$;


-- =====================================================================
-- 1. CARGO marketing_digital (retrocompatível: os 4 cargos atuais continuam válidos)
-- =====================================================================
DO $crm13_cargo$
DECLARE v_invalidos int;
BEGIN
  ALTER TABLE public.advogados DROP CONSTRAINT IF EXISTS advogados_cargo_valido;
  ALTER TABLE public.advogados ADD CONSTRAINT advogados_cargo_valido
    CHECK (cargo IN ('advogado', 'socio', 'estagiario', 'desenvolvedor', 'marketing_digital')) NOT VALID;
  SELECT count(*) INTO v_invalidos FROM public.advogados
   WHERE cargo IS NULL OR cargo NOT IN ('advogado', 'socio', 'estagiario', 'desenvolvedor', 'marketing_digital');
  IF v_invalidos = 0 THEN
    ALTER TABLE public.advogados VALIDATE CONSTRAINT advogados_cargo_valido;
  ELSE
    RAISE NOTICE '% linha(s) de advogados com cargo fora da lista; CHECK criado sem validar as antigas.', v_invalidos;
  END IF;
END $crm13_cargo$;

-- Quem enxerga o módulo de marketing: sócio e marketing_digital. SECURITY INVOKER (usa
-- crm_cargo_atual, que já é a função de autorização aprovada).
CREATE OR REPLACE FUNCTION public.crm_pode_marketing()
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(public.crm_cargo_atual() IN ('socio', 'marketing_digital'), false);
$$;
REVOKE ALL ON FUNCTION public.crm_pode_marketing() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_pode_marketing() TO authenticated;

-- Leitura dos registros de marketing de uma ficha por sócio/marketing: nunca as fichas de teste
-- (responsável 'desenvolvedor'). SECURITY DEFINER porque o RLS esconde a ficha e o advogado de
-- quem é marketing; devolve só um booleano e só responde "sim" a sócio/marketing.
CREATE OR REPLACE FUNCTION public.crm_marketing_ve_ficha(p_ficha uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.crm_pode_marketing() AND EXISTS (
    SELECT 1 FROM public.fichas_clientes f
      LEFT JOIN public.advogados r ON r.id = f.advogado_id
     WHERE f.id = p_ficha
       AND (f.advogado_id IS NULL OR r.cargo IN ('advogado', 'socio', 'estagiario')));
$$;
REVOKE ALL ON FUNCTION public.crm_marketing_ve_ficha(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_marketing_ve_ficha(uuid) TO authenticated;
COMMENT ON FUNCTION public.crm_marketing_ve_ficha(uuid) IS
  'Se sócio/marketing pode ler os metadados de marketing da ficha (fichas de teste ficam fora). Usada por políticas RLS. Aviso 0029: intencional.';


-- =====================================================================
-- 2. CONFIGURAÇÃO DAS INTEGRAÇÕES (uma linha; sem segredo nenhum)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_integracoes_ads (
  id                          boolean PRIMARY KEY DEFAULT true CHECK (id),
  meta_pixel_id               text CHECK (meta_pixel_id IS NULL OR meta_pixel_id ~ '^[0-9]{5,20}$'),
  meta_waba_id                text CHECK (meta_waba_id IS NULL OR meta_waba_id ~ '^[0-9]{5,20}$'),
  meta_ativo                  boolean NOT NULL DEFAULT false,
  google_customer_id          text CHECK (google_customer_id IS NULL OR google_customer_id ~ '^[0-9]{10}$'),
  -- Ação de conversão do fechamento (ContractClosed). A do lead qualificado é opcional: sem ela,
  -- o Lead do Google usa a mesma ação (melhor separar, para o lance não misturar os dois).
  google_conversion_action_id text CHECK (google_conversion_action_id IS NULL OR google_conversion_action_id ~ '^[0-9]{1,20}$'),
  google_conversion_action_lead_id text CHECK (google_conversion_action_lead_id IS NULL OR google_conversion_action_lead_id ~ '^[0-9]{1,20}$'),
  google_ativo                boolean NOT NULL DEFAULT false,
  enviar_valor                boolean NOT NULL DEFAULT false,
  atualizado_em               timestamptz NOT NULL DEFAULT now(),
  atualizado_por              uuid REFERENCES public.advogados(id),
  CONSTRAINT integracoes_meta_completa CHECK (NOT meta_ativo OR (meta_pixel_id IS NOT NULL AND meta_waba_id IS NOT NULL)),
  CONSTRAINT integracoes_google_completa CHECK (NOT google_ativo OR (google_customer_id IS NOT NULL AND google_conversion_action_id IS NOT NULL))
);
INSERT INTO public.crm_integracoes_ads (id) VALUES (true) ON CONFLICT (id) DO NOTHING;


-- =====================================================================
-- 3. ATRIBUIÇÃO, PONTE DE CLIQUES E ORIGEM PENDENTE
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_atribuicao_leads (
  ficha_id     uuid PRIMARY KEY REFERENCES public.fichas_clientes(id) ON DELETE CASCADE,
  canal        text NOT NULL CHECK (canal IN ('meta_ads', 'google_ads', 'organico', 'manual')),
  ctwa_clid    text CHECK (ctwa_clid IS NULL OR (ctwa_clid ~ '^[A-Za-z0-9._-]+$' AND char_length(ctwa_clid) <= 500)),
  gclid        text CHECK (gclid IS NULL OR (gclid ~ '^[A-Za-z0-9._-]+$' AND char_length(gclid) <= 300)),
  utm_source   text CHECK (utm_source IS NULL OR (char_length(utm_source) <= 150 AND utm_source !~ '[[:cntrl:]<>"]')),
  utm_medium   text CHECK (utm_medium IS NULL OR (char_length(utm_medium) <= 150 AND utm_medium !~ '[[:cntrl:]<>"]')),
  utm_campaign text CHECK (utm_campaign IS NULL OR (char_length(utm_campaign) <= 150 AND utm_campaign !~ '[[:cntrl:]<>"]')),
  utm_content  text CHECK (utm_content IS NULL OR (char_length(utm_content) <= 150 AND utm_content !~ '[[:cntrl:]<>"]')),
  ad_id        text CHECK (ad_id IS NULL OR ad_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  ad_headline  text CHECK (ad_headline IS NULL OR (char_length(ad_headline) <= 200 AND ad_headline !~ '[[:cntrl:]]')),
  ref_code     text CHECK (ref_code IS NULL OR ref_code ~ '^[A-Z0-9]{6}$'),
  criado_em    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_atribuicao_canal_idx ON public.crm_atribuicao_leads (canal, utm_campaign);

CREATE TABLE IF NOT EXISTS public.crm_ponte_cliques (
  ref_code     text PRIMARY KEY CHECK (ref_code ~ '^[A-Z0-9]{6}$'),
  gclid        text NOT NULL CHECK ((gclid ~ '^[A-Za-z0-9._-]+$' AND char_length(gclid) <= 300)),
  utm_source   text CHECK (utm_source IS NULL OR (char_length(utm_source) <= 150 AND utm_source !~ '[[:cntrl:]<>"]')),
  utm_medium   text CHECK (utm_medium IS NULL OR (char_length(utm_medium) <= 150 AND utm_medium !~ '[[:cntrl:]<>"]')),
  utm_campaign text CHECK (utm_campaign IS NULL OR (char_length(utm_campaign) <= 150 AND utm_campaign !~ '[[:cntrl:]<>"]')),
  utm_content  text CHECK (utm_content IS NULL OR (char_length(utm_content) <= 150 AND utm_content !~ '[[:cntrl:]<>"]')),
  criado_em    timestamptz NOT NULL DEFAULT now(),
  expira_em    timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  usado_em     timestamptz
);
CREATE INDEX IF NOT EXISTS crm_ponte_expira_idx ON public.crm_ponte_cliques (expira_em);

CREATE TABLE IF NOT EXISTS public.crm_atribuicao_pendente (
  telefone     text PRIMARY KEY CHECK (telefone ~ '^55[1-9][0-9]9?[0-9]{8}$'),
  canal        text NOT NULL CHECK (canal IN ('meta_ads', 'google_ads')),
  ctwa_clid    text CHECK (ctwa_clid IS NULL OR (ctwa_clid ~ '^[A-Za-z0-9._-]+$' AND char_length(ctwa_clid) <= 500)),
  gclid        text CHECK (gclid IS NULL OR (gclid ~ '^[A-Za-z0-9._-]+$' AND char_length(gclid) <= 300)),
  utm_source   text CHECK (utm_source IS NULL OR char_length(utm_source) <= 150),
  utm_medium   text CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 150),
  utm_campaign text CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 150),
  utm_content  text CHECK (utm_content IS NULL OR char_length(utm_content) <= 150),
  ad_id        text CHECK (ad_id IS NULL OR ad_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  ad_headline  text CHECK (ad_headline IS NULL OR char_length(ad_headline) <= 200),
  ref_code     text CHECK (ref_code IS NULL OR ref_code ~ '^[A-Z0-9]{6}$'),
  criado_em    timestamptz NOT NULL DEFAULT now(),
  expira_em    timestamptz NOT NULL DEFAULT now() + interval '30 days'
);


-- =====================================================================
-- 4. FILA DE CONVERSÕES E AUDITORIA
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_conversoes_ads (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ficha_id             uuid NOT NULL REFERENCES public.fichas_clientes(id) ON DELETE CASCADE,
  plataforma           text NOT NULL CHECK (plataforma IN ('meta', 'google')),
  click_id             text NOT NULL CHECK ((click_id ~ '^[A-Za-z0-9._-]+$' AND char_length(click_id) <= 500)),
  evento               text NOT NULL CHECK (evento IN ('Lead', 'ContractClosed')),
  valor_conversao      numeric(14,2) CHECK (valor_conversao IS NULL OR valor_conversao >= 0),
  -- Hash determinístico (ficha + evento + plataforma): o mesmo evento nunca entra duas vezes e o
  -- id interno da ficha não vai para fora.
  event_id             text NOT NULL UNIQUE CHECK (event_id ~ '^[a-z]+_[0-9a-f]{32}$'),
  status_envio         text NOT NULL DEFAULT 'pendente'
                       CHECK (status_envio IN ('pendente', 'enviado', 'erro', 'ignorado_sem_configuracao')),
  tentativas           integer NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  -- Só códigos técnicos curtos (ex.: meta_http_400): nunca o corpo da resposta da plataforma.
  erro_tecnico         text CHECK (erro_tecnico IS NULL OR erro_tecnico ~ '^[a-z0-9_]{1,60}$'),
  proxima_tentativa_em timestamptz NOT NULL DEFAULT now(),
  criado_em            timestamptz NOT NULL DEFAULT now(),
  enviado_em           timestamptz
);
CREATE INDEX IF NOT EXISTS crm_conversoes_fila_idx ON public.crm_conversoes_ads (status_envio, proxima_tentativa_em);
CREATE INDEX IF NOT EXISTS crm_conversoes_ficha_idx ON public.crm_conversoes_ads (ficha_id);

CREATE TABLE IF NOT EXISTS public.crm_marketing_auditoria (
  id        bigserial PRIMARY KEY,
  acao      text NOT NULL CHECK (acao IN ('reprocessar', 'configurar')),
  quem      uuid REFERENCES public.advogados(id),
  qtd       integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now()
);


-- =====================================================================
-- 5. RLS E PRIVILÉGIOS
-- =====================================================================
ALTER TABLE public.crm_integracoes_ads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_atribuicao_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_ponte_cliques ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_atribuicao_pendente ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_conversoes_ads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_marketing_auditoria ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_integracoes_ads, public.crm_atribuicao_leads, public.crm_ponte_cliques,
  public.crm_atribuicao_pendente, public.crm_conversoes_ads, public.crm_marketing_auditoria
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.crm_marketing_auditoria_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_integracoes_ads, public.crm_atribuicao_leads, public.crm_ponte_cliques,
  public.crm_atribuicao_pendente, public.crm_conversoes_ads, public.crm_marketing_auditoria TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.crm_marketing_auditoria_id_seq TO service_role;

-- CRM: só leitura (atribuição, fila, auditoria) e edição dos ids não secretos da configuração.
GRANT SELECT ON public.crm_atribuicao_leads, public.crm_conversoes_ads, public.crm_marketing_auditoria,
  public.crm_integracoes_ads TO authenticated;
GRANT UPDATE (meta_pixel_id, meta_waba_id, meta_ativo, google_customer_id, google_conversion_action_id,
              google_conversion_action_lead_id, google_ativo, enviar_valor)
  ON public.crm_integracoes_ads TO authenticated;

-- Atribuição e fila: a equipe que vê a ficha (mesma regra de documentos/financeiro) ou
-- sócio/marketing (sem as fichas de teste). Sem INSERT/UPDATE/DELETE para o CRM.
DROP POLICY IF EXISTS "atribuição: leitura" ON public.crm_atribuicao_leads;
CREATE POLICY "atribuição: leitura" ON public.crm_atribuicao_leads
  FOR SELECT TO authenticated
  USING (public.crm_pode_acessar_ficha_id(ficha_id) OR public.crm_marketing_ve_ficha(ficha_id));

DROP POLICY IF EXISTS "conversões: leitura" ON public.crm_conversoes_ads;
CREATE POLICY "conversões: leitura" ON public.crm_conversoes_ads
  FOR SELECT TO authenticated
  USING (public.crm_pode_acessar_ficha_id(ficha_id) OR public.crm_marketing_ve_ficha(ficha_id));

DROP POLICY IF EXISTS "integrações: leitura" ON public.crm_integracoes_ads;
CREATE POLICY "integrações: leitura" ON public.crm_integracoes_ads
  FOR SELECT TO authenticated USING (public.crm_pode_marketing());
DROP POLICY IF EXISTS "integrações: edição" ON public.crm_integracoes_ads;
CREATE POLICY "integrações: edição" ON public.crm_integracoes_ads
  FOR UPDATE TO authenticated USING (public.crm_pode_marketing()) WITH CHECK (public.crm_pode_marketing());

DROP POLICY IF EXISTS "auditoria de marketing: leitura" ON public.crm_marketing_auditoria;
CREATE POLICY "auditoria de marketing: leitura" ON public.crm_marketing_auditoria
  FOR SELECT TO authenticated USING (public.crm_pode_marketing());

-- crm_ponte_cliques e crm_atribuicao_pendente: RLS sem política = nega tudo (só service_role).
COMMENT ON TABLE public.crm_ponte_cliques IS 'Só servidor (service_role). RLS sem política = nega tudo a anon/authenticated. Aviso 0008: intencional.';
COMMENT ON TABLE public.crm_atribuicao_pendente IS 'Só servidor (service_role). RLS sem política = nega tudo a anon/authenticated. Aviso 0008: intencional.';

-- Carimbo e auditoria da configuração: autoria pelo JWT (o navegador não escolhe atualizado_por).
CREATE OR REPLACE FUNCTION public.crm_integracoes_ads_carimbo()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_eu uuid := public.advogado_atual_id();  -- NULL fora de uma sessão do CRM (ex.: service_role)
BEGIN
  NEW.atualizado_em := now();
  NEW.atualizado_por := coalesce(v_eu, NEW.atualizado_por);
  IF v_eu IS NOT NULL THEN
    INSERT INTO public.crm_marketing_auditoria (acao, quem, qtd) VALUES ('configurar', v_eu, 1);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_integracoes_ads_carimbo ON public.crm_integracoes_ads;
CREATE TRIGGER crm_integracoes_ads_carimbo BEFORE UPDATE ON public.crm_integracoes_ads
  FOR EACH ROW EXECUTE FUNCTION public.crm_integracoes_ads_carimbo();
REVOKE EXECUTE ON FUNCTION public.crm_integracoes_ads_carimbo() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 6. ENFILEIRAMENTO DE CONVERSÕES (lógica única, chamada pelos dois gatilhos)
-- Lead qualificado = chegou a horário confirmado ou etapa posterior. Fechamento = cliente ativo.
-- Ficha de teste (responsável 'desenvolvedor') nunca gera conversão.
-- SECURITY INVOKER: roda com o dono dos gatilhos SECURITY DEFINER que a chamam; ninguém mais executa.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_conversao_avaliar(p_ficha uuid, p_etapa_antiga text, p_etapa_nova text)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_qualificadas text[] := ARRAY['horario_confirmado', 'diagnostico_ofertado', 'diagnostico_pago',
                                 'em_analise', 'proposta', 'cliente_ativo'];
  v_eventos text[] := '{}';
  v_evento text;
  v_cargo text;
  v_valor numeric(14,2);
  a public.crm_atribuicao_leads%ROWTYPE;
  v_n integer := 0;
  v_alvo record;
BEGIN
  IF p_etapa_nova = ANY(v_qualificadas) AND NOT (coalesce(p_etapa_antiga, '') = ANY(v_qualificadas)) THEN
    v_eventos := v_eventos || 'Lead'::text;
  END IF;
  IF p_etapa_nova = 'cliente_ativo' AND coalesce(p_etapa_antiga, '') <> 'cliente_ativo' THEN
    v_eventos := v_eventos || 'ContractClosed'::text;
  END IF;
  IF cardinality(v_eventos) = 0 THEN RETURN 0; END IF;

  SELECT r.cargo INTO v_cargo FROM public.fichas_clientes f
    LEFT JOIN public.advogados r ON r.id = f.advogado_id WHERE f.id = p_ficha;
  IF v_cargo = 'desenvolvedor' THEN RETURN 0; END IF;

  SELECT * INTO a FROM public.crm_atribuicao_leads WHERE ficha_id = p_ficha;
  IF NOT FOUND OR (a.ctwa_clid IS NULL AND a.gclid IS NULL) THEN RETURN 0; END IF;

  FOREACH v_evento IN ARRAY v_eventos LOOP
    v_valor := NULL;
    IF v_evento = 'ContractClosed' THEN
      SELECT sum(c.valor_total) INTO v_valor FROM public.fin_contratos c
       WHERE c.ficha_id = p_ficha AND NOT c.cancelado AND c.tipo IN ('honorarios', 'exito');
    END IF;
    FOR v_alvo IN
      SELECT 'meta'::text AS plataforma, a.ctwa_clid AS click_id WHERE a.ctwa_clid IS NOT NULL
      UNION ALL
      SELECT 'google'::text, a.gclid WHERE a.gclid IS NOT NULL
    LOOP
      INSERT INTO public.crm_conversoes_ads (ficha_id, plataforma, click_id, evento, valor_conversao, event_id)
      VALUES (p_ficha, v_alvo.plataforma, v_alvo.click_id, v_evento, v_valor,
              lower(v_evento) || '_' || left(encode(sha256(convert_to(p_ficha::text || ':' || v_evento || ':' || v_alvo.plataforma, 'UTF8')), 'hex'), 32))
      ON CONFLICT (event_id) DO NOTHING;
      IF FOUND THEN v_n := v_n + 1; END IF;
    END LOOP;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_conversao_avaliar(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- 6.1 Ficha nova: liga a origem pendente (pelo telefone) ou marca orgânico/manual; e, se a ficha
-- já nasce qualificada (o bot cria fichas 'agendado'), enfileira a conversão.
CREATE OR REPLACE FUNCTION public.crm_atribuicao_na_ficha()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.crm_atribuicao_pendente%ROWTYPE;
BEGIN
  BEGIN
    SELECT * INTO p FROM public.crm_atribuicao_pendente
     WHERE telefone = NEW.telefone AND expira_em > now();
    IF FOUND THEN
      INSERT INTO public.crm_atribuicao_leads (ficha_id, canal, ctwa_clid, gclid, utm_source, utm_medium,
                                               utm_campaign, utm_content, ad_id, ad_headline, ref_code)
      VALUES (NEW.id, p.canal, p.ctwa_clid, p.gclid, p.utm_source, p.utm_medium, p.utm_campaign,
              p.utm_content, p.ad_id, p.ad_headline, p.ref_code)
      ON CONFLICT (ficha_id) DO NOTHING;
      DELETE FROM public.crm_atribuicao_pendente WHERE telefone = NEW.telefone;
    ELSE
      INSERT INTO public.crm_atribuicao_leads (ficha_id, canal)
      VALUES (NEW.id, CASE WHEN NEW.origem_cadastro = 'manual_crm' THEN 'manual' ELSE 'organico' END)
      ON CONFLICT (ficha_id) DO NOTHING;
    END IF;
    PERFORM public.crm_conversao_avaliar(NEW.id, NULL, NEW.etapa_funil);
  EXCEPTION WHEN OTHERS THEN
    -- A ficha é gravada de qualquer jeito. Só o código do erro, sem dado do cliente.
    RAISE WARNING 'crm_atribuicao_na_ficha falhou (SQLSTATE %)', SQLSTATE;
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS crm_atribuicao_na_ficha ON public.fichas_clientes;
CREATE TRIGGER crm_atribuicao_na_ficha AFTER INSERT ON public.fichas_clientes
  FOR EACH ROW EXECUTE FUNCTION public.crm_atribuicao_na_ficha();
REVOKE EXECUTE ON FUNCTION public.crm_atribuicao_na_ficha() FROM PUBLIC, anon, authenticated;

-- 6.2 Mudança de etapa (pela tela, pelo bot via status ou pelo 1º pagamento).
CREATE OR REPLACE FUNCTION public.crm_conversao_na_etapa()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.etapa_funil IS DISTINCT FROM OLD.etapa_funil THEN
    BEGIN
      PERFORM public.crm_conversao_avaliar(NEW.id, OLD.etapa_funil, NEW.etapa_funil);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'crm_conversao_na_etapa falhou (SQLSTATE %)', SQLSTATE;
    END;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS crm_conversao_na_etapa ON public.fichas_clientes;
CREATE TRIGGER crm_conversao_na_etapa AFTER UPDATE OF etapa_funil, status_atendimento ON public.fichas_clientes
  FOR EACH ROW EXECUTE FUNCTION public.crm_conversao_na_etapa();
REVOKE EXECUTE ON FUNCTION public.crm_conversao_na_etapa() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 7. RPCs DO CRM (sócio e marketing_digital)
-- =====================================================================
-- 7.1 Painel: só agregados. Nenhum nome, telefone, relato, área ou id de ficha sai daqui.
CREATE OR REPLACE FUNCTION public.crm_marketing_painel(p_inicio timestamptz, p_fim timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v jsonb;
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
           coalesce(a.canal, CASE WHEN f.origem_cadastro = 'manual_crm' THEN 'manual' ELSE 'organico' END) AS canal,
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
    'por_canal', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                     'canal', s.canal, 'leads', s.leads, 'qualificados', s.qualificados,
                     'fechados', s.fechados, 'valor_fechado', s.valor) ORDER BY s.leads DESC), '[]'::jsonb)
                    FROM (SELECT canal, count(*) AS leads, count(*) FILTER (WHERE qualificado) AS qualificados,
                                 count(*) FILTER (WHERE fechado) AS fechados, sum(valor) AS valor
                            FROM leads GROUP BY canal) s),
    'por_campanha', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'canal', s.canal, 'campanha', s.campanha, 'anuncio', s.ad_id, 'leads', s.leads,
                        'qualificados', s.qualificados, 'fechados', s.fechados, 'valor_fechado', s.valor)
                        ORDER BY s.leads DESC, s.campanha), '[]'::jsonb)
                       FROM (SELECT canal, campanha, ad_id, count(*) AS leads,
                                    count(*) FILTER (WHERE qualificado) AS qualificados,
                                    count(*) FILTER (WHERE fechado) AS fechados, sum(valor) AS valor
                               FROM leads WHERE canal IN ('meta_ads', 'google_ads')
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
COMMENT ON FUNCTION public.crm_marketing_painel(timestamptz, timestamptz) IS
  'Métricas agregadas de marketing (sem PII nem relato), só para sócio e marketing_digital. Aviso 0029: intencional (valida o chamador por dentro).';

-- 7.2 Reprocessar disparos com erro/sem configuração (todos, com p_ids NULL, ou os escolhidos).
-- Auditado e limitado a 20 chamadas por pessoa por hora.
CREATE OR REPLACE FUNCTION public.crm_conversoes_reprocessar(p_ids uuid[] DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_eu uuid := public.advogado_atual_id(); v_n integer;
BEGIN
  IF v_eu IS NULL OR NOT public.crm_pode_marketing() THEN
    RAISE EXCEPTION 'Reprocessamento disponível só para sócios e marketing digital.'
      USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;
  IF p_ids IS NOT NULL AND cardinality(p_ids) > 200 THEN
    RAISE EXCEPTION 'Escolha no máximo 200 disparos por vez.' USING ERRCODE = '22023', HINT = 'crm_lote_grande';
  END IF;
  IF (SELECT count(*) FROM public.crm_marketing_auditoria
       WHERE quem = v_eu AND acao = 'reprocessar' AND criado_em > now() - interval '1 hour') >= 20 THEN
    RAISE EXCEPTION 'Limite de 20 reprocessamentos por hora atingido.' USING ERRCODE = '54000', HINT = 'crm_limite';
  END IF;

  WITH alvo AS (
    SELECT c.id FROM public.crm_conversoes_ads c
     WHERE c.status_envio IN ('erro', 'ignorado_sem_configuracao')
       AND (p_ids IS NULL OR c.id = ANY(p_ids))
       AND public.crm_marketing_ve_ficha(c.ficha_id)
     LIMIT 500
  )
  UPDATE public.crm_conversoes_ads c
     SET status_envio = 'pendente', tentativas = 0, erro_tecnico = NULL, proxima_tentativa_em = now()
    FROM alvo WHERE c.id = alvo.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.crm_marketing_auditoria (acao, quem, qtd) VALUES ('reprocessar', v_eu, v_n);
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_conversoes_reprocessar(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_conversoes_reprocessar(uuid[]) TO authenticated;
COMMENT ON FUNCTION public.crm_conversoes_reprocessar(uuid[]) IS
  'Devolve à fila disparos com erro/sem configuração. Só sócio e marketing_digital; auditado; 20/h. Aviso 0029: intencional.';


-- =====================================================================
-- 8. RPCs SÓ DA SERVICE_ROLE (Edge Functions). SECURITY INVOKER: a service_role já tem acesso.
-- =====================================================================
-- 8.1 Landing page → código curto. false = código já existe (a Edge sorteia outro).
CREATE OR REPLACE FUNCTION public.crm_ads_criar_ponte(p_ref text, p_gclid text, p_utm_source text,
  p_utm_medium text, p_utm_campaign text, p_utm_content text)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM public.crm_ponte_cliques WHERE expira_em < now() - interval '1 day';
  INSERT INTO public.crm_ponte_cliques (ref_code, gclid, utm_source, utm_medium, utm_campaign, utm_content)
  VALUES (upper(p_ref), p_gclid, nullif(p_utm_source, ''), nullif(p_utm_medium, ''),
          nullif(p_utm_campaign, ''), nullif(p_utm_content, ''))
  ON CONFLICT (ref_code) DO NOTHING;
  RETURN FOUND;
END;
$$;

-- 8.2 meta-webhook → origem da conversa (anúncio Click-to-WhatsApp e/ou código [Ref: XXXXXX]).
-- Se a ficha do telefone já existe, nada muda (a origem é a do primeiro atendimento).
CREATE OR REPLACE FUNCTION public.crm_ads_registrar_contato(p_telefone text, p_ctwa_clid text,
  p_ad_id text, p_headline text, p_ref_code text)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tel  text := regexp_replace(coalesce(p_telefone, ''), '[^0-9]', '', 'g');
  v_clid text := nullif(btrim(coalesce(p_ctwa_clid, '')), '');
  v_ad   text := nullif(btrim(coalesce(p_ad_id, '')), '');
  v_head text := nullif(left(btrim(regexp_replace(coalesce(p_headline, ''), '[[:cntrl:]]+', ' ', 'g')), 200), '');
  v_ref  text := upper(nullif(btrim(coalesce(p_ref_code, '')), ''));
  p public.crm_ponte_cliques%ROWTYPE;
BEGIN
  IF v_tel !~ '^55[1-9][0-9]9?[0-9]{8}$' THEN RETURN 'telefone_invalido'; END IF;
  IF v_clid IS NOT NULL AND NOT (v_clid ~ '^[A-Za-z0-9._-]+$' AND char_length(v_clid) <= 500) THEN v_clid := NULL; END IF;
  IF v_ad IS NOT NULL AND v_ad !~ '^[A-Za-z0-9_-]{1,64}$' THEN v_ad := NULL; END IF;
  IF v_ref IS NOT NULL AND v_ref ~ '^[A-Z0-9]{6}$' THEN
    UPDATE public.crm_ponte_cliques SET usado_em = coalesce(usado_em, now())
     WHERE ref_code = v_ref AND expira_em > now()
    RETURNING * INTO p;
  END IF;
  IF v_clid IS NULL AND p.ref_code IS NULL THEN RETURN 'sem_origem'; END IF;
  IF EXISTS (SELECT 1 FROM public.fichas_clientes f WHERE f.telefone = v_tel) THEN RETURN 'ficha_existente'; END IF;

  INSERT INTO public.crm_atribuicao_pendente AS x (telefone, canal, ctwa_clid, gclid, utm_source, utm_medium,
                                                   utm_campaign, utm_content, ad_id, ad_headline, ref_code)
  VALUES (v_tel, CASE WHEN v_clid IS NOT NULL THEN 'meta_ads' ELSE 'google_ads' END, v_clid, p.gclid,
          p.utm_source, p.utm_medium, p.utm_campaign, p.utm_content, v_ad, v_head, p.ref_code)
  ON CONFLICT (telefone) DO UPDATE SET
    canal = CASE WHEN coalesce(EXCLUDED.ctwa_clid, x.ctwa_clid) IS NOT NULL THEN 'meta_ads' ELSE 'google_ads' END,
    ctwa_clid = coalesce(EXCLUDED.ctwa_clid, x.ctwa_clid),
    gclid = coalesce(EXCLUDED.gclid, x.gclid),
    utm_source = coalesce(EXCLUDED.utm_source, x.utm_source),
    utm_medium = coalesce(EXCLUDED.utm_medium, x.utm_medium),
    utm_campaign = coalesce(EXCLUDED.utm_campaign, x.utm_campaign),
    utm_content = coalesce(EXCLUDED.utm_content, x.utm_content),
    ad_id = coalesce(EXCLUDED.ad_id, x.ad_id),
    ad_headline = coalesce(EXCLUDED.ad_headline, x.ad_headline),
    ref_code = coalesce(EXCLUDED.ref_code, x.ref_code),
    criado_em = now(), expira_em = now() + interval '30 days';
  RETURN 'registrado';
END;
$$;

-- 8.3 Worker de disparo: reserva um lote (5 min) para duas execuções não pegarem o mesmo evento.
CREATE OR REPLACE FUNCTION public.crm_conversoes_retirar(p_limite integer)
RETURNS TABLE (id uuid, plataforma text, click_id text, evento text, valor_conversao numeric,
               event_id text, criado_em timestamptz)
LANGUAGE sql SET search_path = '' AS $$
  WITH alvo AS (
    SELECT c.id FROM public.crm_conversoes_ads c
     WHERE c.status_envio = 'pendente' AND c.proxima_tentativa_em <= now()
     ORDER BY c.proxima_tentativa_em
     LIMIT least(greatest(coalesce(p_limite, 50), 1), 200)
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.crm_conversoes_ads c SET proxima_tentativa_em = now() + interval '5 minutes'
    FROM alvo WHERE c.id = alvo.id
  RETURNING c.id, c.plataforma, c.click_id, c.evento, c.valor_conversao, c.event_id, c.criado_em;
$$;

-- 8.4 Resultado de um disparo. 'reagendar' = falha temporária (limite, 5xx, tempo): até 6 tentativas.
CREATE OR REPLACE FUNCTION public.crm_conversoes_concluir(p_id uuid, p_resultado text, p_erro text)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_erro text := CASE WHEN p_erro ~ '^[a-z0-9_]{1,60}$' THEN p_erro END;
BEGIN
  IF p_resultado = 'enviado' THEN
    UPDATE public.crm_conversoes_ads SET status_envio = 'enviado', enviado_em = now(), erro_tecnico = NULL,
           tentativas = tentativas + 1 WHERE id = p_id;
  ELSIF p_resultado IN ('erro', 'ignorado_sem_configuracao') THEN
    UPDATE public.crm_conversoes_ads SET status_envio = p_resultado, erro_tecnico = v_erro,
           tentativas = tentativas + CASE WHEN p_resultado = 'erro' THEN 1 ELSE 0 END WHERE id = p_id;
  ELSIF p_resultado = 'reagendar' THEN
    UPDATE public.crm_conversoes_ads SET
           tentativas = tentativas + 1, erro_tecnico = v_erro,
           status_envio = CASE WHEN tentativas + 1 >= 6 THEN 'erro' ELSE 'pendente' END,
           proxima_tentativa_em = now() + make_interval(mins => 5 * (2 ^ least(tentativas, 6))::int)
     WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Resultado inválido.' USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_ads_criar_ponte(text, text, text, text, text, text),
  public.crm_ads_registrar_contato(text, text, text, text, text),
  public.crm_conversoes_retirar(integer),
  public.crm_conversoes_concluir(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_ads_criar_ponte(text, text, text, text, text, text),
  public.crm_ads_registrar_contato(text, text, text, text, text),
  public.crm_conversoes_retirar(integer),
  public.crm_conversoes_concluir(uuid, text, text)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
