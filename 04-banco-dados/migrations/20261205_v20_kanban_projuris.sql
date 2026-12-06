-- Dias & Fernandes | CRM v20 — Kanban estilo Projuris (/painel/kanban) | 2026-12-05
--
-- PRÉ-REQUISITO: v19. Incremental e REAPLICÁVEL (recria funções, views e políticas sem mexer nos dados).
--
-- O QUE FAZ
--   * Quadro "Atendimento & Comercial": as colunas são as etapas reais do funil (fichas_clientes.etapa_funil).
--     Leitura pela view vw_kanban_comercial_leitura (sem relato nem CPF), a mesma para todos os cargos:
--     cada um vê as fichas que já via; o marketing vê a equipe real em modo auditoria (sem próxima ação
--     nem valor contratado). Saídas e encerrados aparecem por 90 dias desde a última mudança de etapa.
--   * Quadro "Esteira Jurídica & Prazos": crm_kanban_tarefas (6 colunas fixas), com responsável, ficha,
--     processo (CNJ) e prazo fatal. Leitura pela view vw_kanban_tarefas (security_invoker).
--   * crm_kanban_checklists e crm_kanban_comentarios: subtarefas e histórico (comentários + movimentações
--     automáticas) de fichas e de tarefas.
--
-- SEGURANÇA (LGPD)
--   * As 3 tabelas: RLS ligado, só SELECT para authenticated (pelas regras de visibilidade do escritório),
--     nada para anon. TODA escrita passa pelas RPCs SECURITY DEFINER abaixo, que conferem o usuário pelo
--     e-mail do JWT (advogado_atual_id/crm_cargo_atual; nunca auth.uid()) e gravam a autoria. Assim
--     ninguém forja uma movimentação no histórico nem troca o autor de um comentário.
--   * marketing_digital: só a view comercial (leitura). Não lê tarefas, checklists nem comentários e
--     nenhuma RPC de escrita aceita o cargo.
--   * desenvolvedor: tarefas sempre is_teste = true, só as próprias; fichas, só as de teste (as dele).
--     A equipe real nunca vê tarefa de teste.
--   * Texto livre (título, descrição, checklist, comentário): sem CPF/CNPJ, sem caractere de controle.
--   * SECURITY DEFINER com SET search_path = '' (regra do projeto, mais restritiva que = public).
--
-- NÃO MUDA: pode_acessar_ficha, políticas e GRANTs de fichas_clientes, crm_fichas_lead (a mudança de
-- etapa passa pelo gatilho de sempre: status, datas e conversões), dfu_*, funções da v18/v19.
BEGIN;

DO $crm20_preflight$
BEGIN
  IF to_regprocedure('public.crm_diagnostico_classificar(jsonb)') IS NULL
     OR to_regprocedure('public.crm_rastreamento_leads()') IS NULL THEN
    RAISE EXCEPTION 'Pré-requisito ausente: aplique a v19 (20261204_v19_formulario_diagnostico_tributario.sql) antes.';
  END IF;
END $crm20_preflight$;


-- =====================================================================
-- 1. TABELAS
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.crm_kanban_tarefas (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo          text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 2 AND 200),
  descricao       text CHECK (descricao IS NULL OR char_length(descricao) <= 2000),
  area_juridica   text NOT NULL DEFAULT 'tributario'
                  CHECK (area_juridica IN ('trabalhista', 'empresarial', 'civil', 'cartorario_reurb', 'previdenciario', 'tributario')),
  coluna          text NOT NULL DEFAULT 'triagem'
                  CHECK (coluna IN ('triagem', 'elaboracao', 'revisao', 'protocolado', 'audiencia', 'concluido')),
  posicao         integer NOT NULL DEFAULT 0,
  prioridade      text NOT NULL DEFAULT 'media' CHECK (prioridade IN ('alta', 'media', 'baixa')),
  prazo_fatal     timestamptz,
  numero_processo text CHECK (numero_processo IS NULL OR numero_processo ~ '^[0-9]{7}-[0-9]{2}\.[0-9]{4}\.[0-9]\.[0-9]{2}\.[0-9]{4}$'),
  ficha_id        uuid REFERENCES public.fichas_clientes(id) ON DELETE SET NULL,
  advogado_id     uuid REFERENCES public.advogados(id) ON DELETE SET NULL,
  criado_por      uuid REFERENCES public.advogados(id),
  is_teste        boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_kanban_tarefas_coluna_idx ON public.crm_kanban_tarefas (coluna, posicao);
