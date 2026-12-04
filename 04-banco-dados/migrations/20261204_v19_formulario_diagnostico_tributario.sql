-- Dias & Fernandes | CRM v19 — Formulário "Diagnóstico de Dívidas Tributárias" (8 perguntas oficiais)
-- e classificação automática do lead | 2026-12-04
--
-- PRÉ-REQUISITO: v18. Incremental e REAPLICÁVEL (rodar de novo não duplica nem troca perguntas iguais).
-- Redefine funções da v18: se a v18 for reaplicada, reaplique a v19 depois.
--
-- O QUE FAZ
--   * 8 campos novos de "Salvar como": tipo_divida, valor_divida, regime_tributario, situacao_divida,
--     maior_problema, resultado_buscado, decisor_financeiro e prazo_resolucao. Chegam SÓ pela
--     resposta de uma pergunta do formulário (ou pelo bot, crm_qualificacao_registrar). O link da
--     campanha e o corpo enviado à Edge não aceitam esses campos: ninguém escolhe a própria prioridade.
--   * Classificação automática, sempre calculada aqui a partir das respostas já validadas
--     (crm_diagnostico_classificar). Valor de prioridade/classificação vindo de fora é descartado.
--       - status_qualificacao: "Não sou responsável pela decisão" -> indicacao_terceiro;
--         "Estou apenas pesquisando" -> pendente; demais -> qualificado.
--       - prioridade da ficha: alta = contas bloqueadas/bens penhorados ou execução fiscal/citação, ou
--         "Imediatamente" com dívida a partir de R$ 100 mil; baixa = apenas pesquisando ou não decide;
--         media = demais. Alta vence baixa (conta bloqueada é urgente mesmo se quem respondeu não decide).
--       - qualificacao_dados.classificacao_diagnostico ("Alta Prioridade • Decisor • Dívida R$ 100k–300k")
--         e qualificacao_dados.prioridade_diagnostico.
--     O gatilho crm_fichas_qualificacao grava a prioridade ao criar a ficha e quando o diagnóstico muda
--     (reenvio do formulário em 24 h ou bot). Sem diagnóstico, nada muda (Execução Fiscal e demais).
--   * resumo_fatos ganha o bloco "Diagnóstico de dívida tributária" com as 8 respostas legíveis.
--   * Formulário /f/diagnostico-divida-tributaria: título, descrição, área e as 8 perguntas, nesta
--     ordem, mais nome e WhatsApp no fim (exigidos para publicar). Mantém o status atual; se ainda
--     não existir, nasce como rascunho. Só troca as perguntas se o conteúdo for diferente.
--
-- NÃO MUDA: crm_form_enviar, pode_acessar_ficha, políticas, GRANTs de fichas_clientes, dfu_*, views
-- da jornada. Nenhuma função SECURITY DEFINER nova.
BEGIN;

