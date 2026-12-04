-- Dias & Fernandes | CRM v17 — "Novo atendimento" volta a funcionar para advogados | 2026-12-03
--
-- PRÉ-REQUISITOS: v12 (crm_ficha_criar_manual). Idempotente e REAPLICÁVEL.
--
-- SINTOMA: advogado (cargo 'advogado') recebia "Seu usuário não tem permissão para cadastrar
-- atendimentos." no modal "Novo atendimento". No repositório, o front e a RPC já liberavam
-- 'advogado'; a mensagem só sai quando a RPC não acha o perfil ativo de quem chama.
--
-- CAUSAS TRATADAS (as duas que levam a esse erro sem aparecer no código do repositório):
--   1. advogados.ativo NULL: o login do CRM só barra ativo = false (NULL entra), mas
--      advogado_atual_id() e crm_cargo_atual() exigem ativo IS TRUE → a RPC recusa.
--      Correção: NULL vira true (a mesma leitura que o login já fazia), padrão true e NOT NULL.
--   2. Funções alteradas direto no banco (já aconteceu com outras RPCs): advogado_atual_id,
--      crm_cargo_atual e crm_ficha_criar_manual são regravadas na versão do repositório.
-- O primeiro bloco só DIAGNOSTICA (RAISE NOTICE): rode e leia as mensagens no SQL Editor.
--
-- REGRA (sem mudança): cadastra quem é advogado, sócio ou estagiário ativo, sempre como
-- responsável; a conta de desenvolvedor cria só ficha de teste dela (isolada). Marketing digital
-- e anon continuam sem acesso. Nenhuma política de INSERT é criada: fichas só entram por RPC.
-- Erro agora diferencia "login sem perfil ativo" (crm_sem_perfil) de "cargo sem permissão".
BEGIN;

-- =====================================================================
-- 0. DIAGNÓSTICO (só leitura; aparece na aba de mensagens do SQL Editor)
-- =====================================================================
DO $crm17_diagnostico$
DECLARE
  v_nulos int;
  v_cargo_fora int;
  v_email_espaco int;
  v_email_repetido int;
  v_def text;
BEGIN
  SELECT count(*) INTO v_nulos FROM public.advogados WHERE ativo IS NULL;
  SELECT count(*) INTO v_cargo_fora FROM public.advogados
   WHERE cargo IS NULL OR cargo NOT IN ('advogado', 'socio', 'estagiario', 'desenvolvedor', 'marketing_digital');
  SELECT count(*) INTO v_email_espaco FROM public.advogados WHERE email IS NOT NULL AND email <> btrim(email);
  SELECT count(*) INTO v_email_repetido FROM (
    SELECT lower(btrim(email)) FROM public.advogados WHERE email IS NOT NULL GROUP BY 1 HAVING count(*) > 1) x;
  RAISE NOTICE 'v17 diagnóstico: advogados com ativo NULL = % (causa provável do erro; corrigido abaixo)', v_nulos;
  RAISE NOTICE 'v17 diagnóstico: cargo fora da lista = %; e-mail com espaço nas pontas = %; e-mail repetido = %',
    v_cargo_fora, v_email_espaco, v_email_repetido;

  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.crm_ficha_criar_manual(text, text, text, text)');
  RAISE NOTICE 'v17 diagnóstico: crm_ficha_criar_manual % ', CASE
    WHEN v_def IS NULL THEN 'NÃO EXISTE (aplique a v12)'
    WHEN v_def LIKE '%''advogado'', ''socio'', ''estagiario'', ''desenvolvedor''%' THEN 'era a versão do repositório'
    ELSE 'estava DIFERENTE do repositório (alterada no banco); será regravada' END;
  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p WHERE p.oid = to_regprocedure('public.advogado_atual_id()');
  RAISE NOTICE 'v17 diagnóstico: advogado_atual_id %', CASE
    WHEN v_def LIKE '%auth.jwt()%email%' THEN 'liga pelo e-mail do JWT (correto)'
    ELSE 'estava DIFERENTE (não usa o e-mail do JWT); será regravada' END;
  IF v_cargo_fora > 0 OR v_email_repetido > 0 THEN
    RAISE WARNING 'v17: há cadastro inconsistente em advogados (cargo fora da lista ou e-mail repetido). Confira: SELECT id, nome, email, cargo, ativo FROM public.advogados ORDER BY nome;';
  END IF;
END $crm17_diagnostico$;


-- =====================================================================
-- 1. ativo: NULL = ativo (como o login já tratava); padrão true; NOT NULL
-- =====================================================================
UPDATE public.advogados SET ativo = true WHERE ativo IS NULL;
ALTER TABLE public.advogados ALTER COLUMN ativo SET DEFAULT true;
ALTER TABLE public.advogados ALTER COLUMN ativo SET NOT NULL;


-- =====================================================================
-- 2. Identidade do usuário logado (versões do repositório: e-mail do JWT, só perfil ativo)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.advogado_atual_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id
  FROM public.advogados a
  WHERE lower(a.email) = lower(auth.jwt() ->> 'email')
    AND a.ativo IS TRUE
  LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.advogado_atual_id() FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.advogado_atual_id() TO authenticated;