CREATE INDEX IF NOT EXISTS crm_kanban_tarefas_advogado_idx ON public.crm_kanban_tarefas (advogado_id);
CREATE INDEX IF NOT EXISTS crm_kanban_tarefas_ficha_idx ON public.crm_kanban_tarefas (ficha_id);

CREATE TABLE IF NOT EXISTS public.crm_kanban_checklists (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entidade_tipo text NOT NULL CHECK (entidade_tipo IN ('ficha', 'tarefa')),
  entidade_id   uuid NOT NULL,
  titulo        text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 200),
  concluido     boolean NOT NULL DEFAULT false,
  ordem         integer NOT NULL DEFAULT 0,
  criado_por    uuid REFERENCES public.advogados(id),
  concluido_por uuid REFERENCES public.advogados(id),
  concluido_em  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_kanban_checklists_entidade_idx ON public.crm_kanban_checklists (entidade_tipo, entidade_id, ordem);

CREATE TABLE IF NOT EXISTS public.crm_kanban_comentarios (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entidade_tipo  text NOT NULL CHECK (entidade_tipo IN ('ficha', 'tarefa')),
  entidade_id    uuid NOT NULL,
  autor_id       uuid REFERENCES public.advogados(id),
  tipo           text NOT NULL DEFAULT 'comentario' CHECK (tipo IN ('comentario', 'movimentacao')),
  texto          text NOT NULL CHECK (char_length(btrim(texto)) BETWEEN 1 AND 2000),
  coluna_origem  text,
  coluna_destino text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_kanban_comentarios_entidade_idx ON public.crm_kanban_comentarios (entidade_tipo, entidade_id, created_at);

-- updated_at da tarefa.
CREATE OR REPLACE FUNCTION public.crm_kanban_tarefas_carimbo()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_kanban_tarefas_carimbo ON public.crm_kanban_tarefas;
CREATE TRIGGER crm_kanban_tarefas_carimbo BEFORE UPDATE ON public.crm_kanban_tarefas
  FOR EACH ROW EXECUTE FUNCTION public.crm_kanban_tarefas_carimbo();

-- Checklist e histórico são polimórficos (sem FK): somem junto com a ficha (só a service_role exclui
-- fichas) ou com a tarefa.
CREATE OR REPLACE FUNCTION public.crm_kanban_limpar_entidade()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_tipo text := CASE WHEN TG_TABLE_NAME = 'fichas_clientes' THEN 'ficha' ELSE 'tarefa' END;
BEGIN
  DELETE FROM public.crm_kanban_checklists WHERE entidade_tipo = v_tipo AND entidade_id = OLD.id;
  DELETE FROM public.crm_kanban_comentarios WHERE entidade_tipo = v_tipo AND entidade_id = OLD.id;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS crm_kanban_limpar_ficha ON public.fichas_clientes;
CREATE TRIGGER crm_kanban_limpar_ficha AFTER DELETE ON public.fichas_clientes
  FOR EACH ROW EXECUTE FUNCTION public.crm_kanban_limpar_entidade();
DROP TRIGGER IF EXISTS crm_kanban_limpar_tarefa ON public.crm_kanban_tarefas;
CREATE TRIGGER crm_kanban_limpar_tarefa AFTER DELETE ON public.crm_kanban_tarefas
  FOR EACH ROW EXECUTE FUNCTION public.crm_kanban_limpar_entidade();
REVOKE ALL ON FUNCTION public.crm_kanban_tarefas_carimbo(), public.crm_kanban_limpar_entidade() FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- 2. VISIBILIDADE (SECURITY INVOKER: só usam as funções de autorização já existentes)
-- =====================================================================
-- Tarefa: equipe real vê as do responsável que já enxerga (pode_acessar_ficha), as ligadas a uma ficha
-- que vê e, sem responsável, as que criou ou as da sua área (titular/sócio). Desenvolvedor: só as de
-- teste dele. Marketing, sem perfil e anon: nada.
CREATE OR REPLACE FUNCTION public.crm_kanban_tarefa_visivel(p_advogado uuid, p_ficha uuid, p_area text,
  p_criado_por uuid, p_is_teste boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN c.cargo IS NULL OR c.cargo NOT IN ('socio', 'advogado', 'estagiario', 'desenvolvedor') THEN false
    WHEN c.cargo = 'desenvolvedor' THEN coalesce(p_is_teste, false)
         AND (p_advogado = c.eu OR p_criado_por = c.eu OR (p_ficha IS NOT NULL AND public.crm_pode_acessar_ficha_id(p_ficha)))
    ELSE NOT coalesce(p_is_teste, false) AND (
         (p_advogado IS NOT NULL AND public.pode_acessar_ficha(p_advogado))
         OR (p_ficha IS NOT NULL AND public.crm_pode_acessar_ficha_id(p_ficha))
         OR (p_advogado IS NULL AND (p_criado_por = c.eu OR public.crm_titular_da_area(p_area))))
  END
  FROM (SELECT public.crm_cargo_atual() AS cargo, public.advogado_atual_id() AS eu) c;
$$;

-- Ficha ou tarefa (checklist e histórico). Ficha: a mesma regra de fichas_clientes, só para quem opera.
CREATE OR REPLACE FUNCTION public.crm_kanban_pode_ver(p_tipo text, p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE p_tipo
    WHEN 'ficha' THEN coalesce(public.crm_cargo_atual() IN ('socio', 'advogado', 'estagiario', 'desenvolvedor'), false)
                      AND public.crm_pode_acessar_ficha_id(p_id)
    WHEN 'tarefa' THEN EXISTS (SELECT 1 FROM public.crm_kanban_tarefas t WHERE t.id = p_id
                      AND public.crm_kanban_tarefa_visivel(t.advogado_id, t.ficha_id, t.area_juridica, t.criado_por, t.is_teste))
    ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.crm_kanban_tarefa_visivel(uuid, uuid, text, uuid, boolean), public.crm_kanban_pode_ver(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_kanban_tarefa_visivel(uuid, uuid, text, uuid, boolean), public.crm_kanban_pode_ver(text, uuid)
  TO authenticated, service_role;


-- =====================================================================
-- 3. RLS E PRIVILÉGIOS: só leitura direta; escrita só pelas RPCs.
-- =====================================================================
ALTER TABLE public.crm_kanban_tarefas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_kanban_checklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_kanban_comentarios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_kanban_tarefas, public.crm_kanban_checklists, public.crm_kanban_comentarios FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_kanban_tarefas, public.crm_kanban_checklists, public.crm_kanban_comentarios TO service_role;
GRANT SELECT ON public.crm_kanban_tarefas, public.crm_kanban_checklists, public.crm_kanban_comentarios TO authenticated;

DROP POLICY IF EXISTS "kanban tarefas: equipe responsável lê" ON public.crm_kanban_tarefas;
CREATE POLICY "kanban tarefas: equipe responsável lê" ON public.crm_kanban_tarefas FOR SELECT TO authenticated
  USING (public.crm_kanban_tarefa_visivel(advogado_id, ficha_id, area_juridica, criado_por, is_teste));
DROP POLICY IF EXISTS "kanban checklists: quem vê o card" ON public.crm_kanban_checklists;
CREATE POLICY "kanban checklists: quem vê o card" ON public.crm_kanban_checklists FOR SELECT TO authenticated
  USING (public.crm_kanban_pode_ver(entidade_tipo, entidade_id));
DROP POLICY IF EXISTS "kanban comentarios: quem vê o card" ON public.crm_kanban_comentarios;
CREATE POLICY "kanban comentarios: quem vê o card" ON public.crm_kanban_comentarios FOR SELECT TO authenticated
  USING (public.crm_kanban_pode_ver(entidade_tipo, entidade_id));

COMMENT ON TABLE public.crm_kanban_tarefas IS 'v20: cards da esteira jurídica. Leitura por RLS; escrita só pelas RPCs crm_kanban_*.';
COMMENT ON TABLE public.crm_kanban_checklists IS 'v20: checklist de fichas e tarefas. Leitura por RLS; escrita só por crm_kanban_checklist_salvar.';
COMMENT ON TABLE public.crm_kanban_comentarios IS 'v20: comentários e movimentações (append-only). Leitura por RLS; escrita só pelas RPCs.';


-- =====================================================================
-- 4. AUXILIARES (SECURITY INVOKER, sem EXECUTE para a API: só as RPCs abaixo chamam)
-- =====================================================================
-- Rótulo das colunas: igual a COLUNAS_COMERCIAL/COLUNAS_JURIDICAS (src/lib/kanban-regras.ts) e às
-- etapas de ETAPA_INFO (src/lib/funil.ts). O check_integration confere.
CREATE OR REPLACE FUNCTION public.crm_kanban_rotulo_coluna(p_tipo text, p_coluna text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT x.rotulo FROM (VALUES
    ('ficha', 'novo_lead', 'Novo lead'),
    ('ficha', 'primeiro_contato', 'Primeiro contato'),
    ('ficha', 'em_conversa', 'Em conversa'),
    ('ficha', 'horario_confirmado', 'Horário confirmado'),
    ('ficha', 'diagnostico_ofertado', 'Diagnóstico ofertado'),
    ('ficha', 'diagnostico_pago', 'Diagnóstico pago'),
    ('ficha', 'em_analise', 'Em análise'),
    ('ficha', 'proposta', 'Proposta'),
    ('ficha', 'cliente_ativo', 'Cliente ativo'),
    ('ficha', 'encerrado', 'Encerrado'),
    ('ficha', 'sem_resposta', 'Sem resposta'),
    ('ficha', 'perdido', 'Perdido'),
    ('tarefa', 'triagem', 'Triagem / Backlog'),
    ('tarefa', 'elaboracao', 'Em Elaboração'),
    ('tarefa', 'revisao', 'Revisão'),
    ('tarefa', 'protocolado', 'Protocolado / Aguardando'),
    ('tarefa', 'audiencia', 'Audiência / Diligência'),
    ('tarefa', 'concluido', 'Concluído')
  ) x(tipo, coluna, rotulo)
  WHERE x.tipo = p_tipo AND x.coluna = p_coluna;
$$;

-- Quem opera o quadro (escreve): perfil ativo da equipe real ou desenvolvedor. Devolve o id.
CREATE OR REPLACE FUNCTION public.crm_kanban_exigir_operador()
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.advogado_atual_id();
  v_cargo text := public.crm_cargo_atual();
BEGIN
  IF v_eu IS NULL OR v_cargo IS NULL THEN
    RAISE EXCEPTION 'Seu login não está ligado a um cadastro ativo.' USING ERRCODE = '42501', HINT = 'crm_sem_perfil';
  END IF;
  IF v_cargo NOT IN ('socio', 'advogado', 'estagiario', 'desenvolvedor') THEN
    RAISE EXCEPTION 'O Kanban é só leitura para o seu cargo.' USING ERRCODE = '42501', HINT = 'crm_kanban_somente_leitura';
  END IF;
  RETURN v_eu;
END;
$$;

-- Texto livre: limpa controle, confere tamanho e recusa CPF/CNPJ (LGPD). Mesmos padrões do
-- crm_fichas_lead, sem casar dentro de sequências maiores (número de processo, telefone).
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
     OR v ~ '(^|[^0-9])[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}([^0-9]|$)' THEN
    RAISE EXCEPTION 'Não registre CPF/CNPJ em texto livre (LGPD).' USING ERRCODE = '23514', HINT = 'crm_dado_pessoal';
  END IF;
  RETURN nullif(v, '');
END;
$$;

-- Número CNJ (20 dígitos) formatado; vazio = NULL.
CREATE OR REPLACE FUNCTION public.crm_kanban_processo(p_valor text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE d text := regexp_replace(coalesce(p_valor, ''), '[^0-9]', '', 'g');
BEGIN
  IF d = '' THEN RETURN NULL; END IF;
  IF char_length(d) <> 20 THEN
    RAISE EXCEPTION 'Número do processo: use o padrão CNJ (20 dígitos).' USING ERRCODE = '22023', HINT = 'crm_kanban_processo_invalido';
  END IF;
  RETURN substr(d, 1, 7) || '-' || substr(d, 8, 2) || '.' || substr(d, 10, 4) || '.' || substr(d, 14, 1) || '.'
         || substr(d, 15, 2) || '.' || substr(d, 17, 4);
END;
$$;

-- Responsável: desenvolvedor só ele mesmo; equipe real, quem já enxerga (sócio: escritório; titular:
-- ele e os estagiários; estagiário: ele), sempre da equipe real ativa.
CREATE OR REPLACE FUNCTION public.crm_kanban_validar_responsavel(p_eu uuid, p_alvo uuid)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF p_alvo IS NULL THEN
    RAISE EXCEPTION 'Escolha o responsável.' USING ERRCODE = '22023', HINT = 'crm_kanban_responsavel_invalido';
  END IF;
  IF public.crm_cargo_atual() = 'desenvolvedor' THEN
    IF p_alvo <> p_eu THEN
      RAISE EXCEPTION 'Conta de desenvolvedor só atribui tarefas a si mesma.' USING ERRCODE = '42501', HINT = 'crm_kanban_responsavel_invalido';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.advogados a WHERE a.id = p_alvo AND a.ativo IS TRUE AND a.cargo IN ('advogado', 'socio', 'estagiario'))
        OR NOT public.pode_acessar_ficha(p_alvo) THEN
    RAISE EXCEPTION 'Você não pode atribuir tarefas a essa pessoa.' USING ERRCODE = '42501', HINT = 'crm_kanban_responsavel_invalido';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_kanban_exigir_operador(), public.crm_kanban_texto(text, text, integer, integer, boolean),
  public.crm_kanban_processo(text), public.crm_kanban_validar_responsavel(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_kanban_rotulo_coluna(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_kanban_rotulo_coluna(text, text) TO authenticated, service_role;


-- =====================================================================
-- 5. LEITURA: views do quadro
-- =====================================================================
DROP VIEW IF EXISTS public.vw_kanban_comercial_leitura;
DROP VIEW IF EXISTS public.vw_kanban_tarefas;
DROP FUNCTION IF EXISTS public.crm_kanban_comercial();

-- Quadro comercial (todos os cargos). Mesmo filtro de crm_rastreamento_leads (v18): cada cargo vê o
-- que já via; marketing vê a equipe real sem próxima ação (texto interno) nem valor. Nunca relato nem CPF.
CREATE OR REPLACE FUNCTION public.crm_kanban_comercial()
RETURNS TABLE (ficha_id uuid, nome_cliente text, telefone text, area text, etapa text, prioridade text, temperatura text,
  proxima_acao text, proxima_acao_em timestamptz, etapa_desde timestamptz, criado_em timestamptz,
  advogado_id uuid, advogado_nome text, origem_cadastro text, status_qualificacao text,
  classificacao_diagnostico text, prioridade_diagnostico text, checklist_total bigint, checklist_feitos bigint,
  valor_contratado numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH eu AS (SELECT public.crm_cargo_atual() AS cargo)
  SELECT f.id, f.nome_cliente, f.telefone, f.area_identificada, f.etapa_funil,
         CASE translate(lower(btrim(coalesce(f.prioridade, ''))), 'é', 'e') WHEN 'alta' THEN 'alta' WHEN 'baixa' THEN 'baixa' ELSE 'media' END,
         f.temperatura,
         CASE WHEN eu.cargo = 'marketing_digital' THEN NULL ELSE f.proxima_acao END,
         f.proxima_acao_em, coalesce(f.etapa_desde, f.created_at), f.created_at,
         f.advogado_id, adv.nome, f.origem_cadastro, f.status_qualificacao,
         f.qualificacao_dados ->> 'classificacao_diagnostico', f.qualificacao_dados ->> 'prioridade_diagnostico',
         coalesce(ck.total, 0), coalesce(ck.feitos, 0),
         CASE WHEN eu.cargo = 'marketing_digital' THEN NULL ELSE ct.valor END
    FROM public.fichas_clientes f
    CROSS JOIN eu
    LEFT JOIN public.advogados adv ON adv.id = f.advogado_id
    LEFT JOIN LATERAL (SELECT count(*) AS total, count(*) FILTER (WHERE c.concluido) AS feitos
                         FROM public.crm_kanban_checklists c WHERE c.entidade_tipo = 'ficha' AND c.entidade_id = f.id) ck ON true
    LEFT JOIN LATERAL (SELECT sum(c.valor_total) AS valor FROM public.fin_contratos c
                        WHERE c.ficha_id = f.id AND NOT c.cancelado AND c.tipo IN ('honorarios', 'exito')) ct ON true
   WHERE (f.etapa_funil NOT IN ('encerrado', 'perdido', 'sem_resposta') OR coalesce(f.etapa_desde, f.created_at) > now() - interval '90 days')
     AND CASE WHEN eu.cargo IS NULL THEN false
              WHEN eu.cargo = 'marketing_digital' THEN (f.advogado_id IS NULL OR adv.cargo IN ('advogado', 'socio', 'estagiario'))
              WHEN eu.cargo IN ('socio', 'advogado', 'estagiario', 'desenvolvedor') THEN public.crm_pode_acessar_ficha_id(f.id)
              ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.crm_kanban_comercial() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_kanban_comercial() TO authenticated, service_role;
COMMENT ON FUNCTION public.crm_kanban_comercial() IS
  'v20: quadro comercial do Kanban (sem relato nem CPF). Filtra pelo cargo do JWT, como crm_rastreamento_leads. Aviso 0029: intencional.';

CREATE VIEW public.vw_kanban_comercial_leitura WITH (security_invoker = true) AS
  SELECT * FROM public.crm_kanban_comercial();

-- Esteira jurídica: RLS da tarefa, da ficha (nome) e de advogados (nome) valem para quem consulta.
CREATE VIEW public.vw_kanban_tarefas WITH (security_invoker = true) AS
  SELECT t.id, t.titulo, t.descricao, t.area_juridica, t.coluna, t.posicao, t.prioridade, t.prazo_fatal, t.numero_processo,
         t.ficha_id, f.nome_cliente AS ficha_nome, t.advogado_id, a.nome AS advogado_nome, t.criado_por, t.is_teste,
         t.created_at, t.updated_at,
         (SELECT count(*) FROM public.crm_kanban_checklists c WHERE c.entidade_tipo = 'tarefa' AND c.entidade_id = t.id) AS checklist_total,
         (SELECT count(*) FROM public.crm_kanban_checklists c WHERE c.entidade_tipo = 'tarefa' AND c.entidade_id = t.id AND c.concluido) AS checklist_feitos
    FROM public.crm_kanban_tarefas t
    LEFT JOIN public.fichas_clientes f ON f.id = t.ficha_id
    LEFT JOIN public.advogados a ON a.id = t.advogado_id;

REVOKE ALL ON public.vw_kanban_comercial_leitura, public.vw_kanban_tarefas FROM PUBLIC, anon;
GRANT SELECT ON public.vw_kanban_comercial_leitura, public.vw_kanban_tarefas TO authenticated, service_role;


-- =====================================================================
-- 6. RPCs (SECURITY DEFINER, search_path = ''): conferem o usuário e gravam a autoria.
-- =====================================================================
-- Mover card. Ficha: troca a etapa real (o gatilho crm_fichas_lead sincroniza status e datas); "Perdido"
-- exige motivo; lead ativo sem próxima ação ganha uma para hoje (regra de ouro). Tarefa: troca a coluna.
-- Em ambos, registra a movimentação no histórico com o nome do autor.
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

-- Nova tarefa. Desenvolvedor: sempre de teste e para si. Responsável padrão: quem cria.
CREATE OR REPLACE FUNCTION public.crm_kanban_tarefa_criar(p_titulo text, p_descricao text DEFAULT NULL,
  p_area_juridica text DEFAULT 'tributario', p_coluna text DEFAULT 'triagem', p_prioridade text DEFAULT 'media',
  p_prazo_fatal timestamptz DEFAULT NULL, p_numero_processo text DEFAULT NULL, p_ficha_id uuid DEFAULT NULL,
  p_advogado_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.crm_kanban_exigir_operador();
  v_dev boolean := public.crm_cargo_atual() = 'desenvolvedor';
  v_nome text;
  v_coluna text := coalesce(nullif(btrim(p_coluna), ''), 'triagem');
  v_resp uuid := coalesce(p_advogado_id, v_eu);
  v_id uuid;
BEGIN
  IF (SELECT count(*) FROM public.crm_kanban_tarefas WHERE criado_por = v_eu AND created_at > now() - interval '1 hour') >= 60 THEN
    RAISE EXCEPTION 'Muitas tarefas criadas na última hora. Tente mais tarde.' USING ERRCODE = '54000', HINT = 'crm_kanban_limite';
  END IF;
  IF public.crm_kanban_rotulo_coluna('tarefa', v_coluna) IS NULL THEN
    RAISE EXCEPTION 'Coluna inválida.' USING ERRCODE = '22023', HINT = 'crm_kanban_coluna_invalida';
  END IF;
  IF p_ficha_id IS NOT NULL AND NOT public.crm_pode_acessar_ficha_id(p_ficha_id) THEN
    RAISE EXCEPTION 'Ficha não encontrada ou sem permissão.' USING ERRCODE = '42501', HINT = 'crm_kanban_ficha_invalida';
  END IF;
  PERFORM public.crm_kanban_validar_responsavel(v_eu, v_resp);

  INSERT INTO public.crm_kanban_tarefas (titulo, descricao, area_juridica, coluna, posicao, prioridade, prazo_fatal,
                                         numero_processo, ficha_id, advogado_id, criado_por, is_teste)
  VALUES (public.crm_kanban_texto(p_titulo, 'Título', 2, 200),
          public.crm_kanban_texto(p_descricao, 'Descrição', 0, 2000, true),
          coalesce(nullif(btrim(p_area_juridica), ''), 'tributario'), v_coluna,
          coalesce((SELECT max(x.posicao) FROM public.crm_kanban_tarefas x WHERE x.coluna = v_coluna), 0) + 1,
          coalesce(nullif(btrim(p_prioridade), ''), 'media'), p_prazo_fatal,
          public.crm_kanban_processo(p_numero_processo), p_ficha_id, v_resp, v_eu, v_dev)
  RETURNING id INTO v_id;

  SELECT nome INTO v_nome FROM public.advogados WHERE id = v_eu;
  INSERT INTO public.crm_kanban_comentarios (entidade_tipo, entidade_id, autor_id, tipo, texto, coluna_destino)
  VALUES ('tarefa', v_id, v_eu, 'movimentacao',
          coalesce(v_nome, 'Alguém') || ' criou o card em "' || public.crm_kanban_rotulo_coluna('tarefa', v_coluna) || '".', v_coluna);
  RETURN v_id;
END;
$$;

-- Atualiza campos da tarefa (só as chaves enviadas). A coluna muda só por crm_kanban_mover_card.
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

-- Checklist: cria (p_item_id NULL), renomeia/marca, ou exclui (p_excluir).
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

-- Comentário interno (append-only; autor pelo JWT).
CREATE OR REPLACE FUNCTION public.crm_kanban_comentario_criar(p_entidade_tipo text, p_entidade_id uuid, p_texto text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_eu uuid := public.crm_kanban_exigir_operador();
  v_id uuid;
BEGIN
  IF p_entidade_tipo NOT IN ('ficha', 'tarefa') OR NOT public.crm_kanban_pode_ver(p_entidade_tipo, p_entidade_id) THEN
    RAISE EXCEPTION 'Card não encontrado ou sem permissão.' USING ERRCODE = '42501', HINT = 'crm_kanban_sem_acesso';
  END IF;
  IF (SELECT count(*) FROM public.crm_kanban_comentarios WHERE autor_id = v_eu AND tipo = 'comentario'
        AND created_at > now() - interval '1 hour') >= 120 THEN
    RAISE EXCEPTION 'Muitos comentários na última hora. Tente mais tarde.' USING ERRCODE = '54000', HINT = 'crm_kanban_limite';
  END IF;
  INSERT INTO public.crm_kanban_comentarios (entidade_tipo, entidade_id, autor_id, tipo, texto)
  VALUES (p_entidade_tipo, p_entidade_id, v_eu, 'comentario', public.crm_kanban_texto(p_texto, 'Comentário', 1, 2000, true))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_kanban_mover_card(text, uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_kanban_tarefa_criar(text, text, text, text, text, timestamptz, text, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_kanban_tarefa_atualizar(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_kanban_checklist_salvar(text, uuid, uuid, text, boolean, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.crm_kanban_comentario_criar(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_kanban_mover_card(text, uuid, text, text),
  public.crm_kanban_tarefa_criar(text, text, text, text, text, timestamptz, text, uuid, uuid),
  public.crm_kanban_tarefa_atualizar(uuid, jsonb), public.crm_kanban_checklist_salvar(text, uuid, uuid, text, boolean, boolean),
  public.crm_kanban_comentario_criar(text, uuid, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.crm_kanban_mover_card(text, uuid, text, text) IS
  'v20: move card (etapa da ficha ou coluna da tarefa) e registra a movimentação. Valida o chamador por dentro. Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_kanban_tarefa_criar(text, text, text, text, text, timestamptz, text, uuid, uuid) IS
  'v20: cria tarefa da esteira jurídica (autoria e is_teste pelo JWT). Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_kanban_tarefa_atualizar(uuid, jsonb) IS
  'v20: atualiza tarefa (lista fechada de campos) e registra no histórico. Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_kanban_checklist_salvar(text, uuid, uuid, text, boolean, boolean) IS
  'v20: checklist de ficha ou tarefa. Valida o chamador por dentro. Aviso 0029: intencional.';
COMMENT ON FUNCTION public.crm_kanban_comentario_criar(text, uuid, text) IS
  'v20: comentário interno (append-only, autor pelo JWT). Aviso 0029: intencional.';

NOTIFY pgrst, 'reload schema';
COMMIT;
