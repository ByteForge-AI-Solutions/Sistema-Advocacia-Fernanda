---
name: appsec-juridico
description: Auditoria e blindagem completa de cibersegurança para CRM jurídico (Next.js + Supabase), combinando OWASP Top 10, Zero Trust/RLS, Storage privado, validação estrita e compliance LGPD/OAB.
---

# Diretrizes de Segurança Impecável (AppSec Jurídico + OWASP)

Sempre que criar, revisar ou modificar código neste repositório, aplique rigorosamente todos os controles abaixo:

## 1. Zero Trust, Banco de Dados & RLS (Supabase)
- Nenhuma tabela no Supabase pode existir sem `ENABLE ROW LEVEL SECURITY`.
- Nenhuma política pode usar `USING (true)` de forma irrestrita para usuários autenticados.
- Contas de desenvolvedor (`is_dev = true` ou equivalente) nunca podem visualizar, listar ou alterar registros de advogados/sócios reais, e vice-versa.
- Estagiários nunca podem excluir registros financeiros, contratos, documentos ou fichas.
- Todas as funções `SECURITY DEFINER` no PostgreSQL devem definir explicitamente `SET search_path = ''` (ou `public`) e validar permissões do chamador para evitar escalonamento de privilégios. O padrão deste repositório é `SET search_path = ''`, com todos os objetos qualificados (`public.tabela`, `auth.jwt()`): é o mais restritivo e não deve ser trocado por `public` nas funções existentes.

## 2. OWASP Top 10, APIs, Server Actions & Validação
- **Controle de Acesso & Anti-IDOR:** Nunca confie apenas na interface (UI). Valide sessão autenticada, cargo (`role`) e vínculo com o registro no servidor (Server Actions / Route Handlers) antes de qualquer leitura, edição ou exclusão.
- **Validação Estrita de Inputs:** Todo payload externo, formulário ou Server Action deve ser validado no servidor com schemas estritos (ex: Zod), rejeitando campos inesperados e prevenindo Injection (SQL/NoSQL/Command).
- **Segredos e Variáveis de Ambiente:** Nunca exponha `SUPABASE_SERVICE_ROLE_KEY` ou tokens privados no front-end ou em variáveis `NEXT_PUBLIC_`.
- **Webhooks & Integrações:** Endpoints de webhook (bot/WhatsApp) devem validar assinatura criptográfica ou token secreto via header antes de processar qualquer dado, além de aplicar rate limiting.
- **Prevenção de SSRF e CSRF:** Bloqueie redirecionamentos abertos e requisições servidor-servidor para URLs não validadas; garanta proteção nativa contra CSRF nas mutações.

## 3. Proteção de Arquivos e Storage (LGPD)
- Buckets devem ser estritamente privados (`public = false`).
- Acesso a documentos apenas via Signed URLs temporárias (máximo 120 segundos).
- Bloqueio rigoroso de MIME types ativos/perigosos (HTML, SVG, JS, executáveis) e validação do tipo real e tamanho máximo no servidor para prevenir Stored XSS.
- Nomes de arquivos armazenados no Storage devem ser UUIDs anônimos; nunca incluir nomes de clientes, CPFs ou CNPJs na URL ou caminho do arquivo.

## 4. Hardening Web, Logs e Compliance OAB/LGPD
- **Headers de Segurança HTTP:** Manter no `next.config` os headers `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` e `Content-Security-Policy` (CSP) ajustada ao Supabase.
- **Higiene de Logs e Erros:** Nunca registrar tokens, chaves de API, CPFs, CNPJs ou dados sensíveis em `console.log` ou expor stack traces nas respostas de erro ao cliente.
- **Travamento OAB/LGPD:** Garantir que textos livres de triagem/etiquetas não armazenem CPF/CNPJ e que scripts/automações respeitem a flag `Não contatar` e as regras éticas da OAB.
- **Dependências:** Verificar vulnerabilidades conhecidas (`npm audit`) sempre que pacotes forem adicionados ou atualizados.

## 5. Verificações permanentes v18–v21 (auditoria AppSec de 06/12/2026)
Achados reais corrigidos na migração `20261206_v21_hardening_seguranca.sql`. Toda revisão deve reconferir os cinco itens abaixo, e todo código novo deve respeitá-los. Cada um tem teste negativo em `04-banco-dados/tests/testar_rls.mjs` (seção 8n) ou nos testes das Edges, além de uma asserção em `01-agentes-ia/tests/check_integration.py`.

### 5.1 Ver não é editar: ficha sem titularidade no Kanban
- RPC `SECURITY DEFINER` que **altera** uma ficha deve exigir a regra de **edição**, nunca a de leitura. `crm_pode_acessar_ficha_id` e `crm_kanban_pode_ver` são regras de **leitura**: incluem as fichas sem responsável da área, que o RLS só libera para SELECT (política `crm fichas sem responsavel`).
- `crm_kanban_mover_card` e `crm_kanban_checklist_salvar` (ficha) chamam `crm_kanban_pode_editar('ficha', id)`: ficha **com** responsável e `pode_acessar_ficha(advogado_id)`, a mesma regra da política de UPDATE de `fichas_clientes`. Ficha sem responsável é recusada com o HINT `crm_kanban_assumir_antes`; quem quiser operar a ficha a assume antes (`crm_ficha_assumir`).
- Motivo: mover para `cliente_ativo` ou `horario_confirmado` dispara a conversão de anúncio (`crm_conversao_na_etapa`). Escrever pela regra de leitura permitia disparar evento para Meta/Google e mudar o funil de um lead que não é seu.
- Teste: titular da área e sócia **veem** a ficha sem responsável no quadro, mas não a movem, não mexem no checklist e não geram linha em `crm_conversoes_ads`. Depois de `crm_ficha_assumir`, movem.