CREATE OR REPLACE FUNCTION public.crm_cargo_atual()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.cargo FROM public.advogados a
   WHERE lower(a.email) = lower(auth.jwt() ->> 'email') AND a.ativo IS TRUE
   LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.crm_cargo_atual() FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.crm_cargo_atual() TO authenticated;


-- =====================================================================
-- 3. crm_ficha_criar_manual: versão da v12 (mesma regra), com o erro de perfil separado do de cargo
-- =====================================================================
CREATE OR REPLACE FUNCTION public.crm_ficha_criar_manual(
  p_nome text, p_telefone text, p_area text, p_resumo text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.advogado_atual_id();
  v_cargo text := public.crm_cargo_atual();
  v_nome text := regexp_replace(btrim(coalesce(p_nome, '')), '\s+', ' ', 'g');
  v_tel text := regexp_replace(coalesce(p_telefone, ''), '[^0-9]', '', 'g');
  v_area text := lower(btrim(coalesce(p_area, '')));
  v_resumo text := btrim(coalesce(p_resumo, ''));
  v_id uuid;
BEGIN
  IF v_eu IS NULL OR v_cargo IS NULL THEN
    RAISE EXCEPTION 'Seu login não está ligado a um cadastro ativo de advogado.' USING ERRCODE = '42501', HINT = 'crm_sem_perfil';
  END IF;
  IF v_cargo NOT IN ('advogado', 'socio', 'estagiario', 'desenvolvedor') THEN
    RAISE EXCEPTION 'Sem permissão para cadastrar atendimentos.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
  END IF;

  IF char_length(v_nome) < 2 OR char_length(v_nome) > 120 OR v_nome ~ '[[:cntrl:]]' OR v_nome !~ '[[:alpha:]]' THEN
    RAISE EXCEPTION 'Nome do cliente inválido (2 a 120 caracteres).' USING ERRCODE = '22023', HINT = 'crm_ficha_nome';
  END IF;

  -- Telefone opcional. Com DDD (10/11 dígitos) ganha o 55; aceita fixo e celular brasileiros.
  IF v_tel <> '' THEN
    IF char_length(v_tel) IN (10, 11) THEN v_tel := '55' || v_tel; END IF;
    IF v_tel !~ '^55[1-9][0-9]([2-8][0-9]{7}|9[0-9]{8})$' THEN
      RAISE EXCEPTION 'Telefone inválido. Use DDD + número.' USING ERRCODE = '22023', HINT = 'crm_ficha_telefone';
    END IF;
  END IF;

  IF v_area NOT IN ('trabalhista', 'empresarial', 'civil', 'cartorario_reurb', 'previdenciario', 'tributario') THEN
    RAISE EXCEPTION 'Área jurídica inválida.' USING ERRCODE = '22023', HINT = 'crm_ficha_area';
  END IF;

  IF char_length(v_resumo) > 3000 OR v_resumo ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
    RAISE EXCEPTION 'Resumo inválido (até 3.000 caracteres).' USING ERRCODE = '22023', HINT = 'crm_ficha_resumo';
  END IF;

  -- LGPD: CPF/CNPJ não vão para nome nem resumo (aparecem na fila). Mesmos padrões do gatilho v6.
  IF v_nome ~ '[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}'
     OR v_resumo ~ '[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}'
     OR v_resumo ~ '[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}' THEN
    RAISE EXCEPTION 'Não registre CPF/CNPJ no nome ou no resumo. Use o cadastro do cliente.'
      USING ERRCODE = '23514', HINT = 'crm_dado_pessoal';
  END IF;

  IF (SELECT count(*) FROM public.fichas_clientes f
       WHERE f.advogado_id = v_eu AND f.origem_cadastro = 'manual_crm'
         AND f.created_at > now() - interval '1 hour') >= 30 THEN
    RAISE EXCEPTION 'Limite de 30 cadastros manuais por hora atingido.' USING ERRCODE = '54000', HINT = 'crm_ficha_limite';
  END IF;

  INSERT INTO public.fichas_clientes
    (nome_cliente, telefone, area_identificada, resumo_fatos, advogado_id,
     proxima_acao, proxima_acao_em, origem_cadastro)
  VALUES
    (v_nome, v_tel, v_area,
     coalesce(nullif(v_resumo, ''), 'Atendimento cadastrado manualmente no CRM (sem resumo inicial).'),
     v_eu, 'Fazer o primeiro contato', now(), 'manual_crm')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_ficha_criar_manual(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_ficha_criar_manual(text, text, text, text) TO authenticated;
COMMENT ON FUNCTION public.crm_ficha_criar_manual(text, text, text, text) IS
  'Cadastro manual de atendimento pelo CRM. Responsável = quem chama (JWT); valida e normaliza os campos; não toca no rodízio. Aviso 0029: intencional (valida o chamador por dentro).';

-- Fichas continuam sem INSERT/DELETE direto para o CRM (v12): a única porta é a RPC acima.
REVOKE INSERT, DELETE, TRUNCATE ON public.fichas_clientes FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
