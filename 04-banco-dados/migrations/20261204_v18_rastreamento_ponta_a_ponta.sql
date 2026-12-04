-- Dias & Fernandes | CRM v18 — Rastreamento de leads de ponta a ponta, qualificação estruturada
-- e acesso do gestor de marketing | 2026-12-04
--
-- PRÉ-REQUISITOS: v16 e v17. Incremental e REAPLICÁVEL (rodar de novo recria funções e views
-- sem mexer nos dados).
--
-- O QUE FAZ
--   * fichas_clientes: idade_lead, qualificacao_dados (jsonb, só chaves conhecidas),
--     status_qualificacao (pendente | qualificado | indicacao_terceiro | sem_interesse) e
--     melhor_horario_contato (manha | tarde | agora). Um gatilho normaliza os dados e DERIVA
--     status, idade e horário de qualificacao_dados: ninguém grava um status incoerente.
--     Gravação só pelo servidor (formulário, bot, RPCs): as colunas ficam FORA do GRANT de UPDATE.
--   * advogados.telefone_whatsapp: número do advogado para o aviso de lead novo. O aviso usa
--     primeiro o WhatsApp de "Disponibilidade & notificações" (advogado_preferencias, v15).
--   * crm_formulario_perguntas.campo: "salvar como" (idade, razão social, dados do processo...).
--   * crm_templates_qualificacao: roteiro de qualificação; semente "execucao_fiscal".
--   * crm_rastreamento_leads() + vw_rastreamento_ponta_a_ponta: jornada completa do lead (origem,
--     campanha, UTMs, IDs de clique, perfil, qualificação, responsável, etapa, conversão Ads).
--     vw_marketing_leads_advogados e vw_resumo_marketing_advogados (v16) passam a usar a mesma base.
--   * crm_form_enviar(sessão, respostas, slug, qualificação): cópia LITERAL da v16 + qualificação
--     estruturada + bloco "notificar" (WhatsApp do advogado responsável) para a Edge.
--   * crm_qualificacao_registrar(telefone, dados): o bot (n8n) grava a qualificação da conversa.
--
-- ACESSO (LGPD/OAB)
--   * marketing_digital passa a ver a JORNADA dos leads reais (nome, telefone, origem, perfil,
--     qualificação, etapa, conversão) pelas views. NÃO vê relato (resumo_fatos), CPF, conversas,
--     documentos, cadastro nem financeiro: a tabela fichas_clientes continua fechada para esse
--     cargo (o RLS filtra linhas, não colunas). Fichas de conta desenvolvedor nunca aparecem.
--   * desenvolvedor continua isolado (só os próprios registros de teste); anon não lê nada.
--   * As views são security_invoker sobre funções SECURITY DEFINER que filtram pelo cargo do JWT
--     (crm_cargo_atual / crm_pode_acessar_ficha_id). Aviso 0029: intencional.
-- NÃO MUDA: pode_acessar_ficha, políticas de fichas_clientes, GRANT de UPDATE da v9, dfu_*.
BEGIN;

DO $crm18_preflight$
BEGIN
  IF to_regprocedure('public.crm_adicionar_lead_advogado(text, text, text, text, text, text, text, uuid)') IS NULL
     OR to_regprocedure('public.crm_form_enviar(text, jsonb, text)') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique a v16 (20261203_v16_leads_por_advogado.sql) e a v17 antes.';
  END IF;
END $crm18_preflight$;


-- =====================================================================
-- 1. COLUNAS
-- =====================================================================
ALTER TABLE public.fichas_clientes ADD COLUMN IF NOT EXISTS idade_lead integer;
ALTER TABLE public.fichas_clientes ADD COLUMN IF NOT EXISTS qualificacao_dados jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.fichas_clientes ADD COLUMN IF NOT EXISTS status_qualificacao text NOT NULL DEFAULT 'pendente';
ALTER TABLE public.fichas_clientes ADD COLUMN IF NOT EXISTS melhor_horario_contato text;
ALTER TABLE public.advogados ADD COLUMN IF NOT EXISTS telefone_whatsapp text;
ALTER TABLE public.crm_formulario_perguntas ADD COLUMN IF NOT EXISTS campo text;