DO $crm19_preflight$
BEGIN
  IF to_regprocedure('public.crm_form_enviar(text, jsonb, text, jsonb)') IS NULL
     OR to_regprocedure('public.crm_qualificacao_normalizar(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique a v18 (20261204_v18_rastreamento_ponta_a_ponta.sql) antes.';
  END IF;
END $crm19_preflight$;


-- =====================================================================
-- 1. "SALVAR COMO": 15 campos da v18 + 8 do diagnóstico tributário
-- =====================================================================
ALTER TABLE public.crm_formulario_perguntas DROP CONSTRAINT IF EXISTS perguntas_campo_valido;
ALTER TABLE public.crm_formulario_perguntas ADD CONSTRAINT perguntas_campo_valido
  CHECK (campo IS NULL OR (tipo NOT IN ('nome', 'telefone') AND campo IN (
    'idade', 'razao_social', 'cidade', 'eh_responsavel', 'nome_responsavel_terceiro',
    'telefone_responsavel_terceiro', 'numero_processo', 'tribunal', 'exequente', 'data_distribuicao',
    'valor_causa', 'situacao_citacao', 'conhecimento_previo', 'interesse_analise', 'melhor_horario',
    'tipo_divida', 'valor_divida', 'regime_tributario', 'situacao_divida', 'maior_problema',
    'resultado_buscado', 'decisor_financeiro', 'prazo_resolucao')));


-- =====================================================================
-- 2. DIAGNÓSTICO: códigos, rótulos e classificação (funções puras, sem acesso a tabela)
-- Lista igual em 03-crm-frontend/src/lib/qualificacao-regras.ts (CODIGOS); o check_integration confere.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_diagnostico_rotulo(p_campo text, p_codigo text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT x.rotulo FROM (VALUES
    ('tipo_divida', 'federal', 'Impostos federais — Receita Federal ou PGFN'),
    ('tipo_divida', 'estadual', 'ICMS ou outros impostos estaduais'),
    ('tipo_divida', 'municipal', 'Impostos municipais'),
    ('tipo_divida', 'diversas', 'Dívidas tributárias de diferentes naturezas'),
    ('tipo_divida', 'nao_sabe', 'Não sabe informar'),
    ('valor_divida', 'ate_50k', 'Até R$ 50 mil'),
    ('valor_divida', 'de_50k_100k', 'De R$ 50 mil a R$ 100 mil'),
    ('valor_divida', 'de_100k_300k', 'De R$ 100 mil a R$ 300 mil'),
    ('valor_divida', 'de_300k_500k', 'De R$ 300 mil a R$ 500 mil'),
    ('valor_divida', 'de_500k_1m', 'De R$ 500 mil a R$ 1 milhão'),
    ('valor_divida', 'acima_1m', 'Acima de R$ 1 milhão'),
    ('regime_tributario', 'simples', 'Simples Nacional'),
    ('regime_tributario', 'presumido', 'Lucro Presumido'),
    ('regime_tributario', 'real', 'Lucro Real'),
    ('regime_tributario', 'nao_sabe', 'Não sabe informar'),
    ('situacao_divida', 'atrasados', 'Impostos atrasados'),
    ('situacao_divida', 'divida_ativa', 'Inscrita em dívida ativa'),
    ('situacao_divida', 'parcelamento_alto', 'Parcelamento com prestações elevadas'),
    ('situacao_divida', 'execucao_fiscal', 'Execução fiscal ou citação judicial'),
    ('situacao_divida', 'bloqueio_penhora', 'Contas bloqueadas ou bens penhorados'),
    ('maior_problema', 'fluxo_caixa', 'Comprometimento do fluxo de caixa'),
    ('maior_problema', 'juros_multas', 'Dívida crescendo com juros e multas'),
    ('maior_problema', 'risco_bloqueio', 'Risco de bloqueio de contas e bens'),
    ('maior_problema', 'certidao', 'Dificuldade para emitir certidão negativa'),
    ('maior_problema', 'exclusao_simples', 'Risco de exclusão do Simples Nacional'),
    ('resultado_buscado', 'reduzir_divida', 'Reduzir o valor total da dívida'),
    ('resultado_buscado', 'reduzir_parcelas', 'Diminuir o valor das parcelas'),
    ('resultado_buscado', 'regularizar', 'Regularizar a situação fiscal da empresa'),
    ('resultado_buscado', 'proteger_patrimonio', 'Proteger o patrimônio dentro das alternativas legais disponíveis'),
    ('resultado_buscado', 'regularidade_licitacao', 'Obter regularidade fiscal para licitações ou crédito'),
    ('decisor_financeiro', 'proprietario', 'É o proprietário e responsável pela decisão'),
    ('decisor_financeiro', 'socios', 'Decide em conjunto com os sócios'),
    ('decisor_financeiro', 'contador', 'Precisa consultar o contador ou responsável financeiro'),
    ('decisor_financeiro', 'nao_responsavel', 'Não é responsável pela decisão'),
    ('prazo_resolucao', 'imediato', 'Imediatamente'),
    ('prazo_resolucao', 'em_30_dias', 'Nos próximos 30 dias'),
    ('prazo_resolucao', 'em_90_dias', 'Nos próximos 90 dias'),
    ('prazo_resolucao', 'pesquisando', 'Está apenas pesquisando')
  ) x(campo, codigo, rotulo)
  WHERE x.campo = p_campo AND x.codigo = p_codigo;
$$;

-- Rótulo do botão (ou o próprio código) -> código. Fora da lista: NULL (a resposta é descartada).
CREATE OR REPLACE FUNCTION public.crm_diagnostico_codigo(p_campo text, p_valor text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH t AS (SELECT translate(lower(btrim(coalesce(p_valor, ''))), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') AS c)
  SELECT CASE
    WHEN public.crm_diagnostico_rotulo(p_campo, t.c) IS NOT NULL THEN t.c
    WHEN p_campo = 'tipo_divida' THEN CASE
      WHEN t.c ~ 'nao sei' THEN 'nao_sabe' WHEN t.c ~ 'diferentes|diversa' THEN 'diversas'
      WHEN t.c ~ 'federa|receita|pgfn' THEN 'federal' WHEN t.c ~ 'icms|estadua' THEN 'estadual'
      WHEN t.c ~ 'municipa' THEN 'municipal' END
    WHEN p_campo = 'valor_divida' THEN CASE
      WHEN t.c ~ '^ate' THEN 'ate_50k' WHEN t.c ~ '^acima' THEN 'acima_1m'
      WHEN t.c ~ '^de r\$ ?50 mil' THEN 'de_50k_100k' WHEN t.c ~ '^de r\$ ?100 mil' THEN 'de_100k_300k'
      WHEN t.c ~ '^de r\$ ?300 mil' THEN 'de_300k_500k' WHEN t.c ~ '^de r\$ ?500 mil' THEN 'de_500k_1m' END
    WHEN p_campo = 'regime_tributario' THEN CASE
      WHEN t.c ~ 'nao sei' THEN 'nao_sabe' WHEN t.c ~ 'simples' THEN 'simples'
      WHEN t.c ~ 'presumido' THEN 'presumido' WHEN t.c ~ 'real' THEN 'real' END
    WHEN p_campo = 'situacao_divida' THEN CASE
      WHEN t.c ~ 'bloque|penhor' THEN 'bloqueio_penhora' WHEN t.c ~ 'execucao|citacao' THEN 'execucao_fiscal'
      WHEN t.c ~ 'parcelamento' THEN 'parcelamento_alto' WHEN t.c ~ 'divida ativa' THEN 'divida_ativa'
      WHEN t.c ~ 'atrasad' THEN 'atrasados' END
    WHEN p_campo = 'maior_problema' THEN CASE
      WHEN t.c ~ 'certidao' THEN 'certidao' WHEN t.c ~ 'exclusao|simples' THEN 'exclusao_simples'
      WHEN t.c ~ 'bloqueio' THEN 'risco_bloqueio' WHEN t.c ~ 'juros|multa' THEN 'juros_multas'
      WHEN t.c ~ 'caixa' THEN 'fluxo_caixa' END
    WHEN p_campo = 'resultado_buscado' THEN CASE
      WHEN t.c ~ 'licita|credito' THEN 'regularidade_licitacao' WHEN t.c ~ 'patrimonio' THEN 'proteger_patrimonio'
      WHEN t.c ~ 'parcela' THEN 'reduzir_parcelas' WHEN t.c ~ 'reduzir' THEN 'reduzir_divida'
      WHEN t.c ~ 'regulariz' THEN 'regularizar' END
    WHEN p_campo = 'decisor_financeiro' THEN CASE
      WHEN t.c ~ '^nao' THEN 'nao_responsavel' WHEN t.c ~ 'contador|consultar' THEN 'contador'
      WHEN t.c ~ 'socio|conjunto' THEN 'socios' WHEN t.c ~ 'proprietario|^eu sou|^sou' THEN 'proprietario' END
    WHEN p_campo = 'prazo_resolucao' THEN CASE
      WHEN t.c ~ 'imediat' THEN 'imediato' WHEN t.c ~ 'pesquis' THEN 'pesquisando'
      WHEN t.c ~ '30' THEN 'em_30_dias' WHEN t.c ~ '90' THEN 'em_90_dias' END
  END FROM t;
$$;

-- Prioridade e etiqueta resumida. Sem nenhuma resposta do diagnóstico: objeto vazio.
CREATE OR REPLACE FUNCTION public.crm_diagnostico_classificar(p jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH d AS (
    SELECT p->>'situacao_divida' AS situacao, p->>'prazo_resolucao' AS prazo,
           p->>'valor_divida' AS valor, p->>'decisor_financeiro' AS decisor
  ), c AS (
    SELECT d.*, CASE
      WHEN d.situacao IN ('bloqueio_penhora', 'execucao_fiscal')
        OR (d.prazo = 'imediato' AND d.valor IN ('de_100k_300k', 'de_300k_500k', 'de_500k_1m', 'acima_1m')) THEN 'alta'
      WHEN d.prazo = 'pesquisando' OR d.decisor = 'nao_responsavel' THEN 'baixa'
      ELSE 'media' END AS prioridade
    FROM d
  )
  SELECT CASE
    WHEN p IS NULL OR jsonb_typeof(p) <> 'object'
      OR NOT (p ?| ARRAY['tipo_divida', 'valor_divida', 'regime_tributario', 'situacao_divida', 'maior_problema',
                         'resultado_buscado', 'decisor_financeiro', 'prazo_resolucao']) THEN '{}'::jsonb
    ELSE jsonb_build_object(
      'prioridade_diagnostico', c.prioridade,
      'classificacao_diagnostico', concat_ws(' • ',
        CASE c.prioridade WHEN 'alta' THEN 'Alta Prioridade' WHEN 'baixa' THEN 'Baixa Prioridade' ELSE 'Média Prioridade' END,
        CASE c.decisor WHEN 'proprietario' THEN 'Decisor' WHEN 'socios' THEN 'Decide com sócios'
                       WHEN 'contador' THEN 'Depende do contador' WHEN 'nao_responsavel' THEN 'Não decisor' END,
        CASE c.valor WHEN 'ate_50k' THEN 'Dívida até R$ 50k' WHEN 'de_50k_100k' THEN 'Dívida R$ 50k–100k'
                     WHEN 'de_100k_300k' THEN 'Dívida R$ 100k–300k' WHEN 'de_300k_500k' THEN 'Dívida R$ 300k–500k'
                     WHEN 'de_500k_1m' THEN 'Dívida R$ 500k–1 mi' WHEN 'acima_1m' THEN 'Dívida acima de R$ 1 mi' END))
    END
  FROM c;
$$;


-- =====================================================================
-- 3. QUALIFICAÇÃO (v18 + diagnóstico): normalização, status, resumo e gatilho
-- =====================================================================
-- Cópia da v18 + ramo do diagnóstico + classificação no fim. As chaves derivadas
-- (prioridade_diagnostico, classificacao_diagnostico) nunca são aceitas de fora: são recalculadas.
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
    ELSIF k IN ('tipo_divida', 'valor_divida', 'regime_tributario', 'situacao_divida', 'maior_problema',
                'resultado_buscado', 'decisor_financeiro', 'prazo_resolucao') THEN  -- v19: lista fechada de códigos
      v := public.crm_diagnostico_codigo(k, v);
      IF v IS NOT NULL THEN o := o || jsonb_build_object(k, v); END IF;
    END IF;
  END LOOP;
  RETURN o || public.crm_diagnostico_classificar(o);  -- v19
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_qualificacao_status(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p->>'eh_responsavel' = 'sem_interesse' THEN 'sem_interesse'
    WHEN p->>'eh_responsavel' = 'nao' OR p->>'decisor_financeiro' = 'nao_responsavel' THEN 'indicacao_terceiro'  -- v19
    WHEN p->>'prazo_resolucao' = 'pesquisando' THEN 'pendente'  -- v19
    WHEN p ? 'decisor_financeiro' OR p ? 'prazo_resolucao' THEN 'qualificado'  -- v19
    WHEN p->>'conhecimento_previo' = 'falar_especialista' OR p->>'interesse_analise' = 'sim'
         OR p->>'melhor_horario' IN ('manha', 'tarde', 'agora') THEN 'qualificado'
    ELSE 'pendente' END;
$$;

-- Texto legível no fim do resumo da ficha (só para a equipe jurídica): bloco da v18 + diagnóstico.
CREATE OR REPLACE FUNCTION public.crm_qualificacao_resumo(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH st AS (
    SELECT CASE public.crm_qualificacao_status(p)
      WHEN 'qualificado' THEN 'qualificado' WHEN 'indicacao_terceiro' THEN 'indicou outra pessoa'
      WHEN 'sem_interesse' THEN 'sem interesse' ELSE 'pendente' END AS rotulo
  )
  SELECT
    (SELECT coalesce(
       E'\n\nPerfil e qualificação (' || st.rotulo || '):'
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
      WHERE x.valor IS NOT NULL)
    ||
    (SELECT coalesce(  -- v19
       E'\n\nDiagnóstico de dívida tributária (' || st.rotulo || '): ' || (p->>'classificacao_diagnostico')
       || string_agg(E'\n• ' || x.rotulo || ': ' || public.crm_diagnostico_rotulo(x.campo, p->>x.campo), '' ORDER BY x.ordem), '')
       FROM (VALUES
         (1, 'tipo_divida', 'Tipo de dívida'),
         (2, 'valor_divida', 'Valor aproximado'),
         (3, 'regime_tributario', 'Regime tributário'),
         (4, 'situacao_divida', 'Situação atual'),
         (5, 'maior_problema', 'Maior problema'),
         (6, 'resultado_buscado', 'Resultado buscado'),
         (7, 'decisor_financeiro', 'Quem decide'),
         (8, 'prazo_resolucao', 'Quando pretende resolver')
       ) x(ordem, campo, rotulo)
      WHERE public.crm_diagnostico_rotulo(x.campo, p->>x.campo) IS NOT NULL)
  FROM st;
$$;

REVOKE ALL ON FUNCTION public.crm_qualificacao_normalizar(jsonb), public.crm_qualificacao_status(jsonb),
  public.crm_qualificacao_resumo(jsonb), public.crm_diagnostico_rotulo(text, text),
  public.crm_diagnostico_codigo(text, text), public.crm_diagnostico_classificar(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_qualificacao_normalizar(jsonb), public.crm_qualificacao_status(jsonb),
  public.crm_qualificacao_resumo(jsonb), public.crm_diagnostico_rotulo(text, text),
  public.crm_diagnostico_codigo(text, text), public.crm_diagnostico_classificar(jsonb) TO authenticated, service_role;

-- Gatilho (v18 + prioridade): grava a prioridade do diagnóstico ao criar a ficha e quando o
-- diagnóstico muda. Sem diagnóstico, a prioridade não é tocada.
CREATE OR REPLACE FUNCTION public.crm_fichas_qualificacao()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.qualificacao_dados := public.crm_qualificacao_normalizar(NEW.qualificacao_dados);
  NEW.status_qualificacao := public.crm_qualificacao_status(NEW.qualificacao_dados);
  NEW.idade_lead := coalesce((NEW.qualificacao_dados->>'idade')::int, NEW.idade_lead);
  NEW.melhor_horario_contato := coalesce(NEW.qualificacao_dados->>'melhor_horario', NEW.melhor_horario_contato);
  IF NEW.qualificacao_dados ? 'prioridade_diagnostico' THEN  -- v19
    IF TG_OP = 'INSERT' THEN
      NEW.prioridade := NEW.qualificacao_dados->>'prioridade_diagnostico';
    ELSIF NEW.qualificacao_dados->>'prioridade_diagnostico' IS DISTINCT FROM OLD.qualificacao_dados->>'prioridade_diagnostico' THEN
      NEW.prioridade := NEW.qualificacao_dados->>'prioridade_diagnostico';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_fichas_qualificacao ON public.fichas_clientes;
CREATE TRIGGER crm_fichas_qualificacao BEFORE INSERT OR UPDATE OF qualificacao_dados ON public.fichas_clientes
  FOR EACH ROW EXECUTE FUNCTION public.crm_fichas_qualificacao();
REVOKE ALL ON FUNCTION public.crm_fichas_qualificacao() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 4. CONSTRUTOR: crm_formulario_salvar = cópia LITERAL da v18, só com a lista de campos da v19.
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
          'data_distribuicao', 'valor_causa', 'situacao_citacao', 'conhecimento_previo', 'interesse_analise', 'melhor_horario',
          -- v19: diagnóstico tributário
          'tipo_divida', 'valor_divida', 'regime_tributario', 'situacao_divida', 'maior_problema',
          'resultado_buscado', 'decisor_financeiro', 'prazo_resolucao') THEN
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


-- =====================================================================
-- 5. FORMULÁRIO /f/diagnostico-divida-tributaria (conteúdo oficial enviado pelo escritório)
-- Textos iguais ao modelo do CRM (presetDiagnosticoTributario); o check_integration confere.
-- Todas as opções valem 0 ponto e nenhuma desqualifica: todo lead vira ficha e a classificação
-- automática (status + prioridade) separa os casos.
-- =====================================================================
DO $crm19_formulario$
DECLARE
  v_id uuid;
  v_perguntas jsonb := $perguntas$[
    {"ordem": 1, "campo": "tipo_divida", "texto_pergunta": "Qual é o tipo de dívida da sua empresa?", "opcoes": [
      "Impostos federais — Receita Federal ou PGFN.", "ICMS ou outros impostos estaduais.", "Impostos municipais.",
      "Dívidas tributárias de diferentes naturezas.", "Não sei informar."]},
    {"ordem": 2, "campo": "valor_divida", "texto_pergunta": "Qual é o valor aproximado da dívida tributária?", "opcoes": [
      "Até R$ 50 mil.", "De R$ 50 mil a R$ 100 mil.", "De R$ 100 mil a R$ 300 mil.", "De R$ 300 mil a R$ 500 mil.",
      "De R$ 500 mil a R$ 1 milhão.", "Acima de R$ 1 milhão."]},
    {"ordem": 3, "campo": "regime_tributario", "texto_pergunta": "Qual é o regime tributário da empresa?", "opcoes": [
      "Simples Nacional.", "Lucro Presumido.", "Lucro Real.", "Não sei informar."]},
    {"ordem": 4, "campo": "situacao_divida", "texto_pergunta": "Qual é a situação atual da dívida?", "opcoes": [
      "Impostos atrasados.", "Inscrita em dívida ativa.", "Parcelamento com prestações elevadas.",
      "Execução fiscal ou citação judicial.", "Contas bloqueadas ou bens penhorados."]},
    {"ordem": 5, "campo": "maior_problema", "texto_pergunta": "Qual é o maior problema causado por essa dívida?", "opcoes": [
      "Comprometimento do fluxo de caixa.", "Dívida crescendo com juros e multas.", "Risco de bloqueio de contas e bens.",
      "Dificuldade para emitir certidão negativa.", "Risco de exclusão do Simples Nacional."]},
    {"ordem": 6, "campo": "resultado_buscado", "texto_pergunta": "Qual resultado você busca?", "opcoes": [
      "Reduzir o valor total da dívida.", "Diminuir o valor das parcelas.", "Regularizar a situação fiscal da empresa.",
      "Proteger o patrimônio dentro das alternativas legais disponíveis.", "Obter regularidade fiscal para licitações ou crédito."]},
    {"ordem": 7, "campo": "decisor_financeiro", "texto_pergunta": "Quem toma as decisões financeiras da empresa?", "opcoes": [
      "Eu sou o proprietário e responsável pela decisão.", "Decido em conjunto com meus sócios.",
      "Preciso consultar o contador ou responsável financeiro.", "Não sou responsável pela decisão."]},
    {"ordem": 8, "campo": "prazo_resolucao", "texto_pergunta": "Quando pretende resolver essa situação?", "opcoes": [
      "Imediatamente.", "Nos próximos 30 dias.", "Nos próximos 90 dias.", "Estou apenas pesquisando."]},
    {"ordem": 9, "campo": null, "tipo": "nome", "texto_pergunta": "Qual é o seu nome?", "opcoes": []},
    {"ordem": 10, "campo": null, "tipo": "telefone", "texto_pergunta": "Qual é o seu WhatsApp?", "opcoes": []}
  ]$perguntas$;
  v_desejado jsonb;
  v_atual jsonb;
BEGIN
  -- Mesmo formato que o construtor grava: opções {rotulo, pontos, desqualifica}; todas obrigatórias.
  SELECT jsonb_agg(jsonb_build_object(
           'ordem', (q->>'ordem')::int, 'texto_pergunta', q->>'texto_pergunta',
           'tipo', coalesce(q->>'tipo', 'multipla_escolha'), 'obrigatoria', true, 'campo', q->'campo',
           'opcoes', coalesce((SELECT jsonb_agg(jsonb_build_object('rotulo', e.o #>> '{}', 'pontos', 0, 'desqualifica', false) ORDER BY e.n)
                                 FROM jsonb_array_elements(q->'opcoes') WITH ORDINALITY e(o, n)), '[]'::jsonb))
         ORDER BY (q->>'ordem')::int)
    INTO v_desejado FROM jsonb_array_elements(v_perguntas) q;

  -- Cria como rascunho; se já existe, atualiza só o conteúdo (status, pixel, WhatsApp e advogado ficam).
  INSERT INTO public.crm_formularios (slug, titulo, subtitulo, area_juridica, pontuacao_minima)
  VALUES ('diagnostico-divida-tributaria', 'Sua empresa possui dívidas tributárias?',
          'Identifique possíveis alternativas jurídicas para regularizar os débitos tributários da sua empresa, avaliar descontos e condições de pagamento.',
          'tributario', 0)
  ON CONFLICT (slug) DO UPDATE SET titulo = EXCLUDED.titulo, subtitulo = EXCLUDED.subtitulo,
    area_juridica = EXCLUDED.area_juridica, pontuacao_minima = EXCLUDED.pontuacao_minima
  WHERE (public.crm_formularios.titulo, public.crm_formularios.subtitulo, public.crm_formularios.area_juridica,
         public.crm_formularios.pontuacao_minima)
        IS DISTINCT FROM (EXCLUDED.titulo, EXCLUDED.subtitulo, EXCLUDED.area_juridica, EXCLUDED.pontuacao_minima);
  SELECT id INTO v_id FROM public.crm_formularios WHERE slug = 'diagnostico-divida-tributaria';

  SELECT jsonb_agg(jsonb_build_object('ordem', q.ordem, 'texto_pergunta', q.texto_pergunta, 'tipo', q.tipo,
           'obrigatoria', q.obrigatoria, 'campo', q.campo, 'opcoes', q.opcoes) ORDER BY q.ordem)
    INTO v_atual FROM public.crm_formulario_perguntas q WHERE q.formulario_id = v_id;

  -- Perguntas iguais e sem regras antigas: nada a fazer (ids preservados; reaplicar não mexe em nada).
  IF v_atual IS DISTINCT FROM v_desejado
     OR EXISTS (SELECT 1 FROM public.crm_formulario_regras_qualificacao WHERE formulario_id = v_id) THEN
    IF EXISTS (SELECT 1 FROM public.crm_formulario_submissoes WHERE formulario_id = v_id AND respostas <> '{}'::jsonb) THEN
      RAISE NOTICE 'diagnostico-divida-tributaria: as respostas já recebidas continuam gravadas, mas a tela "Respostas" passa a mostrar só as perguntas novas.';
    END IF;
    DELETE FROM public.crm_formulario_perguntas WHERE formulario_id = v_id;  -- regras antigas vão junto (cascade)
    INSERT INTO public.crm_formulario_perguntas (formulario_id, ordem, texto_pergunta, tipo, opcoes, obrigatoria, campo)
    SELECT v_id, (q->>'ordem')::int, q->>'texto_pergunta', q->>'tipo', q->'opcoes', true, q->>'campo'
      FROM jsonb_array_elements(v_desejado) q;
  END IF;
END $crm19_formulario$;

NOTIFY pgrst, 'reload schema';
COMMIT;