### 5.2 Sem edição de tarefa de outra carteira
- `crm_kanban_tarefa_atualizar`, `crm_kanban_mover_card('tarefa')` e `crm_kanban_checklist_salvar('tarefa')` exigem `crm_kanban_pode_editar('tarefa', id)`:
  - pelo responsável da tarefa (`pode_acessar_ficha(advogado_id)`);
  - sem responsável, quem criou ou o titular da área;
  - desenvolvedor, só as próprias tarefas de teste.
- O atalho "vejo a ficha ligada, então vejo a tarefa" vale **só para leitura e comentário**. Comentário é append-only e tem autoria pelo JWT. Recusa: HINT `crm_kanban_somente_responsavel`.
- `crm_kanban_pode_editar` não tem EXECUTE para `authenticated`/`anon`: só as RPCs a chamam.
- Teste: a titular que só vê a tarefa da sócia pela ficha ligada não altera, não move e não mexe no checklist, mas comenta. Estagiária, desenvolvedor e marketing também não alteram.
- Ao criar uma RPC nova de escrita, compare a condição dela com a política de UPDATE/DELETE da tabela-alvo. Não reutilize a função de visibilidade.

### 5.3 CPF/CNPJ com dígitos verificadores no banco
- Regex de formato (`000.000.000-00`) não basta. O banco confere os **dígitos verificadores**, como `contemDocumentoPessoal` (`src/lib/leads.ts`) faz no CRM:
  - `crm_documento_valido(digitos)`: CPF de 11 ou CNPJ de 14 dígitos, recusando sequência repetida;
  - `crm_documento_no_texto(texto)`: encontra documento válido escrito com espaço, ponto, barra, hífen ou sem pontuação;
  - `crm_remover_documento(texto)`: troca o documento por `[documento removido]`.
- Onde se aplica:
  - **recusa:** `crm_kanban_texto` (título, descrição, checklist e comentário);
  - **remoção:** `crm_qualificacao_normalizar` (o `qualificacao_dados` é lido pelo marketing na jornada) e respostas de texto livre do `crm_form_enviar`.
- Texto livre novo gravado pelo banco (RPC, gatilho ou Edge) deve usar essas funções, não um regex próprio.
- Não pode haver falso positivo: número CNJ (20 dígitos) e telefone continuam aceitos. O teste confere `52998224725`, `529 982 247 25`, `11222333000181` e `11 222 333 0001 81`.

### 5.4 Diagnóstico e prioridade nunca vêm do link
- Os 8 campos do diagnóstico tributário (`tipo_divida`, `valor_divida`, `regime_tributario`, `situacao_divida`, `maior_problema`, `resultado_buscado`, `decisor_financeiro` e `prazo_resolucao`), além de `prioridade_diagnostico` e `classificacao_diagnostico`, só entram pelas **respostas** das perguntas com "Salvar como". A defesa tem 3 camadas:
  1. a Edge `submeter-formulario-campanha` recusa esses campos em `qualificacao` ou soltos no corpo (`validarQualificacao`, lista fechada `CAMPOS_QUALIFICACAO` com 15 campos);
  2. `crm_form_enviar` (4 argumentos) descarta essas chaves de `p_qualificacao` (`p_qualificacao - ARRAY[...]`);
  3. `crm_qualificacao_normalizar` sempre recalcula prioridade e selo (`crm_diagnostico_classificar`).
- Campo derivado novo que influencie prioridade, temperatura ou roteamento deve entrar nas 3 camadas.
- Teste: formulário sem as perguntas do diagnóstico, com `p_qualificacao` forjada (`situacao_divida = bloqueio_penhora` e `prioridade_diagnostico = alta`), fica com prioridade `media` e sem essas chaves.

### 5.5 Tokens internos com no mínimo 32 caracteres
- Os tokens de cabeçalho das Edges chamadas por agendador (pg_cron/n8n), `NOTIFICACOES_TOKEN` (`x-notificacao-token`, `notificar-reuniao-advogado`) e `ADS_DISPARO_TOKEN` (`x-disparo-token`, `disparar-conversao-ads`), precisam ter **32 caracteres ou mais**. Gere com `openssl rand -hex 32`.
- `fixedTimeEquals` recusa quando o segredo configurado é curto (`b.length < MIN_TOKEN`, com `MIN_TOKEN = 32`). Configuração fraca deixa a função **fechada**, nunca aberta, mesmo que o pedido envie o próprio valor.
- O token é conferido em tempo constante e **antes** de `bloqueado(ip)`, para que o agendador legítimo nunca seja barrado por IP forjado.
- O `status` do disparo mostra `agendadorConfigurado = false` quando o token é curto.
- Token interno novo deve seguir o mesmo padrão, com teste negativo usando `"123"` e um valor de 31 caracteres.
- **Antes de implantar**, confira o tamanho dos secrets no Supabase. Token curto em produção para os avisos de reunião e o disparo automático de conversões.