DO $crm18_checks$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fichas_idade_lead_valida') THEN
    ALTER TABLE public.fichas_clientes ADD CONSTRAINT fichas_idade_lead_valida
      CHECK (idade_lead IS NULL OR idade_lead BETWEEN 14 AND 120);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fichas_qualificacao_objeto') THEN
    ALTER TABLE public.fichas_clientes ADD CONSTRAINT fichas_qualificacao_objeto
      CHECK (jsonb_typeof(qualificacao_dados) = 'object' AND pg_column_size(qualificacao_dados) <= 8192);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fichas_status_qualificacao_valido') THEN
    ALTER TABLE public.fichas_clientes ADD CONSTRAINT fichas_status_qualificacao_valido
      CHECK (status_qualificacao IN ('pendente', 'qualificado', 'indicacao_terceiro', 'sem_interesse'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fichas_melhor_horario_valido') THEN
    ALTER TABLE public.fichas_clientes ADD CONSTRAINT fichas_melhor_horario_valido
      CHECK (melhor_horario_contato IS NULL OR melhor_horario_contato IN ('manha', 'tarde', 'agora'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'advogados_telefone_whatsapp_valido') THEN
    ALTER TABLE public.advogados ADD CONSTRAINT advogados_telefone_whatsapp_valido
      CHECK (telefone_whatsapp IS NULL OR telefone_whatsapp ~ '^55[1-9][0-9]9?[0-9]{8}$') NOT VALID;
    IF NOT EXISTS (SELECT 1 FROM public.advogados WHERE telefone_whatsapp IS NOT NULL AND telefone_whatsapp !~ '^55[1-9][0-9]9?[0-9]{8}$') THEN
      ALTER TABLE public.advogados VALIDATE CONSTRAINT advogados_telefone_whatsapp_valido;
    ELSE
      RAISE NOTICE 'Há telefone_whatsapp fora do formato 55+DDD+número em advogados; o CHECK vale só para gravações novas.';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'perguntas_campo_valido') THEN
    ALTER TABLE public.crm_formulario_perguntas ADD CONSTRAINT perguntas_campo_valido
      CHECK (campo IS NULL OR (tipo NOT IN ('nome', 'telefone') AND campo IN (
        'idade', 'razao_social', 'cidade', 'eh_responsavel', 'nome_responsavel_terceiro',
        'telefone_responsavel_terceiro', 'numero_processo', 'tribunal', 'exequente', 'data_distribuicao',
        'valor_causa', 'situacao_citacao', 'conhecimento_previo', 'interesse_analise', 'melhor_horario')));
  END IF;
END $crm18_checks$;
CREATE UNIQUE INDEX IF NOT EXISTS perguntas_campo_unico ON public.crm_formulario_perguntas (formulario_id, campo) WHERE campo IS NOT NULL;
CREATE INDEX IF NOT EXISTS fichas_status_qualificacao_idx ON public.fichas_clientes (status_qualificacao);

COMMENT ON COLUMN public.fichas_clientes.qualificacao_dados IS
  'v18: qualificação estruturada (só chaves conhecidas, normalizadas por crm_qualificacao_normalizar). Sem CPF/CNPJ. Gravação só pelo servidor.';
COMMENT ON COLUMN public.advogados.telefone_whatsapp IS
  'v18: WhatsApp do advogado para o aviso de lead novo (55+DDD+número). O de advogado_preferencias tem prioridade.';


-- =====================================================================
-- 2. QUALIFICAÇÃO: normalização, status e resumo (funções puras, sem acesso a tabela)
-- =====================================================================
-- Só chaves conhecidas. Rótulos dos botões viram códigos ("Sou o responsável" -> sim). Texto livre
-- sem controle/< >, até 150 caracteres e com CPF/CNPJ mascarado. Idempotente.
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
      v := regexp_replace(v, '[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}', '[documento removido]', 'g');
      v := regexp_replace(v, '[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}', '[documento removido]', 'g');
      o := o || jsonb_build_object(k, left(v, 150));
    END IF;
  END LOOP;
  RETURN o;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_qualificacao_status(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p->>'eh_responsavel' = 'sem_interesse' THEN 'sem_interesse'
    WHEN p->>'eh_responsavel' = 'nao' THEN 'indicacao_terceiro'
    WHEN p->>'conhecimento_previo' = 'falar_especialista' OR p->>'interesse_analise' = 'sim'
         OR p->>'melhor_horario' IN ('manha', 'tarde', 'agora') THEN 'qualificado'
    ELSE 'pendente' END;
$$;

-- Texto legível que vai para o fim do resumo da ficha (só para a equipe jurídica).
CREATE OR REPLACE FUNCTION public.crm_qualificacao_resumo(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    E'\n\nPerfil e qualificação (' || CASE public.crm_qualificacao_status(p)
        WHEN 'qualificado' THEN 'qualificado' WHEN 'indicacao_terceiro' THEN 'indicou outra pessoa'
        WHEN 'sem_interesse' THEN 'sem interesse' ELSE 'pendente' END || '):'
    || string_agg(E'\n• ' || x.rotulo || ': ' || x.valor, '' ORDER BY x.ordem), '')
    FROM (VALUES
      (1, 'Idade', p->>'idade'),
      (2, 'Empresa (razão social)', p->>'razao_social'),
      (3, 'Cidade', p->>'cidade'),
      (4, 'É o responsável', CASE p->>'eh_responsavel' WHEN 'sim' THEN 'Sim' WHEN 'nao' THEN 'Não (indicou outra pessoa)'
                                                     WHEN 'sem_interesse' THEN 'Não tem interesse' END),
      (5, 'Responsável indicado', p->>'nome_responsavel_terceiro'),
      (6, 'Telefone do responsável indicado', p->>'telefone_responsavel_terceiro'),
      (7, 'Processo', p->>'numero_processo'),
      (8, 'Tribunal', p->>'tribunal'),
      (9, 'Exequente', p->>'exequente'),
      (10, 'Distribuição', p->>'data_distribuicao'),
      (11, 'Valor da causa', p->>'valor_causa'),
      (12, 'Citação', p->>'situacao_citacao'),
      (13, 'Já sabia do processo', CASE p->>'conhecimento_previo' WHEN 'ja_sabia' THEN 'Sim' WHEN 'nao_sabia' THEN 'Não'
                                                                 WHEN 'falar_especialista' THEN 'Quer falar com especialista' END),
      (14, 'Quer a análise', CASE p->>'interesse_analise' WHEN 'sim' THEN 'Sim' WHEN 'agora_nao' THEN 'Agora não' END),
      (15, 'Melhor horário', CASE p->>'melhor_horario' WHEN 'manha' THEN 'Manhã' WHEN 'tarde' THEN 'Tarde' WHEN 'agora' THEN 'Agora' END)
    ) x(ordem, rotulo, valor)
   WHERE x.valor IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.crm_qualificacao_normalizar(jsonb), public.crm_qualificacao_status(jsonb),
  public.crm_qualificacao_resumo(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_qualificacao_normalizar(jsonb), public.crm_qualificacao_status(jsonb),
  public.crm_qualificacao_resumo(jsonb) TO authenticated, service_role;

-- Gatilho: normaliza e deriva status/idade/horário sempre que a qualificação é gravada.
CREATE OR REPLACE FUNCTION public.crm_fichas_qualificacao()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.qualificacao_dados := public.crm_qualificacao_normalizar(NEW.qualificacao_dados);
  NEW.status_qualificacao := public.crm_qualificacao_status(NEW.qualificacao_dados);
  NEW.idade_lead := coalesce((NEW.qualificacao_dados->>'idade')::int, NEW.idade_lead);
  NEW.melhor_horario_contato := coalesce(NEW.qualificacao_dados->>'melhor_horario', NEW.melhor_horario_contato);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_fichas_qualificacao ON public.fichas_clientes;
CREATE TRIGGER crm_fichas_qualificacao BEFORE INSERT OR UPDATE OF qualificacao_dados ON public.fichas_clientes
  FOR EACH ROW EXECUTE FUNCTION public.crm_fichas_qualificacao();
REVOKE ALL ON FUNCTION public.crm_fichas_qualificacao() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 3. TEMPLATES DE QUALIFICAÇÃO (roteiro do bot / do atendimento)
-- Leitura: quem tem perfil ativo. Escrita: só service_role (semente nesta migração).
-- Texto sóbrio (OAB): sem promessa de resultado, sem valores de honorários.
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_templates_qualificacao (
  slug          text PRIMARY KEY CHECK (slug ~ '^[a-z0-9_]{3,60}$'),
  nome          text NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 3 AND 120),
  area_juridica text NOT NULL CHECK (area_juridica IN ('trabalhista', 'empresarial', 'civil', 'cartorario_reurb', 'previdenciario', 'tributario')),
  variaveis     text[] NOT NULL DEFAULT '{}',
  fluxo         jsonb NOT NULL CHECK (jsonb_typeof(fluxo) = 'object'),
  ativo         boolean NOT NULL DEFAULT true,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.crm_templates_qualificacao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_templates_qualificacao FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_templates_qualificacao TO service_role;
GRANT SELECT ON public.crm_templates_qualificacao TO authenticated;
DROP POLICY IF EXISTS "templates de qualificação: equipe lê" ON public.crm_templates_qualificacao;
CREATE POLICY "templates de qualificação: equipe lê" ON public.crm_templates_qualificacao
  FOR SELECT TO authenticated USING (public.crm_cargo_atual() IS NOT NULL);

INSERT INTO public.crm_templates_qualificacao (slug, nome, area_juridica, variaveis, fluxo)
VALUES ('execucao_fiscal', 'Qualificação — Execução Fiscal', 'tributario',
  ARRAY['saudacao', 'saudacao_curta', 'nome_atendente', 'nome_empresa', 'nome_contato', 'telefone_contato',
        'razao_social', 'tribunal', 'numero_processo', 'exequente', 'data_distribuicao', 'valor_causa',
        'situacao_citacao', 'horario_escolhido'],
  $fluxo${
    "versao": 1,
    "inicio": "abertura",
    "etapas": {
      "abertura": {
        "mensagem": "{saudacao}! Aqui é {nome_atendente}, do {nome_empresa}. Falo com a pessoa responsável pela {razao_social}?",
        "campo": "eh_responsavel",
        "opcoes": [
          {"rotulo": "Sou o responsável", "valor": "sim", "proxima": "dados_processo"},
          {"rotulo": "Não sou o responsável", "valor": "nao", "proxima": "contato_terceiro"},
          {"rotulo": "Não tenho interesse", "valor": "sem_interesse", "proxima": "encerramento_sem_interesse"}
        ]
      },
      "contato_terceiro": {
        "mensagem": "Sem problema. Pode me passar o nome e o telefone de quem cuida desse assunto na {razao_social}?",
        "coleta": ["nome_responsavel_terceiro", "telefone_responsavel_terceiro"],
        "status": "indicacao_terceiro",
        "proxima": "encerramento_terceiro"
      },
      "dados_processo": {
        "mensagem": "Obrigado, {nome_contato}. Consta em consulta pública um processo de execução fiscal em nome da {razao_social}:\n• Processo: {numero_processo}\n• Tribunal: {tribunal}\n• Exequente: {exequente}\n• Distribuição: {data_distribuicao}\n• Valor da causa: {valor_causa}\n• Citação: {situacao_citacao}\nA empresa já tinha conhecimento desse processo?",
        "campo": "conhecimento_previo",
        "opcoes": [
          {"rotulo": "Sim, já sabia", "valor": "ja_sabia", "proxima": "oferta_analise"},
          {"rotulo": "Não sabia", "valor": "nao_sabia", "proxima": "oferta_analise"},
          {"rotulo": "Falar com especialista", "valor": "falar_especialista", "proxima": "horario"}
        ]
      },
      "oferta_analise": {
        "mensagem": "Um advogado da área pode fazer uma análise inicial do processo, sem compromisso, para explicar a situação e os caminhos possíveis. Quer agendar esse contato?",
        "campo": "interesse_analise",
        "opcoes": [
          {"rotulo": "Sim, quero", "valor": "sim", "proxima": "horario"},
          {"rotulo": "Agora não", "valor": "agora_nao", "proxima": "encerramento_agora_nao"}
        ]
      },
      "horario": {
        "mensagem": "Qual o melhor horário para o advogado falar com você?",
        "campo": "melhor_horario",
        "opcoes": [
          {"rotulo": "Manhã", "valor": "manha", "proxima": "confirmacao"},
          {"rotulo": "Tarde", "valor": "tarde", "proxima": "confirmacao"},
          {"rotulo": "Agora", "valor": "agora", "proxima": "confirmacao"}
        ],
        "status": "qualificado"
      },
      "confirmacao": {
        "mensagem": "Combinado, {nome_contato}. Um advogado da área vai entrar em contato {horario_escolhido} pelo número {telefone_contato}. Obrigado!",
        "fim": true
      },
      "encerramento_terceiro": {
        "mensagem": "Obrigado pela ajuda! Vamos falar com a pessoa indicada. {saudacao_curta}!",
        "fim": true
      },
      "encerramento_sem_interesse": {
        "mensagem": "Entendido, obrigado pelo retorno. Não vamos mais enviar mensagens sobre esse assunto. {saudacao_curta}!",
        "status": "sem_interesse",
        "fim": true
      },
      "encerramento_agora_nao": {
        "mensagem": "Tudo bem. Se precisar, é só responder esta mensagem. {saudacao_curta}!",
        "fim": true
      }
    },
    "status": {
      "qualificado": "Falar com especialista, aceitar a análise ou escolher um horário.",
      "indicacao_terceiro": "Não é o responsável e indicou outra pessoa.",
      "sem_interesse": "Disse que não tem interesse.",
      "pendente": "Ainda sem resposta suficiente."
    }
  }$fluxo$::jsonb)
ON CONFLICT (slug) DO UPDATE SET nome = EXCLUDED.nome, area_juridica = EXCLUDED.area_juridica,
  variaveis = EXCLUDED.variaveis, fluxo = EXCLUDED.fluxo, atualizado_em = now();


-- =====================================================================
-- 4. RASTREAMENTO DE PONTA A PONTA
-- Função SECURITY DEFINER que filtra pelo cargo do JWT (o marketing não tem RLS em fichas):
--   * marketing_digital: fichas da equipe real e sem responsável (nunca as de desenvolvedor);
--   * demais cargos: exatamente o que já veem (crm_pode_acessar_ficha_id); sem perfil: nada.
-- Nunca devolve resumo_fatos (relato) nem cpf.
-- =====================================================================
DROP VIEW IF EXISTS public.vw_resumo_marketing_advogados;
DROP VIEW IF EXISTS public.vw_marketing_leads_advogados;
DROP VIEW IF EXISTS public.vw_rastreamento_ponta_a_ponta;
DROP FUNCTION IF EXISTS public.crm_resumo_leads_advogados();
DROP FUNCTION IF EXISTS public.crm_rastreamento_leads();

CREATE FUNCTION public.crm_rastreamento_leads()
RETURNS TABLE (
  ficha_id uuid, advogado_id uuid, advogado_nome text, advogado_slug text, advogado_cargo text,
  nome_cliente text, telefone text, area text, tipo_caso text, etapa text, status text,
  criado_em timestamptz, atualizado_em timestamptz,
  origem_cadastro text, canal text, utm_source text, utm_medium text, utm_campaign text, utm_content text,
  ad_id text, ad_headline text, gclid text, fbclid text, ctwa_clid text, ref_code text,
  formulario_titulo text, advogado_campanha_id uuid,
  idade_lead integer, razao_social text, status_qualificacao text, melhor_horario_contato text, qualificacao_dados jsonb,
  qualificado boolean, convertido boolean, ativo boolean,
  conversao_ads_enviada boolean, conversao_ads_status text, conversao_ads_eventos text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH eu AS (SELECT public.crm_cargo_atual() AS cargo)
  SELECT f.id, f.advogado_id, adv.nome, adv.slug, adv.cargo,
         f.nome_cliente, f.telefone, f.area_identificada, da.tipo_caso, f.etapa_funil, f.status_atendimento,
         f.created_at, greatest(f.created_at, f.etapa_desde, da.atualizado_em),
         f.origem_cadastro,
         coalesce(cal.canal, CASE f.origem_cadastro WHEN 'manual_crm' THEN 'manual' WHEN 'formulario' THEN 'formulario' ELSE 'organico' END),
         cal.utm_source, cal.utm_medium, cal.utm_campaign, cal.utm_content,
         cal.ad_id, cal.ad_headline, cal.gclid, cal.fbclid, cal.ctwa_clid, cal.ref_code,
         fm.titulo, cal.advogado_id,
         f.idade_lead, f.qualificacao_dados->>'razao_social', f.status_qualificacao, f.melhor_horario_contato, f.qualificacao_dados,
         -- Qualificado (v13): horário confirmado ou qualquer etapa depois.
         (f.etapa_funil IN ('horario_confirmado', 'diagnostico_ofertado', 'diagnostico_pago', 'em_analise', 'proposta', 'cliente_ativo')
          OR ct.ficha_id IS NOT NULL),
         -- Fechado (v13): cliente ativo ou contrato de honorários/êxito.
         (f.etapa_funil = 'cliente_ativo' OR ct.ficha_id IS NOT NULL),
         (f.etapa_funil NOT IN ('encerrado', 'perdido')),
         coalesce(cv.enviada, false), cv.situacao, cv.eventos
    FROM public.fichas_clientes f
    CROSS JOIN eu
    LEFT JOIN public.advogados adv ON adv.id = f.advogado_id
    LEFT JOIN public.crm_atribuicao_leads cal ON cal.ficha_id = f.id
    LEFT JOIN LATERAL (SELECT d.tipo_caso, d.atualizado_em FROM public.dfu_atendimentos d
                        WHERE d.ficha_id = f.id ORDER BY d.atualizado_em DESC LIMIT 1) da ON true
    LEFT JOIN LATERAL (SELECT c.ficha_id FROM public.fin_contratos c
                        WHERE c.ficha_id = f.id AND NOT c.cancelado AND c.tipo IN ('honorarios', 'exito') LIMIT 1) ct ON true
    LEFT JOIN LATERAL (SELECT fo.titulo FROM public.crm_formulario_submissoes sb
                         JOIN public.crm_formularios fo ON fo.id = sb.formulario_id
                        WHERE sb.ficha_id = f.id ORDER BY sb.atualizado_em DESC LIMIT 1) fm ON true
    LEFT JOIN LATERAL (SELECT bool_or(c.status_envio = 'enviado') AS enviada,
                              CASE WHEN bool_or(c.status_envio = 'enviado') THEN 'enviado'
                                   WHEN bool_or(c.status_envio = 'erro') THEN 'erro'
                                   WHEN bool_or(c.status_envio = 'pendente') THEN 'pendente'
                                   WHEN bool_or(c.status_envio = 'ignorado_sem_configuracao') THEN 'ignorado_sem_configuracao' END AS situacao,
                              array_agg(DISTINCT c.evento) FILTER (WHERE c.status_envio = 'enviado') AS eventos
                         FROM public.crm_conversoes_ads c WHERE c.ficha_id = f.id) cv ON true
   WHERE CASE WHEN eu.cargo IS NULL THEN false
              WHEN eu.cargo = 'marketing_digital' THEN (f.advogado_id IS NULL OR adv.cargo IN ('advogado', 'socio', 'estagiario'))
              ELSE public.crm_pode_acessar_ficha_id(f.id) END;
$$;

-- Resumo por advogado (abas da tela de leads): advogados e sócios ativos, com as contagens do
-- que o usuário vê. Desenvolvedor e quem não tem perfil: nada (como na v16).
CREATE FUNCTION public.crm_resumo_leads_advogados()
RETURNS TABLE (advogado_id uuid, advogado_nome text, advogado_slug text, advogado_cargo text,
  total_leads bigint, leads_convertidos bigint, leads_em_andamento bigint, leads_qualificados bigint,
  conversoes_ads_disparadas bigint, taxa_conversao_pct numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT adv.id, adv.nome, adv.slug, adv.cargo,
         count(v.ficha_id),
         count(v.ficha_id) FILTER (WHERE v.convertido),
         count(v.ficha_id) FILTER (WHERE NOT v.convertido AND v.ativo),
         count(v.ficha_id) FILTER (WHERE v.qualificado),
         count(v.ficha_id) FILTER (WHERE v.conversao_ads_enviada),
         CASE WHEN count(v.ficha_id) = 0 THEN 0::numeric
              ELSE round(count(v.ficha_id) FILTER (WHERE v.convertido)::numeric / count(v.ficha_id)::numeric * 100, 1) END
    FROM public.advogados adv
    LEFT JOIN public.crm_rastreamento_leads() v ON v.advogado_id = adv.id
   WHERE adv.ativo IS TRUE AND adv.cargo IN ('socio', 'advogado')
     AND coalesce(public.crm_cargo_atual() IN ('socio', 'advogado', 'estagiario', 'marketing_digital'), false)
   GROUP BY adv.id, adv.nome, adv.slug, adv.cargo
   ORDER BY adv.nome;
$$;

REVOKE ALL ON FUNCTION public.crm_rastreamento_leads(), public.crm_resumo_leads_advogados() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_rastreamento_leads(), public.crm_resumo_leads_advogados() TO authenticated, service_role;
COMMENT ON FUNCTION public.crm_rastreamento_leads() IS
  'v18: jornada do lead (sem relato nem CPF). Filtra pelo cargo do JWT: marketing vê a equipe real; os demais, o que já veem. Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_resumo_leads_advogados() IS
  'v18: contagens por advogado sobre crm_rastreamento_leads(). Aviso 0029: intencional.';

CREATE VIEW public.vw_rastreamento_ponta_a_ponta WITH (security_invoker = true) AS
  SELECT * FROM public.crm_rastreamento_leads();

-- Mesmas colunas da v16 (a tela de leads continua igual) + o essencial da qualificação.
CREATE VIEW public.vw_marketing_leads_advogados WITH (security_invoker = true) AS
  SELECT ficha_id, advogado_id, advogado_nome, advogado_slug, advogado_cargo, nome_cliente, telefone, area, tipo_caso,
         etapa, status, criado_em, atualizado_em, canal, utm_source, utm_medium, utm_campaign, utm_content, ad_id,
         ad_headline, gclid, fbclid, ctwa_clid, convertido, qualificado, ativo, conversao_ads_enviada, advogado_campanha_id,
         status_qualificacao, idade_lead, melhor_horario_contato
    FROM public.crm_rastreamento_leads();

CREATE VIEW public.vw_resumo_marketing_advogados WITH (security_invoker = true) AS
  SELECT * FROM public.crm_resumo_leads_advogados();

REVOKE ALL ON public.vw_rastreamento_ponta_a_ponta, public.vw_marketing_leads_advogados,
  public.vw_resumo_marketing_advogados FROM PUBLIC, anon;
GRANT SELECT ON public.vw_rastreamento_ponta_a_ponta, public.vw_marketing_leads_advogados,
  public.vw_resumo_marketing_advogados TO authenticated, service_role;


-- =====================================================================
-- 5. CONSTRUTOR DE FORMULÁRIOS: "salvar como" (campo) em cada pergunta.
-- crm_formulario_salvar e crm_form_publico: cópias LITERAIS da v14 + o campo.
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
  v_campos text[] := '{}';  -- v18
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
    -- v18: "salvar como" (perfil/qualificação): uma vez por formulário, nunca em nome/telefone.
    IF nullif(p->>'campo', '') IS NOT NULL THEN
      IF v_tipo IN ('nome', 'telefone') OR p->>'campo' NOT IN ('idade', 'razao_social', 'cidade', 'eh_responsavel',
          'nome_responsavel_terceiro', 'telefone_responsavel_terceiro', 'numero_processo', 'tribunal', 'exequente',
          'data_distribuicao', 'valor_causa', 'situacao_citacao', 'conhecimento_previo', 'interesse_analise', 'melhor_horario') THEN
        RAISE EXCEPTION 'Campo de qualificação inválido.' USING ERRCODE = '22023', HINT = 'crm_form_campo';
      END IF;
      IF p->>'campo' = ANY (v_campos) THEN
        RAISE EXCEPTION 'Cada campo de qualificação vale para uma pergunta só.' USING ERRCODE = '22023', HINT = 'crm_form_campo';
      END IF;
      v_campos := v_campos || (p->>'campo');
    END IF;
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
    INSERT INTO public.crm_formulario_perguntas (formulario_id, ordem, texto_pergunta, tipo, opcoes, obrigatoria, campo)
    VALUES (v_id, (p->>'ordem')::int, btrim(p->>'texto_pergunta'), p->>'tipo',
            CASE WHEN p->>'tipo' = 'multipla_escolha' THEN (
              SELECT jsonb_agg(jsonb_build_object('rotulo', btrim(x->>'rotulo'), 'pontos', coalesce((x->>'pontos')::int, 0),
                                                  'desqualifica', coalesce((x->>'desqualifica')::boolean, false)))
                FROM jsonb_array_elements(p->'opcoes') x)
            ELSE '[]'::jsonb END,
            coalesce((p->>'obrigatoria')::boolean, true),
            nullif(p->>'campo', ''));  -- v18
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
                     'tipo', q.tipo, 'obrigatoria', q.obrigatoria, 'campo', q.campo,  -- v18
                     'opcoes', (SELECT coalesce(jsonb_agg(o->>'rotulo'), '[]'::jsonb) FROM jsonb_array_elements(q.opcoes) o))
                     ORDER BY q.ordem)
                    FROM public.crm_formulario_perguntas q WHERE q.formulario_id = f.id))
    FROM public.crm_formularios f
   WHERE f.slug = p_slug AND f.status = 'no_ar'
     AND EXISTS (SELECT 1 FROM public.crm_formulario_perguntas q WHERE q.formulario_id = f.id AND q.tipo = 'nome')
     AND EXISTS (SELECT 1 FROM public.crm_formulario_perguntas q WHERE q.formulario_id = f.id AND q.tipo = 'telefone');
$$;


-- =====================================================================
-- 6. ENVIO DO FORMULÁRIO com qualificação estruturada e aviso ao advogado.
-- crm_form_enviar(sessão, respostas, slug, qualificação): cópia LITERAL da v16 + v18.
-- p_qualificacao: parâmetros do link (ex.: dados do processo numa campanha de execução fiscal);
-- as respostas das perguntas com "salvar como" vencem. Tudo passa pela normalização.
-- As versões de 2 e 3 argumentos continuam (Edge antiga) e repassam sem qualificação.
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
      v_resp := regexp_replace(v_resp, '[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}', '[documento removido]', 'g');
      v_resp := regexp_replace(v_resp, '[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}', '[documento removido]', 'g');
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
           CASE WHEN jsonb_typeof(p_qualificacao) = 'object' THEN p_qualificacao ELSE '{}'::jsonb END || v_qualif);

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

CREATE OR REPLACE FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb, p_advogado_slug text)
RETURNS jsonb LANGUAGE sql SET search_path = '' AS $$
  SELECT public.crm_form_enviar(p_sessao, p_respostas, p_advogado_slug, NULL::jsonb);
$$;
REVOKE ALL ON FUNCTION public.crm_form_enviar(text, jsonb), public.crm_form_enviar(text, jsonb, text),
  public.crm_form_enviar(text, jsonb, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_form_enviar(text, jsonb), public.crm_form_enviar(text, jsonb, text),
  public.crm_form_enviar(text, jsonb, text, jsonb) TO service_role;


-- =====================================================================
-- 7. BOT: grava a qualificação colhida na conversa (n8n, service_role).
-- Ficha ativa mais recente do telefone; soma aos dados que já existem.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_qualificacao_registrar(p_telefone text, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tel text := regexp_replace(coalesce(p_telefone, ''), '[^0-9]', '', 'g');
  v_q jsonb := public.crm_qualificacao_normalizar(p_dados);
  v_ficha uuid;
  v_status text;
BEGIN
  IF char_length(v_tel) IN (10, 11) THEN v_tel := '55' || v_tel; END IF;
  IF v_q = '{}'::jsonb THEN RETURN jsonb_build_object('ok', false, 'motivo', 'sem_dados'); END IF;
  SELECT f.id INTO v_ficha FROM public.fichas_clientes f
   WHERE f.telefone = v_tel AND f.etapa_funil NOT IN ('encerrado', 'perdido')
   ORDER BY f.created_at DESC LIMIT 1;
  IF v_ficha IS NULL THEN RETURN jsonb_build_object('ok', false, 'motivo', 'sem_ficha'); END IF;
  UPDATE public.fichas_clientes SET qualificacao_dados = qualificacao_dados || v_q
   WHERE id = v_ficha RETURNING status_qualificacao INTO v_status;
  RETURN jsonb_build_object('ok', true, 'ficha_id', v_ficha, 'status_qualificacao', v_status);
END;
$$;
REVOKE ALL ON FUNCTION public.crm_qualificacao_registrar(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_qualificacao_registrar(text, jsonb) TO service_role;

COMMIT;
