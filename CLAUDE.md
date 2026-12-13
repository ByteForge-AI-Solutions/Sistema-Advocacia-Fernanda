# CLAUDE.md

Guia para o Claude Code trabalhar neste repositório: Recepcionista Jurídico IA & CRM de Triagem do escritório **Dias e Fernandes Advocacia**.

## Estrutura do repositório

- `01-agentes-ia/`: fluxos n8n, prompts de triagem e regras multimodais. `tests/check_integration.py` é o teste de integração do repositório inteiro.
- `02-backend-integracao/`: webhooks, travas de mídia, lógica de prioridade e APIs de tribunais.
  - `supabase/functions/`: Edge Functions (Deno) com os testes `*.test.ts` ao lado; `_shared/` tem o código comum (segurança, limites, rede segura).
  - Caminhos críticos: `outbound-agenda/` (agenda da Cláudia), `receber-lead-outbound/` (handoff do Motor), `notificar-reuniao-advogado/` (aviso no WhatsApp do advogado) e `meta-webhook/` (bot receptivo).
  - `scripts/importar-pgfn.mjs`: importador local da PGFN.
- `03-crm-frontend/`: CRM em Next.js (App Router + TypeScript + Tailwind CSS), com `@supabase/supabase-js` e `lucide-react`. Os testes ficam em `tests/*.test.mjs`.
- `04-banco-dados/`: `schema.sql` com a modelagem do Supabase (PostgreSQL), `migrations/` (incrementais) e `tests/` (teste de invasão do RLS em PGlite).
- `05-contratos-compartilhados/`: contratos de dados com o bot (`contratos-bot.ts`).
- `STATUS.md`: estado operacional deste repositório **e** do Motor Outbound (`../Motor-Outbound-WhatsApp`).

**Fuso oficial (v26): horário de Brasília (`America/Sao_Paulo`)** em todo o ecossistema (CRM, Edge Functions, n8n e Motor Outbound: agenda, agendamento da Cláudia, avisos, janela de disparo das campanhas, relatórios e filtros). O banco guarda instantes (`timestamptz`); o fuso só entra na leitura, na digitação e no cálculo de "hoje". Toda tela usa `timeZone: FUSO_BRASILIA` e os utilitários `*Brasilia` de `src/lib/datas.ts`, nunca o fuso do aparelho (um computador em Cuiabá vê e grava Brasília). As regras permanentes do agendamento estão em `outbound-agenda` (v24–v26), na migração v24 e em `src/lib/datas.ts`, descritos abaixo.

Credenciais ficam em `.env`/`.env.local` (ignorados pelo git). Os dados são sensíveis (LGPD): nunca registre CPF, telefone ou relato de cliente em logs, commits ou fixtures reais.

## Rotina de trabalho

- **Antes de qualquer tarefa operacional** (deploy, migração, campanha, importação ou limpeza de dados), leia `STATUS.md`. **Ao concluir cada entrega**, atualize esse arquivo, mesmo quando a mudança foi feita só no Motor. O estado operacional fica só nele, não neste CLAUDE.md nem no do Motor.
- **Segredos:** não abra, não copie, não cite e não faça commit de `.env`, `.env.local` (inclusive `03-crm-frontend/.env.local`), credenciais, tokens, chaves (`service_role`, Meta, OpenAI, Motor) ou valores de `supabase secrets`. Para saber o nome de uma variável, consulte `.env.example`, `01-agentes-ia/config.example.env` e este arquivo.
- **Validação por tipo de entrega:**
  - **Front (`03-crm-frontend/`)**, rodar dentro da pasta: `npx tsc --noEmit`, `npm run lint` e `npm run build`, com `NODE_OPTIONS="--max-old-space-size=640 --max-semi-space-size=2"`. O pacote não tem script `test`; os `tests/*.test.mjs` rodam pelo `check_integration.py`.
  - **Edge Functions (`02-backend-integracao/supabase/functions/`):** os `*.test.ts` rodam com `node --test` pelo `check_integration.py`. O CRM não tem `deno.json` e o `deno check` não faz parte da validação daqui.
  - **Banco (`04-banco-dados/`):** migração nova entra em `MIGRACOES` de `tests/aplicar.mjs`, e o teste roda dentro de `04-banco-dados/tests` com `npm ci && npm test` (sem o `NODE_OPTIONS` acima).
  - **Toda entrega:** `py 01-agentes-ia/tests/check_integration.py`, na raiz. Ele também roda o teste de RLS, se `node_modules` existir. A última asserção só passa numa cópia sem `.env.local` (seção "Hashes").
- **Arquivos protegidos** (8 hashes no `check_integration.py`: `advogados.ts`, `agenda.ts`, `disponibilidade.ts`, `fichas.ts`, `auth-provider.tsx`, `reuniao-modal.tsx`, `app/painel/page.tsx` e `schema.sql`): crie a funcionalidade em arquivo novo. Se a mudança for inevitável, faça só o mínimo e:
  1. renove o hash no teste, com um comentário datado (como o da v26 para `reuniao-modal.tsx`);
  2. registre a mudança na seção "Hashes" deste arquivo;
  3. avise a equipe do bot e anote o aviso, ou a falta dele, em `STATUS.md`.

## Banco de dados (`04-banco-dados/schema.sql`)

### `advogados`
Advogados titulares e estagiários do escritório.

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `nome` | TEXT NOT NULL | |
| `email` | TEXT UNIQUE | Usado para vincular ao login (Supabase Auth). O `schema.sql` não preenche, mas os e-mails já foram cadastrados direto no Supabase. |
| `cargo` | TEXT | `'advogado'` (padrão), `'socio'` (migração v4), `'estagiario'`, `'desenvolvedor'` (conta de teste, seção 8) ou `'marketing_digital'` (v13). O CHECK `advogados_cargo_valido` (v4, ampliado na v13) aceita os 5 valores |
| `supervisor_id` | UUID FK → `advogados.id` | Preenchido **apenas** para estagiários |
| `areas_atuacao` | TEXT[] NOT NULL | Valores da lista de áreas abaixo |
| `ativo` | BOOLEAN | Padrão `true`; inativos não recebem casos |
| `ultima_atribuicao` | TIMESTAMPTZ | Controla o rodízio (round-robin): recebe o caso quem tem o valor mais antigo |
| `slug` | TEXT | v16: link individual de campanha (`/f/<formulário>?adv=<slug>`). Único, formato `a-z0-9-`, preenchido para advogados e sócios ativos |
| `created_at` | TIMESTAMPTZ | |

### `fichas_clientes`
Ficha estruturada gerada pela IA ao fim da triagem.

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | UUID PK | |
| `nome_cliente` | TEXT NOT NULL | |
| `cpf` | TEXT | Opcional |
| `telefone` | TEXT NOT NULL | Mesmo formato de `conversas_memoria.telefone_cliente` |
| `area_identificada` | TEXT NOT NULL | Uma das 6 áreas jurídicas |
| `prioridade` | TEXT NOT NULL | `'alta'`, `'media'` (padrão) ou `'baixa'` |
| `motivo_prioridade` | TEXT | Justificativa da urgência |
| `resumo_fatos` | TEXT NOT NULL | Resumo jurídico gerado pela IA |
| `documentos_urls` | TEXT[] | Arquivos enviados pelo cliente |
| `processos_encontrados` | JSONB | Resultado da consulta processual (array) |
| `advogado_id` | UUID FK → `advogados.id` | Responsável atribuído pelo roteamento |
| `status_atendimento` | TEXT | `'novo'` (padrão), `'em_analise'`, `'agendado'` ou `'finalizado'` |
| `created_at` | TIMESTAMPTZ | |
| `proxima_acao` / `proxima_acao_em` | TEXT (≤ 280) / TIMESTAMPTZ | Migração v5. **Regra de ouro:** lead ativo (status ≠ `finalizado`) não é salvo sem as duas. O trigger `crm_fichas_lead` cobra isso só em edição direta do CRM (`current_user = 'authenticated'`); bot e RPCs `SECURITY DEFINER` passam. O texto recusa CPF/CNPJ |
| `faixa_divida` | TEXT | v5: `'ate_50k'`, `'50k_100k'`, `'100k_500k'` ou `'acima_500k'`. Só a faixa, nunca o valor exato (LGPD) |
| `bloqueio_penhora` | BOOLEAN | v5: bloqueio de conta, penhora ou citação recebida. Quando verdadeiro, o lead é urgente |
| `dor_principal` | TEXT | v5: `'certidao'`, `'bens'`, `'execucao'`, `'parcelamento'` ou `'outra'` |
| `onde_divida` | TEXT[] | v5: subconjunto de `receita`, `pgfn`, `estado`, `municipio` e `justica` |
| `temperatura` | TEXT | v5, **calculada pelo banco** (`crm_temperatura_lead`): `'urgente'`, `'quente'`, `'morno'`, `'frio'` ou NULL (não qualificado). O espelho em `src/lib/leads.ts` (`calcularTemperatura`) precisa ficar igual |

Fila do CRM (`ordenarFila` em `03-crm-frontend/src/lib/fichas.ts`):
- **Ordem:** primeiro pelo **nível de atendimento**. Urgente vem antes de tudo; quente vale o mesmo que alta, morno o mesmo que média e frio o mesmo que baixa. Sem temperatura, vale a `prioridade` do bot. Depois, por `prioridade` e por `created_at`, da mais antiga para a mais nova.
- Como `prioridade` é TEXT, ordene com um mapeamento explícito, não alfabeticamente. A função também normaliza variações como `'Média'`/`'MEDIA'`.
- `buscarFichas` lê os campos v5 e, se a migração não estiver aplicada (`42703`), refaz a consulta sem eles. Nesse caso `lead.disponivel = false` e a tela esconde o que é de lead.

Regras de cor, conforme o documento "CRM de leads de anúncio", seção 4:
- **Urgente:** bloqueio ou penhora.
- **Quente:** acima de R$ 100 mil e dor de certidão, bens ou execução.
- **Morno:** acima de R$ 100 mil sem urgência. Também entra aqui o caso de até R$ 100 mil **com** dor urgente, que o documento não define.
- **Frio:** até R$ 100 mil sem urgência.
- **Ajuste:** dívida só na Receita e sem urgência desce uma cor.
- **Ainda não implementado:** o ajuste "respondeu em menos de 1 h sobe uma cor".

**RLS:** a função `pode_acessar_ficha(responsavel_id)` decide o acesso. A versão em vigor é a da migração `20261118_v4_cargo_socio.sql`; a seção 5 do `schema.sql` tem a versão antiga.
- **Sócio:** vê e edita as fichas de todo o escritório, exceto as de contas `desenvolvedor`, e pode delegar para qualquer titular ou estagiário.
- **Titular:** vê e edita as fichas dele e as dos estagiários que supervisiona, e pode delegar só para esses estagiários.
- **Estagiário:** vê e edita só as dele e não consegue repassá-las.
- **Fichas sem responsável** (`advogado_id` NULL): o titular vê as da área dele e o sócio vê todas, pela política `crm fichas sem responsavel`. Quem assume chama a RPC `crm_ficha_assumir`, que também atualiza `ultima_atribuicao`.
- INSERT e DELETE são exclusivos da `service_role` (bot n8n). A única exceção é o cadastro manual pela RPC `crm_ficha_criar_manual` (v12). Desde a v12, `authenticated` nem tem o privilégio de INSERT/DELETE (antes, só o RLS barrava).
- **`advogados`:** desde a v8 não é mais legível por qualquer usuário logado. A política em vigor é "advogados: leitura restrita". A seção 5.3 do `schema.sql` mostra a política antiga.

### `conversas_memoria`
Memória da conversa do agente no WhatsApp, uma linha por cliente.

| Coluna | Tipo | Observação |
|---|---|---|
| `telefone_cliente` | TEXT PK | Identifica a conversa |
| `historico_mensagens` | JSONB | Array de mensagens (padrão `[]`) |
| `status` | TEXT | Padrão `'em_andamento'` |
| `updated_at` | TIMESTAMPTZ | |

Não há FK entre `conversas_memoria` e `fichas_clientes`. A ligação é feita pelo telefone (`telefone_cliente` = `telefone`).

### `agenda_advogados`
Compromissos e reuniões dos advogados (seção 6 do `schema.sql`).

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | UUID PK | |
| `advogado_id` | UUID NOT NULL FK → `advogados.id` | Responsável. Base do RLS. |
| `ficha_id` | UUID FK → `fichas_clientes.id` | Opcional (seção 7). `ON DELETE SET NULL`. O trigger `agenda_valida_ficha` só aceita fichas que o usuário consegue ver, e só checa quando a ficha é definida ou trocada. |
| `titulo_evento` | TEXT NOT NULL | Não pode ser vazio |
| `area_juridica` | TEXT NOT NULL | CHECK: uma das 6 áreas canônicas |
| `prioridade` | TEXT NOT NULL | CHECK: `'alta'`, `'media'` (padrão) ou `'baixa'` |
| `data_hora_inicio` | TIMESTAMPTZ NOT NULL | |
| `data_hora_fim` | TIMESTAMPTZ | Opcional; se preenchido, precisa ser depois do início |
| `status` | TEXT NOT NULL | CHECK: `'agendado'` (padrão), `'confirmado'`, `'realizado'` ou `'cancelado'` |
| `criado_em` | TIMESTAMPTZ | **No banco real é `criado_em`**, conferido em 18/11/2026. O `schema.sql` diz `created_at`, mas essa coluna não existe (dá `42703`). Já `fichas_clientes` e `advogados` usam `created_at`. |

Ao contrário das tabelas antigas, esta tem CHECKs no banco. O RLS usa a mesma `pode_acessar_ficha(advogado_id)`, mas aqui SELECT, INSERT, UPDATE e DELETE são liberados para a equipe responsável: o titular cuida dos próprios compromissos e dos seus estagiários, e o estagiário só dos dele. A chave `anon` não tem acesso.

### `disponibilidade_advogados`
Grade de atendimento: **uma linha por advogado por dia da semana** (seção 7.4). Essa é a estrutura real do Supabase, conferida em 17/11/2026; a tabela foi criada antes da seção 7, por isso **não** tem `dias_semana` nem `updated_at`.

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | UUID PK | O CRM gera com `crypto.randomUUID()` ao criar um dia novo |
| `advogado_id` | UUID FK → `advogados.id` | |
| `dia_semana` | INTEGER | 0 = domingo ... 6 = sábado (igual a `Date#getDay` e `EXTRACT(DOW)`) |
| `hora_inicio` / `hora_fim` | TIME | Horário local de Brasília, sem fuso. Cada dia tem a própria janela |
| `duracao_reuniao_min` | INTEGER | Igual em todas as linhas do advogado (o CRM grava o mesmo valor) |
| `max_reunioes_dia` | INTEGER | Idem. Limite "confortável": gera aviso no formulário, não bloqueia |
| `ativo` | BOOLEAN | `false` = não atende naquele dia. Desmarcar um dia não apaga a linha |

Gravação: `salvarMinhaDisponibilidade` faz **um único upsert por `id`**, reaproveitando a linha existente de cada dia. Não há UNIQUE (advogado_id, dia_semana) garantido no banco; a leitura usa a primeira linha ativa de cada dia. RLS: leitura via `pode_acessar_ficha` (a própria grade e a dos estagiários, usada nos avisos de conflito). Escrita só da própria grade, via `advogado_atual_id()`.

Para diagnosticar divergências de estrutura sem a chave secreta: uma consulta REST com a chave anon e `limit=0` devolve `42703` se a coluna não existe e `42501` se existe (anon não tem permissão). Um filtro com valor inválido (`?col=eq.zz`) revela o tipo da coluna na mensagem de erro.

## Migrações, bot e arquivos protegidos

- `04-banco-dados/migrations/` é **incremental**. Nunca reexecute o `schema.sql` inteiro em banco existente. Ordem de aplicação:
  1. `00_diagnostico_preinstalacao.sql` (só leitura);
  2. `20261118_bot_unificado.sql` (bot v2.1: tabelas `dfu_*`, trigger `dfu_prevenir_sobreposicao_agenda`);
  3. `20261118_v3_crm_modulos.sql`;
  4. `20261118_v4_cargo_socio.sql`: cargo `socio`, nova `pode_acessar_ficha` e sócios no rodízio do bot. Ela redefine `dfu_ofertar`, `dfu_criar_ficha` e `dfu_confirmar`, cópias literais em que só muda o filtro de cargo. **Se a migração do bot for reaplicada, reaplique a v4 depois.**
  5. `20261118_v5_leads_posvenda.sql`: campos de lead em `fichas_clientes` (próxima ação, qualificação, temperatura) e categorias de pós-venda em `processos_prazos`. Não cria políticas novas, não redefine `pode_acessar_ficha` e não toca nas funções `dfu_*`.
  6. `20261118_v6_funil_followup.sql`: funil de 12 etapas, motivo de perda, cadência de follow-up e indicadores do funil.
     - Colunas novas em `fichas_clientes`: `etapa_funil`, `etapa_desde`, `motivo_perda`, `motivo_perda_detalhe`, `cadencia_desde` e `nao_contatar`.
     - O trigger `crm_fichas_lead` (v5) é substituído.
     - Novos: tabela `crm_followup_toques` e RPCs `crm_followup_registrar` e `crm_indicadores_funil`.
     - Não toca em `pode_acessar_ficha`, nas funções `dfu_*` nem em `crm_indicadores`.
  7. `20261119_v7_financeiro_documentos.sql`: cadastro do cliente, honorários e repositório de documentos.
     - Tabelas: `clientes_cadastro`, `fin_contratos`, `fin_parcelas` e `fichas_documentos`.
     - Bucket **privado** `documentos-clientes` (20 MB; PDF, imagens, DOCX e XLSX), com políticas em `storage.objects`.
     - Funções: `crm_pode_acessar_ficha_id`, `crm_pode_excluir` e `crm_pode_acessar_objeto`.
     - RPC `crm_fin_criar_contrato` e trigger `crm_fin_avancar_funil`.
     - Não toca em funções existentes nem em `pode_acessar_ficha`.
  8. `20261122_v8_hardening_rls.sql`: remove as duas últimas políticas `USING (true)`.
     - **`advogados`** (antes, "equipe lê advogados", do `schema.sql`):
       - cada pessoa lê a própria linha pelo e-mail do JWT, mesmo inativa (o login precisa disso);
       - a equipe real ativa (advogado, sócio e estagiário) lê a equipe real, via `crm_cargo_atual()`;
       - contas `desenvolvedor` só leem a si mesmas, e a equipe não as vê.
     - **`dfu_feriados`:** leitura só para quem tem perfil ativo.
     - No fim, a migração **avisa** se ainda existir política irrestrita no schema `public`.
  9. `20261122_v9_security_hardening.sql`: correções da auditoria AppSec.
     - **Financeiro:** contratos e parcelas passam a ser autorizados pela ficha (`crm_pode_acessar_ficha_id(ficha_id)`). O trigger `crm_fin_contrato_guarda` força `advogado_id` igual ao responsável da ficha, e `crm_fin_acompanhar_ficha` mantém isso na transferência.
     - **`fichas_clientes`:** UPDATE só nas colunas que o CRM edita (GRANT por coluna). **Coluna nova editável pela tela precisa entrar nesse GRANT**, senão o PostgREST devolve `42501`.
     - **Estagiário:** não altera valor nem vencimento, não desfaz pagamento, não cancela contrato e não troca a ficha do contrato. Ninguém move uma parcela de contrato.
     - **Storage:** o nome do objeto tem de ser `<uuid-ficha>/<uuid>.<pdf|jpg|png|webp|docx|xlsx>`. CHECKs de MIME e caminho em `fichas_documentos`.
     - **Autoria:** `criado_por` de contratos e prazos é forçado pelo JWT.
     - **Chave anon:** sem nenhum privilégio nas tabelas do CRM.
  10. `20261122_v10_advisor_funcoes.sql`: avisos do Supabase Security Advisor.
     - Tira o EXECUTE de PUBLIC, anon e authenticated das 5 funções de gatilho SECURITY DEFINER: `crm_agenda_enfileirar_google`, `crm_fin_acompanhar_ficha`, `crm_fin_avancar_funil`, `crm_fin_contrato_guarda` e `dfu_proteger_agenda`. Gatilho não depende do EXECUTE de quem grava.
     - Documenta (com COMMENT) as exceções intencionais.
     - **Toda função de gatilho SECURITY DEFINER nova precisa do mesmo REVOKE.**
  11. `20261123_v11_prospeccao_execucoes.sql`: prospecção de execuções fiscais (CNPJ).
     - Tabelas `prosp_processos` (DataJud + DJEN), `prosp_cnpj_cache` (contato da base aberta de CNPJ, validade de 30 dias), `prosp_pgfn_devedores` (Dados Abertos da PGFN, por CNPJ) e `prosp_auditoria` (busca, processamento, exportação).
     - View `prosp_oportunidades` (`security_invoker`) com as regras: polo ativo Fazenda Nacional, só CNPJ, valor > R$ 100 mil, TRF1/3/4. Processo sem valor publicado usa o total ajuizado na PGFN (`valor_fonte = 'pgfn'`).
     - **MEI/empresário individual fica fora:** natureza 2135 ou CPF no nome (a Receita põe o CPF do titular na razão social). CNPJ que a Receita não encontrou também sai.
     - A linha da PGFN não se repete quando o CNPJ já aparece por processo. `cadastro_verificado` indica se o CNPJ já passou pela base da Receita.
     - **Reaplicável:** rodar o arquivo de novo recria a view e as funções sem mexer nos dados.
     - **Acesso:** leitura só para `crm_cargo_atual() IN ('advogado', 'socio')`; estagiário, desenvolvedor e anon não veem nada. Escrita só da `service_role`; o CRM só insere `exportacao` na auditoria (autoria pelo JWT).
     - Sem função SECURITY DEFINER nova. `prosp_cnpjs_para_enriquecer` é só da `service_role`.
     - **Auditoria (24/11/2026):** a sequência `prosp_auditoria_id_seq` não tem privilégio para anon/authenticated, e `parametros` só aceita as chaves conhecidas (CHECK `prosp_auditoria_parametros_conhecidos`). Chave nova gravada pela Edge ou pelo CRM precisa entrar nessa lista.
  12. `20261126_v12_ficha_manual.sql`: cadastro manual de atendimento ("+ Novo atendimento" na fila).
     - RPC `crm_ficha_criar_manual(nome, telefone, área, resumo)`, SECURITY DEFINER:
       - responsável = quem cadastra (JWT): estagiário cria a própria (o supervisor vê); a conta de desenvolvedor cria só ficha de teste, isolada;
       - prioridade, status, etapa, temperatura e datas vêm dos padrões e do gatilho `crm_fichas_lead`;
       - nasce com a próxima ação "Fazer o primeiro contato" para hoje;
       - **não mexe no rodízio** (`ultima_atribuicao`).
     - **Validação no servidor:**
       - nome de 2 a 120 caracteres;
       - telefone opcional, normalizado para 55 + DDD + número (vazio fica `''`);
       - área entre as 6 canônicas;
       - resumo de até 3.000 caracteres;
       - sem CPF/CNPJ em nome ou resumo;
       - no máximo 30 cadastros manuais por pessoa por hora.
     - Coluna `fichas_clientes.origem_cadastro` (`'manual_crm'` ou NULL para o bot; `'formulario'` desde a v14; `'outbound'` desde a v22): só as RPCs gravam, fora do GRANT de UPDATE.
     - `REVOKE INSERT, DELETE, TRUNCATE ON fichas_clientes FROM anon, authenticated`.
  13. `20261202_v13_marketing_ads.sql`: atribuição de marketing, conversões offline e cargo `marketing_digital`.
     - CHECK `advogados_cargo_valido` com 5 cargos. `marketing_digital` fica fora de `pode_acessar_ficha` e do rodízio (listas explícitas).
     - Tabelas: `crm_integracoes_ads` (ids não secretos, uma linha), `crm_atribuicao_leads` (1:1 com a ficha: canal, `ctwa_clid`, `gclid`, UTMs, anúncio), `crm_conversoes_ads` (fila idempotente, `event_id` = hash), `crm_marketing_auditoria`; só `service_role`: `crm_ponte_cliques` (código `[Ref: XXXXXX]` ↔ `gclid`, 24 h) e `crm_atribuicao_pendente` (origem pelo telefone antes de a ficha existir).
     - Gatilhos `crm_atribuicao_na_ficha` e `crm_conversao_na_etapa` (AFTER, SECURITY DEFINER, nunca impedem salvar a ficha): Lead = `horario_confirmado` ou depois; ContractClosed = `cliente_ativo`. Ficha de teste não gera conversão.
     - RPCs do CRM: `crm_marketing_painel` (só agregados) e `crm_conversoes_reprocessar` (auditada, 20/h). Só da `service_role`: `crm_ads_*`, `crm_conversoes_retirar/concluir`.
  14. `20261202_v14_formularios_campanhas.sql`: formulários externos de qualificação (`/f/[slug]`).
     - `crm_formularios`, `crm_formulario_perguntas`, `crm_formulario_regras_qualificacao` (construtor: sócio e marketing, RPC atômica `crm_formulario_salvar`, SECURITY INVOKER) e `crm_formulario_submissoes` (**respostas só para sócio**).
     - Fluxo público só pela Edge, com RPCs da `service_role`: `crm_form_publico` (sem pontos nem regras), `crm_form_visita`, `crm_form_progresso` (**só a etapa**, nada de resposta de quem desistiu) e `crm_form_enviar` (valida, qualifica e, se qualificado, cria ficha **sem responsável** da área, `origem_cadastro = 'formulario'`, com atribuição; mesmo telefone em 24 h reaproveita a ficha; 60 fichas/h por formulário).
     - Qualificação: opção ou regra "desqualificar" vence; depois regra "qualificar"; por fim, soma de pontos ≥ `pontuacao_minima`.
     - Continuidade no bot: gatilho `crm_atendimento_liga_formulario` (BEFORE INSERT em `dfu_atendimentos`, sem redefinir `dfu_*`) liga o atendimento à ficha do formulário pelo telefone (7 dias). O `dfu_criar_ficha` então só atualiza essa ficha.
     - Token da CAPI em `crm_integracoes_segredos` (só `service_role`): o CRM grava por `crm_segredo_definir` e só recebe `token_configurado` + 4 últimos caracteres.
     - Fecha a v13: `crm_marketing_painel` só devolve o valor contratado para sócio (`mostra_valor`).
  15. `20261202_v15_disponibilidade_notificacoes.sql`: disponibilidade individual, bloqueio estrito, 2 alternativas e aviso no WhatsApp do advogado.
     - **A grade continua em `disponibilidade_advogados`** (o bot e o formulário de reunião já a leem), agora com `tem_pausa_almoco`, `almoco_inicio`, `almoco_fim` e `atualizado_em` (CHECK: almoço dentro do expediente). A view `advogado_disponibilidade_semanal` mostra uma linha por dia (a primeira ativa por id, a mesma do bot). Gravação pela RPC `crm_disponibilidade_salvar` (SECURITY INVOKER).
     - Escrita da grade e de `advogado_ausencias`: o próprio titular/sócio/desenvolvedor ou o sócio para a equipe real. **Estagiário e marketing não editam grade.** `advogado_preferencias` (WhatsApp de aviso, canal e local/link padrão): o próprio (inclusive estagiário) ou o sócio.
     - Motor único `crm_slot_motivo` (dia, expediente `[entrada, saída)`, almoço, ausência, feriado, agenda). RPCs: `verificar_advogado_disponivel`, `crm_status_disponibilidade` e `crm_sugerir_horarios_alternativos` (**exatamente as 2 próximas opções**, `LIMIT 2`).
     - **Bot:** `crm_ofertar_alternativas(telefone)` grava as 2 opções em `slots_oferecidos` no formato do `dfu_ofertar`; o n8n confirma com o `dfu_confirmar(telefone, 1|2)` atual. `dfu_ofertar` é redefinido (cópia literal da v4 + 1 condição: sem almoço nem ausência). **Se a migração do bot ou a v4 forem reaplicadas, reaplique a v15 e a v16 depois.**
     - **Bloqueio estrito:** gatilho `crm_agenda_horario_estrito` recusa reunião **com cliente** (`ficha_id`) fora da grade, no almoço ou em ausência, com o código `23505` (o mesmo do gatilho de sobreposição): o `dfu_confirmar` devolve `{ok:false, motivo:'ocupado'}`. Advogado sem grade nenhuma não é bloqueado (comportamento antigo).
     - Avisos: gatilho `crm_agenda_notificar` → fila `crm_notificacoes_reuniao` (chave agenda + advogado + horário: confirmar não duplica, remarcar gera novo) → Edge `notificar-reuniao-advogado`. Status `pendente`, `enviado`, `erro` ou `sem_whatsapp_configurado`; reenvio manual por `crm_notificacao_reenviar` (até 5).
  16. `20261203_v16_leads_por_advogado.sql`: leads por advogado e link individual de campanha. **Reaplicável.**
     - **Traz para o repositório** o que tinha sido criado direto no Supabase, já corrigido: `advogados.slug`, `crm_atribuicao_leads.advogado_id` (advogado da campanha/cadastro), `crm_formularios.advogado_id` (advogado padrão; só o sócio define, gatilho `crm_formularios_valida_advogado`).
     - **Remove os desvios do banco real:** a política `"Advogados ativos leem equipe"` (`USING (true)`, anulava o isolamento do desenvolvedor), as políticas `atribuicao_*_policy`, a função `eh_socio_ou_dev()` e o gatilho `trg_sync_advogado_atribuicao`/`sync_advogado_atribuicao()` em `dfu_atendimentos`. A atribuição volta a ser só leitura para o CRM.
     - `crm_adicionar_lead_advogado(nome, telefone, área, tipo, canal, campanha, fonte, advogado)` (SECURITY DEFINER): autoria pelo e-mail do JWT (`advogado_atual_id`/`crm_cargo_atual`; **nunca `auth.uid()`**). Só o sócio escolhe o responsável (equipe real); advogado, estagiário e desenvolvedor ficam com eles mesmos. Cria a **ficha** (`origem_cadastro = 'manual_crm'`) e a atribuição; **não escreve em `dfu_*`**. Telefone obrigatório; canal `manual`, `indicacao`, `meta_ads` ou `google_ads`; 30/h por pessoa (auditoria `adicionar_lead`).
     - Views `vw_marketing_leads_advogados` e `vw_resumo_marketing_advogados` (`security_invoker`), com base em `fichas_clientes`: `qualificado` = horário confirmado ou depois; `convertido` = cliente ativo ou contrato de honorários/êxito (definição da v13). Sócio vê o escritório, advogado os dele, desenvolvedor só os de teste e marketing nada.
     - `crm_form_enviar(sessão, respostas, slug)`: `?adv=` de advogado ou sócio ativo (ou o advogado padrão do formulário) vira o responsável da ficha e o advogado da atribuição, **sem rodízio nem área**. A versão de 2 argumentos continua (Edge antiga).
     - **Bot:** o gatilho `crm_atendimento_liga_formulario` também liga fichas `manual_crm` (7 dias, etapa ativa) e copia o advogado; nunca liga ficha de conta de desenvolvedor. `dfu_ofertar` (cópia literal da v15 + 1 condição) oferece só a agenda desse advogado **se ele atende a área** (o `dfu_confirmar` exige); senão, rodízio. **Se a migração do bot, a v4 ou a v15 forem reaplicadas, reaplique a v16 depois.**
  17. `20261203_v17_permissao_novo_atendimento_advogados.sql`: "Novo atendimento" volta a funcionar para advogados. **Reaplicável.** Abre com um diagnóstico (`RAISE NOTICE`). Causa tratada: `advogados.ativo` NULL (o login deixa entrar, mas `advogado_atual_id()`/`crm_cargo_atual()` exigem `ativo IS TRUE`): NULL vira `true`, coluna `NOT NULL DEFAULT true`. Regrava `advogado_atual_id`, `crm_cargo_atual` e `crm_ficha_criar_manual` na versão do repositório (caso tenham sido alteradas no banco); a RPC passa a separar `crm_sem_perfil` (login sem cadastro ativo) de `crm_sem_acesso` (cargo). Mesma regra de cargos da v12; nenhuma política de INSERT.
  18. `20261204_v18_rastreamento_ponta_a_ponta.sql`: rastreamento do lead de ponta a ponta, qualificação estruturada e acesso (só leitura) do marketing aos leads. **Reaplicável.** Exige a v16 (confere `crm_adicionar_lead_advogado` e `crm_form_enviar` de 3 argumentos).
     - Colunas novas em `fichas_clientes`: `idade_lead` (14–120), `qualificacao_dados` (jsonb, objeto ≤ 8 KB), `status_qualificacao` (`pendente`, `qualificado`, `indicacao_terceiro` ou `sem_interesse`) e `melhor_horario_contato` (`manha`, `tarde` ou `agora`). **Só o servidor grava** (fora do GRANT de UPDATE da v9): o gatilho `crm_fichas_qualificacao` (BEFORE) normaliza o jsonb e deriva status, idade e horário.
     - Também: `advogados.telefone_whatsapp` (55 + DDD + número) e `crm_formulario_perguntas.campo` ("Salvar como": 15 chaves fixas no CHECK `perguntas_campo_valido`, 23 desde a v19, nunca em pergunta de nome/telefone, uma vez por formulário). **Lista igual no banco, em `_shared/ficha-lead.ts` e em `src/lib/qualificacao-regras.ts`** (o `check_integration.py` confere).
     - Funções puras: `crm_qualificacao_normalizar` (lista fechada, rótulos de botão viram códigos, CPF/CNPJ em texto livre vira "[documento removido]"), `crm_qualificacao_status` e `crm_qualificacao_resumo`.
     - Tabela `crm_templates_qualificacao` (leitura para quem tem perfil, escrita só da `service_role`) com o roteiro `execucao_fiscal` (14 variáveis e a árvore de decisão; sem valores nem promessa, OAB).
     - **Jornada:** `crm_rastreamento_leads()` e `crm_resumo_leads_advogados()` (SECURITY DEFINER, cargo pelo JWT) + views `security_invoker` `vw_rastreamento_ponta_a_ponta`, `vw_marketing_leads_advogados` e `vw_resumo_marketing_advogados` (estas duas recriadas com os campos de qualificação). Cada cargo vê as fichas que já via (`crm_pode_acessar_ficha_id`); o **marketing vê a equipe real** (nunca ficha de desenvolvedor); sem perfil e anon, nada. **Nunca devolvem `resumo_fatos` nem CPF.** A tabela `fichas_clientes` continua fechada para o marketing.
     - `crm_form_enviar(sessão, respostas, slug, qualificação)`: junta a qualificação do corpo/URL com as respostas de perguntas com `campo`, grava `qualificacao_dados`, acrescenta o bloco "Perfil e qualificação" ao resumo e devolve `notificar` (WhatsApp do advogado: `advogado_preferencias.whatsapp_notificacao`, senão `advogados.telefone_whatsapp`) só para ficha nova com responsável. **A Edge ignora `notificar`:** a ficha não vai para o WhatsApp do advogado (ver "Edge `submeter-formulario-campanha` (v18)"). As versões de 3 e 2 argumentos continuam (wrappers). Tudo só da `service_role`.
     - `crm_qualificacao_registrar(telefone, dados)`: o bot grava a qualificação na ficha ativa mais recente do telefone (só `service_role`).
  19. `20261204_v19_formulario_diagnostico_tributario.sql`: formulário "Diagnóstico de Dívidas Tributárias" e classificação automática do lead. **Reaplicável.** Redefine funções da v18: **se a v18 for reaplicada, reaplique a v19 depois.**
     - **Formulário `/f/diagnostico-divida-tributaria`** (o mesmo slug do modelo da v14): título, descrição, área `tributario` e as 8 perguntas oficiais do escritório, na ordem, todas obrigatórias, mais nome e WhatsApp no fim (exigidos para publicar). Mantém o status atual (no ar, pausado ou rascunho); se não existir, nasce como rascunho. Só troca as perguntas se o conteúdo for diferente: trocar perguntas esconde as respostas antigas na tela "Respostas" (avisa com `RAISE NOTICE`). Nenhuma opção desqualifica nem pontua, então todo lead vira ficha.
     - **8 campos novos de "Salvar como"** (CHECK `perguntas_campo_valido` e `crm_formulario_salvar` com 23): `tipo_divida`, `valor_divida`, `regime_tributario`, `situacao_divida`, `maior_problema`, `resultado_buscado`, `decisor_financeiro` e `prazo_resolucao`. Gravados como **códigos** (`crm_diagnostico_codigo`; rótulos em `crm_diagnostico_rotulo`, iguais a `CODIGOS` do CRM). **Não entram pelo link nem pelo corpo da Edge** (a lista da URL continua com 15): é deles que sai a prioridade.
     - **Classificação pelo banco** (`crm_diagnostico_classificar`, chamada no fim de `crm_qualificacao_normalizar`; valor vindo de fora é descartado e recalculado):
       - `status_qualificacao`: "Não sou responsável pela decisão" → `indicacao_terceiro`; "Estou apenas pesquisando" → `pendente`; demais → `qualificado`;
       - prioridade: **alta** = contas bloqueadas/bens penhorados ou execução fiscal/citação, ou "Imediatamente" com dívida a partir de R$ 100 mil; **baixa** = apenas pesquisando ou não decide; **média** = demais. Alta vence baixa;
       - `qualificacao_dados.prioridade_diagnostico` e `classificacao_diagnostico` (ex.: "Alta Prioridade • Decisor • Dívida R$ 100k–300k").
     - O gatilho `crm_fichas_qualificacao` grava `fichas_clientes.prioridade` ao criar a ficha e quando o diagnóstico muda (reenvio em 24 h ou bot). Prioridade ajustada à mão continua enquanto o diagnóstico não muda. Sem diagnóstico (Execução Fiscal e demais), nada muda.
     - `crm_qualificacao_resumo` acrescenta ao `resumo_fatos` o bloco "Diagnóstico de dívida tributária (status): selo" com as 8 respostas legíveis.
     - Não redefine `crm_form_enviar`, políticas, GRANTs nem `dfu_*`; nenhuma função SECURITY DEFINER nova.
  20. `20261205_v20_kanban_projuris.sql`: Kanban estilo Projuris (`/painel/kanban`). **Reaplicável.** Exige a v19 (confere `crm_diagnostico_classificar`).
     - **Tabelas:** `crm_kanban_tarefas` (esteira jurídica: 6 colunas no CHECK, área, prioridade, prazo fatal, processo CNJ formatado, ficha, responsável, `is_teste`), `crm_kanban_checklists` e `crm_kanban_comentarios` (polimórficas: `entidade_tipo` `ficha`/`tarefa` + `entidade_id`, sem FK; gatilho `crm_kanban_limpar_entidade` apaga junto com a ficha ou a tarefa).
     - **Acesso:** RLS nas 3 e **só SELECT para authenticated** (nada para anon). **Toda escrita é pelas RPCs**, então ninguém forja movimentação nem troca autor; comentários são append-only. Visibilidade: `crm_kanban_tarefa_visivel` (SECURITY INVOKER: responsável que a pessoa já enxerga por `pode_acessar_ficha`, ficha ligada visível, ou sem responsável criada por ela/da área) e `crm_kanban_pode_ver` (checklist e histórico de ficha ou tarefa).
     - **Desenvolvedor:** tarefa sempre `is_teste = true`, só para si, só ligada a ficha de teste; a equipe real (inclusive o sócio) nunca vê tarefa de teste. **Marketing digital:** só a view comercial; não lê tarefas, checklists nem comentários e nenhuma RPC aceita o cargo (`crm_kanban_exigir_operador`, HINT `crm_kanban_somente_leitura`).
     - **Leitura:** `vw_kanban_comercial_leitura` (sobre `crm_kanban_comercial()`, SECURITY DEFINER, mesmo filtro de cargo de `crm_rastreamento_leads`; sem relato nem CPF; para o marketing, sem `proxima_acao` nem `valor_contratado`; encerrados, perdidos e sem resposta só por 90 dias) e `vw_kanban_tarefas` (security_invoker, com nome da ficha, responsável e contadores de checklist).
     - **RPCs** (SECURITY DEFINER, `SET search_path = ''`, autoria pelo e-mail do JWT): `crm_kanban_mover_card(tipo, id, destino, motivo_perda)` (ficha: troca a `etapa_funil` real pelo gatilho `crm_fichas_lead` de sempre; "Perdido" exige motivo; lead ativo sem próxima ação ganha uma para hoje. Tarefa: troca a coluna. Sempre grava a movimentação com o nome do autor), `crm_kanban_tarefa_criar` (60/h), `crm_kanban_tarefa_atualizar(id, jsonb)` (lista fechada de campos; a coluna só muda pelo mover; registra o que mudou), `crm_kanban_checklist_salvar` (criar, marcar, renomear, excluir; até 100 itens) e `crm_kanban_comentario_criar` (120/h). Texto livre sem CPF/CNPJ (`crm_kanban_texto`).
     - **Responsável** (`crm_kanban_validar_responsavel`): sócio, o escritório; titular, ele e os estagiários; estagiário e desenvolvedor, só eles mesmos.
     - Rótulos das colunas em `crm_kanban_rotulo_coluna`, iguais a `COLUNAS_COMERCIAL`/`COLUNAS_JURIDICAS` (`src/lib/kanban-regras.ts`) e a `ETAPA_INFO` (o `check_integration.py` confere).
     - Não toca em `pode_acessar_ficha`, políticas e GRANTs de `fichas_clientes`, `crm_fichas_lead`, `dfu_*` nem nas funções da v18/v19.
  21. `20261206_v21_hardening_seguranca.sql`: correções da auditoria AppSec v18–v20. **Reaplicável.** Só `CREATE OR REPLACE FUNCTION` (cópias literais + trocas pontuais); nenhuma SECURITY DEFINER, política ou GRANT de tabela novo. **Se a v18, a v19 ou a v20 forem reaplicadas, reaplique a v21 depois.**
     - **Kanban: ver não dá direito de escrever.** `crm_kanban_mover_card`, `crm_kanban_tarefa_atualizar` e `crm_kanban_checklist_salvar` agora exigem `crm_kanban_pode_editar` (sem EXECUTE para a API): ficha com responsável e `pode_acessar_ficha` (a regra da política de UPDATE); tarefa pelo responsável (sem o atalho da ficha ligada). Antes, o titular da área movia ficha **sem responsável** (inclusive para "Cliente ativo", disparando conversão de anúncio) e quem via a tarefa só pela ficha ligada a alterava. HINTs novos: `crm_kanban_assumir_antes` e `crm_kanban_somente_responsavel` (`MENSAGEM_ERRO_KANBAN`). Leitura e comentários (append-only) continuam pela visibilidade.
     - **CPF/CNPJ:** `crm_documento_valido`, `crm_documento_no_texto` e `crm_remover_documento` (puras, dígitos verificadores, como `contemDocumentoPessoal`). `crm_kanban_texto` recusa também documento sem pontuação ou com espaços; `crm_qualificacao_normalizar` (lida pelo marketing na jornada) e as respostas de texto do `crm_form_enviar` removem o documento escrito de qualquer jeito. Número CNJ e telefone continuam aceitos.
     - **Forja de prioridade (defesa em profundidade):** `crm_form_enviar` (4 argumentos) descarta de `p_qualificacao` os 8 campos do diagnóstico, `prioridade_diagnostico` e `classificacao_diagnostico`. O diagnóstico só vem das respostas (a Edge já recusava).
     - Tokens internos (`NOTIFICACOES_TOKEN` em `notificar-reuniao-advogado` e `ADS_DISPARO_TOKEN` em `disparar-conversao-ads`) com menos de 32 caracteres não autenticam (função fechada; o status do disparo mostra `agendadorConfigurado = false`). Gere com `openssl rand -hex 32`.
     - Essas 5 verificações estão na seção 5 da skill `appsec-juridico` (o `check_integration.py` confere que continuam lá).
  22. `20261208_v22_prospeccao_outbound.sql`: Prospecção Outbound (microserviço externo "Motor Outbound", WhatsApp Cloud API). **Reaplicável.** Exige a v21. Nenhuma SECURITY DEFINER nova.
     - `fichas_clientes.origem_cadastro` aceita `'outbound'`; `crm_atribuicao_leads.canal` aceita `'outbound'`.
     - Tabela `crm_outbound_mensagens` (histórico das respostas do lead): RLS, **só SELECT** para authenticated por `crm_pode_acessar_ficha_id(ficha_id)` (marketing, desenvolvedor e anon não leem); escrita só pela RPC. Mesma mensagem na mesma ficha não duplica (índice único em `md5(conteudo)`).
     - RPC `crm_outbound_receber_lead(p_lead jsonb, p_area text)` (SECURITY INVOKER, **só `service_role`**): telefone `55 + DDD + 9 dígitos`; se o telefone tem ficha **ativa** (qualquer origem, fora de conta de desenvolvedor, também o wa_id antigo sem o 9) só registra a mensagem; senão cria ficha **sem responsável** na área (`origem_cadastro = 'outbound'`, próxima ação para hoje, resumo com campanha, empresa, segmento e a 1ª resposta), troca o `'organico'` da atribuição por `'outbound'` + `utm_campaign` (anúncio identificado vence) e grava a mensagem. Textos passam por `crm_remover_documento`; `dados_extras` do Motor não é gravado. 300 fichas outbound/h.
     - **Não toca** no atendimento receptivo: `dfu_*`, `conversas_memoria`, `crm_atendimento_liga_formulario` (o lead outbound que depois chama o número do bot NÃO é ligado à ficha outbound por esse gatilho), `pode_acessar_ficha`, GRANTs de `fichas_clientes`.
  23. `20261210_v23_outbound_historico_ia.sql`: conversa completa com a IA do Motor ("Cláudia") e resumo da qualificação. **Reaplicável.** Exige a v22. Nenhuma SECURITY DEFINER nova. **Se a v22 for reaplicada, reaplique a v23 depois** (a v22 volta a RPC sem histórico, e o `ON CONFLICT` dela não casa com o índice novo).
     - `crm_outbound_mensagens` ganha `autor` (`lead`, `ia`, `operador`, `campanha`, `cadencia`, `crm`), `template_nome` e `enviado_em` (horário no Motor). O índice `crm_outbound_mensagens_unica` (mesmo nome) passa a ser `(ficha_id, direcao, autor, enviado_em, md5(conteudo)) NULLS NOT DISTINCT`: reenvio não duplica, mas "ok" em horários diferentes fica. A linha da v22 sem horário é completada, não duplicada.
     - Tabela `crm_outbound_leads` (ficha + `motor_lead_id`, `origem`, `resumo_qualificacao` ≤ 4.000, `recebimentos`): RLS, **só SELECT** por `crm_pode_acessar_ficha_id` (marketing, desenvolvedor e anon não leem); escrita só pela RPC.
     - `crm_outbound_receber_lead` (mesma assinatura) lê do `p_lead` também `lead_id`, `origem`, `resumo_qualificacao` e `historico[]` (até 300 por aviso, 5.000 por ficha; autor define a direção; autor/template/data fora do contrato viram NULL, nunca derrubam o aviso). Ficha nova traz "Resumo da qualificação (IA Cláudia)" no `resumo_fatos`. Tudo passa por `crm_remover_documento`. Gravação pela interna `crm_outbound_gravar_mensagem` (só `service_role`).
  24. `20261211_v24_outbound_tipo_caso_agendamento_ia.sql`: área / tipo de caso das campanhas outbound e agenda da IA "Cláudia" (horários livres e reunião). **Reaplicável.** Exige a v23. Nenhuma SECURITY DEFINER nova. **Se a v15, a v22 ou a v23 forem reaplicadas, reaplique a v24 depois** (ela redefine `crm_notificacoes_retirar`).
     - **Tipo de caso:** `tributario_execucao_fiscal`, `trabalhista`, `civel`, `previdenciario`, `empresarial`, `cartorario_reurb` e `outro` (mesma lista em `TIPOS_CASO` de `receber-lead-outbound/payload.ts`, `TIPOS_CASO_OUTBOUND`/`TIPO_CASO_INFO` de `outbound-regras.ts` e no aviso de reunião). `crm_outbound_tipo_caso(text)` normaliza código ou área; `crm_outbound_tipo_caso_area` devolve a área canônica (`outro` = NULL).
     - `fichas_clientes.tipo_caso` (CHECK `fichas_tipo_caso_valido`), **fora do GRANT de UPDATE**: só o servidor grava (`crm_outbound_tipo_caso_definir`, que só preenche quando está vazio e ignora ficha de desenvolvedor).
     - Tabela `crm_outbound_campanhas` (`motor_campanha_id` PK, `tipo_caso`, `criado_por` pelo banco): o Motor tem schema estrito, então o tipo fica no CRM. RLS: leitura e INSERT (só as 2 colunas) para sócio e advogado; sem UPDATE/DELETE.
     - Tabela `crm_outbound_agendamentos` (agenda + ficha + `motor_lead_id`, empresa, tipo): **só SELECT** por `crm_pode_acessar_ficha_id`; escrita só pela RPC.
     - `crm_outbound_horarios(área, advogado, telefone, dias, duração, por_dia)` (só `service_role`): mesmo motor `crm_slot_motivo` do receptivo (grade, almoço, ausência, feriado e agenda), a partir de 2 h, respeitando o máximo diário. Telefone com ficha ativa com responsável fixa o advogado (estagiário → supervisor); pedir outro devolve `advogado_diferente_do_responsavel`. Sem advogado, escolhe o titular da área com mais vagas (empate: `ultima_atribuicao`), como o `dfu_ofertar`.
     - `crm_outbound_agendar_reuniao(p jsonb, área padrão)` (só `service_role`): valida (horário com fuso, 30 min a 90 dias; duração 15–240; link só `https://`), trava por advogado, é idempotente (mesma ficha, advogado e início = `duplicado`), confere grade e limite diário, 120/h. Grava pela `crm_outbound_receber_lead` (origem `agente_ia`, `resumo_conversa` como resumo da IA), assume a ficha sem responsável (atualiza `ultima_atribuicao`), faz o **mesmo INSERT do `dfu_confirmar`** em `agenda_advogados` (status `confirmado`) e põe a ficha em `agendado` com a próxima ação na hora da reunião. Os gatilhos de sempre fazem o resto: bloqueio estrito e sobreposição (`23505` → `ocupado`), Google Calendar (`agenda_google_fila`, só com `agenda_google_contas.ativo`) e aviso no WhatsApp (`crm_notificacoes_reuniao`).
     - `crm_notificacoes_retirar` devolve também `empresa` e `tipo_caso` (reunião da prospecção): o aviso traz "Cliente (Empresa)" e "Área — Tipo", ainda com 5 variáveis do template.
  25. `20261211_v25_aviso_reuniao_ia_whatsapp.sql`: aviso ao advogado das reuniões marcadas pela Cláudia. **Reaplicável** (`DROP FUNCTION IF EXISTS` + `CREATE`). Exige a v24.
     - Só redefine `crm_notificacoes_retirar`, com a coluna nova `agendado_pela_ia` (a reunião tem linha em `crm_outbound_agendamentos`). Nessas reuniões, devolve `canal = 'whatsapp'` e `local_ou_link = NULL`, qualquer que seja a preferência do advogado.
     - Não grava nada: agenda, fila do Google e avisos já enfileirados ficam como estão.
     - **Reaplicação:** a v15 e a v24 também redefinem `crm_notificacoes_retirar`. Se qualquer migração anterior que redefine essa função for reaplicada (v15 ou v24, inclusive quando a v24 é reaplicada por causa da v22 ou da v23), **reaplique a v25 por último**. Sem isso, o aviso volta a mostrar o canal e o link do advogado nas reuniões da Cláudia.
     - O banco do CRM **não tem** o schema `supabase_migrations` (conferido em 12/12/2026): as migrações são aplicadas pelo SQL Editor, na ordem desta lista, e não há histórico remoto para reparar.
- **Prospecção (v11), Edge Function `02-backend-integracao/supabase/functions/prospeccao-execucoes`:**
  - `verify_jwt = true`; o cargo é conferido de novo dentro dela (RPC `crm_cargo_atual` com o JWT do usuário). 6 chamadas por minuto por usuário (as recusadas não contam; o 429 traz `aguardeSegundos`).
  - Adapters em `fontes.ts` (interfaces `FonteProcessos`, `FontePartes`, `FonteContatoCnpj`): DataJud, DJEN, minhareceita.org → BrasilAPI → CNPJ.ws. Provedor pago futuro = adapter novo + host em `HOSTS_PERMITIDOS`.
  - **Anti-SSRF:** toda chamada externa passa por `buscarSeguro` (HTTPS, allowlist, `redirect: "error"`).
  - O DataJud grava `dataAjuizamento` como ISO ou `AAAAMMDDhhmmss` (indexado como epoch_millis); a consulta usa os dois formatos e refiltra no código.
  - O DJEN raramente publica valor da causa e só tem publicação quando há intimação: muitos processos novos ficam em `sem_publicacao` e são tentados de novo (1, 3, 7, 15, 30 dias).
  - **Resposta:** 200 = executou, com `avisos` (`datajud_chave_recusada`, `datajud_sem_chave`, `datajud_sobrecarga`, `djen_indisponivel`, `cnpj_indisponivel`, `tempo_esgotado`). 4xx/5xx = nada executado. A tela mostra os avisos com o comando a rodar.
  - **Chave do DataJud recusada (401/403):** a busca para (a chave vale para todos os tribunais), a fila segue e o aviso manda rodar `supabase secrets set DATAJUD_API_KEY=...`. Sobrecarga do DataJud vem como **HTTP 429** com `es_rejected_execution_exception` (conferido em 24/11/2026).
  - **Fila sem perda:**
    - o DataJud é gravado página a página (`aoReceber`);
    - os processos são reservados (`proxima_tentativa_em` + 3 min) antes da consulta ao DJEN, e os não consultados voltam para a fila no fim;
    - fonte fora do ar ou no limite reagenda em 15 min **sem gastar tentativa**; só resposta fora do padrão vira `erro`.
  - Orçamento de 90 s por chamada; toda chamada externa usa `tempoRestante` para não passar do limite do gateway.
  - Testes sem rede (41 no total; o `check_integration.py` roda todos):
    - `prospeccao-execucoes/regras.test.ts` e `fontes.test.ts` (`fetch` simulado);
    - `_shared/seguranca-edge.test.ts`: chama o handler real das 3 Edge Functions (Deno simulado) e testa HMAC, token, JWT/cargo, limites, CORS, redirects e vazamento de detalhes;
    - `03-crm-frontend/tests/csv-prospeccao.test.mjs`: colunas e CSV injection (funções puras em `src/lib/csv-prospeccao.ts`).
  - Prazo das chamadas externas em **ms inteiros** (`tempoRestante`): `AbortSignal.timeout` com fração lança `RangeError`, e antes isso virava "sobrecarga" calada na busca com vários tribunais.
  - Secrets: `DATAJUD_API_KEY` e `CRM_ORIGENS` (CORS). Importador da PGFN: `02-backend-integracao/scripts/importar-pgfn.mjs` (roda local, com `service_role` só por variável de ambiente).
- **Edge Functions de marketing e agenda (v13–v15),** todas com `verify_jwt = false` e proteção no código:
  - `registrar-clique-ads`: landing page → código `[Ref: XXXXXX]` (Origin de `LANDING_ORIGENS`, 10/min por IP).
  - `disparar-conversao-ads`: esvazia `crm_conversoes_ads` (Meta CAPI business messaging e Google Ads offline). `x-disparo-token` = `ADS_DISPARO_TOKEN` ou JWT de sócio/marketing (cargo conferido no banco antes do limite por IP). Hosts: `graph.facebook.com`, `googleads.googleapis.com`, `oauth2.googleapis.com` (`buscarAds`: allowlist, `redirect: "error"`, prazo inteiro).
  - `submeter-formulario-campanha`: página pública `/f/[slug]` (Origin do CRM, limite por IP e por ação). CAPI "Lead" de site (`test_event_code` quando configurado; só IP, navegador, `fbc`/`fbp`) e Google Sheets (só `https://script.google.com/macros/s/…/exec`, 302 não seguido; vão nome, telefone, status e UTMs, nunca as respostas). Link individual (v16): `adv`/`advogado_slug` no corpo ou `?adv=` na URL, validado antes do banco.
  - `notificar-reuniao-advogado`: esvazia `crm_notificacoes_reuniao` (`x-notificacao-token`). Fora da janela de 24 h, a Cloud API exige template aprovado: `WHATSAPP_TEMPLATE_AVISO_REUNIAO` com 5 variáveis (nome, quando, cliente, área, onde).
  - `meta-webhook` (v13): depois de gravar a mensagem, registra `referral.ctwa_clid`/anúncio ou `[Ref]` (`crm_ads_registrar_contato`).
  - `receber-lead-outbound` (v22): POST do Motor Outbound quando o lead prospectado responde (uma vez por lead; contrato `PayloadHandoffCrm` do Motor: `nome`, `telefone`, `empresa`, `segmento`, `campanha_nome`, `primeira_resposta`, `dados_extras`; desde a v23 também `lead_id`, `origem`, `resumo_qualificacao` e `historico[]`, validados em `payload.ts` — tipo errado no topo = 422, item ruim do histórico é descartado, ficam as últimas 300; corpo até 2 MB). `x-outbound-webhook-token` = `OUTBOUND_WEBHOOK_TOKEN`, conferido antes do limite por IP. **Sem o secret, ou com menos de 32 caracteres, a função recusa tudo (503)**, como os tokens da v21. Chaves desconhecidas do corpo são ignoradas; área por `OUTBOUND_AREA_PADRAO` (padrão `tributario`) ou `dados_extras.area_juridica` canônica. Banco só pela RPC `crm_outbound_receber_lead`. 200 = gravado; 4xx/5xx = o Motor desfaz `enviado_crm` e permite `reenviar_crm`. No `/admin` do Motor: URL `https://<ref>.supabase.co/functions/v1/receber-lead-outbound` + o mesmo token. v24: `dados_extras.tipo_caso` válido vira o selo da ficha (`crm_outbound_tipo_caso_definir`, falha não derruba o aviso).
  - `outbound-agenda` (v24): agenda da IA do Motor. `GET` = horários livres (`crm_outbound_horarios`), `POST` = marca a reunião (`crm_outbound_agendar_reuniao`). Mesmo `x-outbound-webhook-token`/`OUTBOUND_WEBHOOK_TOKEN` (32+, senão 503), conferido antes do limite por IP; corpo até 64 KB. **Fuso (v26): todo o agendamento da Cláudia usa só o horário de Brasília. Tudo o que sai vai em `America/Sao_Paulo` (`-03:00`, com `exibicao` "… (horário de Brasília)"); horário sem fuso que entra é de Brasília; horário com fuso explícito vale pelo instante, sem nova conversão** (um `inicio` `-04:00` oferecido antes da v26 continua sendo o mesmo instante) (`regras.ts`). De `dados_extras` só lê `link_reuniao`, `campanha_nome` e o tipo de caso. Respostas: 201 marcada, 200 duplicada, 409 ocupado/indisponível/advogado diferente (com `advogado_id`), 422 dado inválido, 429 limite. Depois de marcar, acorda `notificar-reuniao-advogado` (`NOTIFICACOES_TOKEN`) e, se foi para a fila do Google, o worker do n8n (`N8N_GOOGLE_SYNC_URL` + `N8N_WEBHOOK_SECRET`); o cron de cada um processa de qualquer jeito. v25 (`crm_notificacoes_retirar` com `agendado_pela_ia`): no aviso ao advogado, a reunião marcada pela Cláudia mostra o horário de Brasília com o rótulo "horário de Brasília" (v26; antes era o de Cuiabá com o de Brasília entre parênteses) e ONDE = WhatsApp com a instrução de chamar o cliente no horário (sem link, qualquer que seja a preferência de canal do advogado); as demais reuniões seguem no horário de Brasília com o canal e o link do advogado. Nada muda no que está gravado na agenda nem na fila do Google.
  - Testes sem rede: 153 no total (v24: 8 da agenda da IA em `outbound-agenda/outbound-agenda.test.ts`, 1 do tipo de caso no webhook, 1 do aviso com empresa/tipo em `formularios.test.ts` e 2 da tela em `outbound.test.mjs`; janela de disparo do Outbound: 1 em `outbound.test.mjs`; v23: 3 do histórico no webhook e 8 da tela — catálogo, importação guiada pelo template, envio individual, prévia, histórico do Motor; v22: 8 do webhook do Motor Outbound em `receber-lead-outbound/receber-lead-outbound.test.ts` e 11 da tela em `03-crm-frontend/tests/outbound.test.mjs`; 2 do token mínimo v21: aviso de reunião em `seguranca-formularios.test.ts` e disparo em `seguranca-ads.test.ts`; 6 do Kanban v20 em `kanban.test.mjs`; 5 do diagnóstico tributário v19 em `ficha-lead.test.ts`, `seguranca-formularios.test.ts` e `qualificacao.test.mjs`; `ficha-lead.test.ts` e `qualificacao.test.mjs` na v18; `leads-advogados.test.mjs` na v16; `ads.test.ts`, `formularios.test.ts`, `seguranca-ads.test.ts`, `seguranca-formularios.test.ts` e os do CRM `marketing.test.mjs` e `formularios-disponibilidade.test.mjs`, além dos 41 da v11).
  - Secrets novos: `LANDING_ORIGENS`, `ADS_DISPARO_TOKEN`, `META_CAPI_ACCESS_TOKEN` (reserva), `GOOGLE_ADS_*`, `WHATSAPP_ESCRITORIO`, `NOTIFICACOES_TOKEN`, `META_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_AVISO_REUNIAO`; v22: `OUTBOUND_WEBHOOK_TOKEN` e `OUTBOUND_AREA_PADRAO`; v24 (`outbound-agenda`, opcionais): `N8N_GOOGLE_SYNC_URL` + `N8N_WEBHOOK_SECRET` e `NOTIFICACOES_TOKEN`, para acordar os workers.
- **Avisos do Security Advisor que são intencionais (não "corrigir"):**
  - **0029 em RPCs e funções de autorização:** `pode_acessar_ficha`, `advogado_atual_id`, `crm_cargo_atual`, `crm_pode_*`, `crm_titular_da_area`, `crm_atendimento_*`, `crm_indicadores*`, `crm_ficha_assumir`, `crm_ficha_criar_manual` (v12), `dfu_assumir_atendimento` e, desde a v13–v15, `crm_marketing_ve_ficha`, `crm_marketing_painel`, `crm_conversoes_reprocessar`, `crm_formularios_metricas`, `crm_segredo_definir`, `crm_segredo_status`, `verificar_advogado_disponivel`, `crm_status_disponibilidade`, `crm_sugerir_horarios_alternativos`, `crm_notificacao_reenviar`, (v16) `crm_adicionar_lead_advogado`, (v18) `crm_rastreamento_leads` e `crm_resumo_leads_advogados` (base das views da jornada, filtram pelo cargo por dentro) e (v20) `crm_kanban_comercial`, `crm_kanban_mover_card`, `crm_kanban_tarefa_criar`, `crm_kanban_tarefa_atualizar`, `crm_kanban_checklist_salvar` e `crm_kanban_comentario_criar`.
    - As RPCs validam o chamador por dentro.
    - As funções de autorização são chamadas pelas políticas RLS, que rodam com o papel do usuário: sem EXECUTE para authenticated, o RLS falha para todos.
    - O teste de RLS confere que a lista não cresce sem aprovação (`PERMITIDAS`).
  - **0008 (RLS sem política):** em `conversas_memoria`, `dfu_erros`, `dfu_origens`, `dfu_revisoes`, `agenda_google_fila`, `agenda_google_notificacoes`, `crm_ponte_cliques`, `crm_atribuicao_pendente` e `crm_integracoes_segredos`, a regra é negar tudo; só a `service_role` usa essas tabelas.
- **Teste de invasão do RLS** (`04-banco-dados/tests`, PGlite = Postgres real em memória):
  - Para rodar: `npm ci && npm test` dentro da pasta. O script usa `--liftoff-only --single-threaded` porque, com pouca RAM livre, o PGlite não consegue alocar memória para o WebAssembly.
  - Aplica `schema.sql` e todas as migrações e simula cada usuário (sócio, titular, estagiária, desenvolvedor e anon) com o JWT, como o PostgREST faz. São 578 verificações (65 da v24: tipo de caso e quem grava a campanha, horários livres pela grade real, reunião marcada pela IA com ficha/agenda/aviso/fila do Google, idempotência, horário ocupado ou fora da grade, responsável fixo e estagiário → supervisor, e quem lê os agendamentos; 27 do histórico da IA v23: reaplicar a v22 e depois a v23, conversa com autor/horário sem duplicar, linha antiga completada, resumo sem CPF, quem lê e ninguém grava pela API; 25 da prospecção outbound v22: RPC só da chave de servidor, ficha sem responsável na área, reaproveitamento da ficha ativa do telefone, histórico sem duplicar e sem CPF, quem lê o histórico e origem não forjável; 18 do hardening v21: escrita no Kanban só por quem edita, CPF/CNPJ sem pontuação, forja de prioridade direto no banco e varredura de tudo o que o marketing lê, inclusive por join; 44 do Kanban v20: mover card atualizando a ficha e gravando a movimentação, delegação, checklist, comentários, LGPD, marketing só leitura, isolamento do desenvolvedor e anon; 21 do diagnóstico tributário v19, que reaplica a v19 depois da v18 e roda cada regra de classificação pelo `crm_form_enviar` real; 34 do rastreamento/qualificação v18, 13 do "Novo atendimento" v17, 38 da prospecção v11, 25 do cadastro manual v12, 9 de compatibilidade com o bot DFU V2, que roda o fluxo do n8n inteiro como `service_role`, 58 do marketing v13, 40 dos formulários v14, 47 da disponibilidade/avisos v15 e 41 dos leads por advogado v16, que inclui reaplicar a v16 sobre os desvios do banco real e conferir que somem), incluindo as regras 0028/0029 do Security Advisor. A v15 confirma as 2 alternativas de ponta a ponta com o `dfu_confirmar` real.
  - **Migração nova:** inclua-a na lista `MIGRACOES` de `aplicar.mjs`.
  - O `check_integration.py` roda esse teste automaticamente quando `node_modules` existe.
- **Segurança (skill `.claude/skills/appsec-juridico`):** siga as regras dela em todo código novo.
  - **Cabeçalhos HTTP** em `03-crm-frontend/next.config.ts`:
    - CSP sem nonce (o app é estático), com `connect-src` limitado ao Supabase (HTTPS + WSS do Realtime) e `frame-ancestors 'none'`;
    - também HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` e `poweredByHeader: false`.
  - **Integração nova** (domínio externo de API, fonte ou imagem): inclua o domínio na CSP, senão o navegador bloqueia.
  - **Cabeçalhos:** também `Cross-Origin-Opener-Policy: same-origin`.
  - **`search_path`:** as funções `SECURITY DEFINER` usam `SET search_path = ''`, com todos os objetos qualificados (`public.x`). É mais restritivo que `= public`; não troque.
  - **Logs** (`src/lib/log-seguro.ts`, instalado em `app/layout.tsx`): em produção, todo `console.*` mascara CPF, CNPJ, e-mail, telefone, JWT e chaves, e tira os stack traces.
  - **Login** (`src/lib/tentativas-login.ts`): espera crescente após 5 falhas neste navegador. A proteção real é o rate limit do Supabase Auth.
  - **Webhooks** (`02-backend-integracao/supabase/functions/_shared/limite-falhas.ts`): 429 após 20 tentativas inválidas por IP por minuto. O download de mídia do `meta-webhook` só aceita hosts da Meta (anti-SSRF).
    - **Requisição autêntica nunca é barrada pelo IP:** a assinatura, o token ou a sessão é conferido ANTES de `bloqueado(ip)`. Antes, um atacante que forjasse o IP da Meta no `X-Forwarded-For` bloqueava os webhooks legítimos (DoS). O `check_integration.py` reprova `if (bloqueado(ip)) return` antes da autenticação.
    - O IP vem de `cf-connecting-ip`/`x-real-ip` antes do `X-Forwarded-For`, e o mapa tem teto de 10 mil entradas.
    - `_shared/rede-segura.ts`: `buscarComRedirecionamentoControlado` (mídia da Meta: cada salto conferido na allowlist, o token não sai dela), `lerCorpoLimitado` (aborta corpo grande sem carregar tudo) e `corpoGrandeDemais` (413 pelo Content-Length).
    - **Toda chamada de saída das Edge Functions usa `redirect: "error"`** (ou o redirecionamento controlado); o teste de integração confere.
  - **Upload:** o tipo real é conferido pelos primeiros bytes (`tipoPelaAssinatura`), e o tipo gravado é o detectado.
- **Hashes:** `01-agentes-ia/tests/check_integration.py` confere o SHA-256 de 8 arquivos: `advogados.ts`, `agenda.ts`, `disponibilidade.ts`, `fichas.ts`, `auth-provider.tsx`, `reuniao-modal.tsx`, `app/painel/page.tsx` e `schema.sql`.
  - **Não edite esses arquivos.** Crie funcionalidade em arquivos novos. Se a mudança for inevitável, atualize o hash no teste e avise a equipe do bot.
  - O hash ignora a diferença CRLF/LF.
  - Na v4 (18/11/2026), `advogados.ts`, `agenda.ts`, `fichas.ts`, `reuniao-modal.tsx` e `app/painel/page.tsx` foram alterados de propósito para o cargo `socio`, e os hashes foram renovados.
  - Na v5, só `fichas.ts` mudou (campos de lead e ordenação por cor), e o hash foi renovado.
  - Na v6, só `fichas.ts` mudou de novo (campos do funil com fallback), e o hash foi renovado.
  - Na v13 (02/12/2026, aprovado), só `advogados.ts` mudou: cargo `marketing_digital` em `CARGOS`, `CARGO_LABEL` e `validarPerfil` (sem supervisor). Hash renovado.
  - Na v26 (11/12/2026), só `reuniao-modal.tsx` mudou: o formulário lê e grava no horário de Brasília (importa os utilitários `*Brasilia` de `datas.ts` com os nomes antigos e usa `diaSemanaBrasilia` no lugar de `getDay()`). Hash renovado.
  - Para rodar o teste no Windows: `py 01-agentes-ia/tests/check_integration.py`.
  - A última asserção falha enquanto existir `03-crm-frontend/.env.local`. Ela confere o pacote de entrega; na máquina de desenvolvimento, rode o teste numa cópia feita com `git ls-files -co --exclude-standard`.
- **Escrita nas `dfu_*`:** o CRM nunca escreve direto nelas. Usa as RPCs `crm_atendimento_*` (assumir, responder, transferir, devolver_bot, encerrar, etiquetas). Também chama a original `dfu_assumir_atendimento` no caso padrão.
- **Respostas humanas:** entram em `dfu_outbox` (tipo `'resposta'`, `autor_advogado_id` preenchido). O n8n as envia pelo nó "10 | Fila de saída (cada minuto)", com os mesmos portões de compliance. A RPC exige `status = 'humano'` e a janela de 24 h aberta.
- **Atendimento sem responsável** (`advogado_id` NULL): visível só a titulares da área (`cargo = 'advogado'`) e a todos os sócios, via `crm_titular_da_area`. Assumir atribui a quem assumiu.
- **Transferência:** o destino pode ser um titular ativo (advogado ou sócio) ou um estagiário que a pessoa supervisiona; o sócio pode transferir para qualquer estagiário.
- **Notas internas:** ficam em `dfu_notas_internas`, sem UPDATE/DELETE. `sistema = true` marca o registro automático das ações.
- **Prazos:** `processos_prazos` (RLS via `pode_acessar_ficha`). Estagiário não exclui; titular, sócio e desenvolvedor excluem. A data fatal é `date`: use `dataLocal()` para não deslocar o fuso.
- **Pós-venda (v5):** `processos_prazos.categoria`, definida em `CATEGORIA_INFO` (`src/lib/prazos.ts`):

  | Categoria | CNJ | Alerta | Observação |
  |---|---|---|---|
  | `processual` | obrigatório | 2 dias antes | prazo comum |
  | `execucao_fiscal` | obrigatório | 2 dias antes | 5 dias após a citação |
  | `embargos` | obrigatório | 5 dias antes | 30 dias após a garantia |
  | `parcela` | opcional | 5 dias antes | exige `acordo_ref`, `parcela_numero` e `parcela_total` |
  | `certidao` | opcional | 15 dias antes | validade de 180 dias |
  | `outro` | opcional | 2 dias antes | |

  - A janela de "urgente" de `urgenciaDoPrazo` segue a categoria.
  - `gerarParcelas` cria as parcelas mensais de uma vez.
  - `resumirAcordos` marca risco de rescisão com 3 parcelas seguidas ou 6 alternadas em atraso.
  - Valores de parcela não são gravados.
- **LGPD em textos livres:**
  - `contemDocumentoPessoal` (`src/lib/leads.ts`) detecta CPF/CNPJ válido, com ou sem pontuação.
  - Bloqueia o salvamento em: próxima ação, campos de prazo e etiquetas.
  - Em notas internas, pede confirmação.
- **Simulação (OAB):** `simularExemplo` roda só no navegador, nunca é gravada e sempre aparece como "exemplo" ("até", "depende da análise"). Não envie valores ou percentuais por escrito ao cliente.
- **Funil (v6):** `fichas_clientes.etapa_funil`. Etapas e regras ficam em `ETAPA_INFO` (`src/lib/funil.ts`); o CHECK do banco usa a mesma lista.
  - **Ativas:** `novo_lead`, `primeiro_contato`, `em_conversa`, `horario_confirmado`, `diagnostico_ofertado`, `diagnostico_pago`, `em_analise`, `proposta`, `cliente_ativo` e `encerrado`.
  - **Saídas:** `sem_resposta` e `perdido`.
  - **Motivo de perda obrigatório:** o CHECK `fichas_perdido_exige_motivo` vale para todos, inclusive a `service_role`. Valores: `preco`, `ja_tem_advogado`, `resolveu_sozinho`, `divida_pequena`, `sem_urgencia`, `nao_respondeu` e `desconfianca`. Ao sair de `perdido`, o trigger limpa o motivo.
  - **Etapa e status** são sincronizados pelo trigger:
    - quando a etapa muda, `status_atendimento` acompanha;
    - quando só o status muda (o bot), `agendado` move a etapa para `horario_confirmado` e `finalizado` para `encerrado`.
  - **Regra de ouro:** com a v6, lead ativo é `etapa_funil` fora de `encerrado`/`perdido`.
  - **Datas:** `etapa_desde` alimenta o alerta "parado além do tempo máximo". `cadencia_desde` reinicia a cada troca de etapa, exceto `primeiro_contato` → `sem_resposta`.
- **Follow-up (v6):** a cadência fica no código (`CADENCIAS` em `funil.ts`) e os toques feitos, no banco (`crm_followup_toques`, só SELECT e INSERT, RLS via `pode_acessar_ficha`).
  - **Quais toques:** `estadoCadencia` calcula o próximo pela etapa, por `cadencia_desde`, pelos toques do ciclo e pela última mensagem do cliente (`dfu_atendimentos.ultima_msg_cliente_em`).
  - **Lead respondeu:** em novo lead, primeiro contato e sem resposta, a cadência **pausa** e sugere "Em conversa". Nas demais etapas, recomeça a contar da resposta.
  - **Limites:** no máximo 1 toque por dia e nada aos domingos, exceto lead urgente.
  - **Opt-out:** `nao_contatar` ou opt-out no WhatsApp desliga tudo.
  - **Registro:** `registrarToque` usa a RPC `crm_followup_registrar` (SECURITY INVOKER), que grava o toque e a próxima ação numa transação só.
  - **Onde aparece:** os toques entram nas "Tarefas do dia" (`montarTarefas`) e na agenda mensal.
  - **Envio:** o envio de follow-up é feito pelo link wa.me (WhatsApp de quem atende), porque a API só aceita texto livre dentro da janela de 24 h.
- **Acesso aos dados da ficha (v7):** `crm_pode_acessar_ficha_id(ficha)` reproduz a visibilidade de `fichas_clientes`: `pode_acessar_ficha` mais as fichas sem responsável da área. Cadastro, documentos, arquivos e (desde a v9) contratos e parcelas usam essa regra. Excluir, cancelar contrato, alterar valores e desfazer pagamento são só para titular, sócio e desenvolvedor (`crm_pode_excluir`); estagiário não faz nada disso.
- **Cadastro do cliente (v7):** `clientes_cadastro`, uma linha por ficha, PF ou PJ.
  - `documento` guarda só dígitos (CPF 11 / CNPJ 14, com CHECK).
  - Dados de PJ: razão social, sede e representante.
  - **LGPD:** a fila e os indicadores nunca leem essa tabela; ela só é lida ao abrir o cadastro ou gerar um documento.
  - Validação (`src/lib/cadastro.ts`): dígitos verificadores, e nada de CPF/CNPJ em nome ou endereço.
- **Honorários (v7):**
  - **Contratos:** `fin_contratos` com tipo `diagnostico`, `honorarios`, `exito` ou `outro`. Se a ficha for excluída, a exclusão é bloqueada (RESTRICT) para preservar o histórico.
  - **Parcelas:** `fin_parcelas`. Pagamento registrado por inteiro: `pago_em` + `valor_pago` + `meio`. O comprovante tem de ser um documento da mesma ficha.
  - **Status calculado** (`statusParcela`/`resumoContrato`): Pago, Pendente ou Atrasado (vencimento antes de hoje e sem pagamento).
  - **Criação:** `crm_fin_criar_contrato` (SECURITY INVOKER) é atômica e exige que a soma das parcelas bata com o total. `dividirParcelas` trabalha em centavos.
  - **Funil:** o 1º pagamento confirmado move o lead (trigger SECURITY DEFINER, que só avança e define a próxima ação):
    - contrato `diagnostico` → `diagnostico_pago`;
    - `honorarios`/`exito` → `cliente_ativo`.
  - **Página `/painel/financeiro`:** atrasadas, a vencer em 30 dias e recebidas no mês, com filtro por advogado.
- **Repositório (v7):** `fichas_documentos` + Storage.
  - **Caminho:** `<ficha_id>/<uuid>.<ext>`. O nome original não vai para o caminho (LGPD), e o RLS do Storage confere o 1º segmento.
  - **Download:** só por URL assinada de 2 minutos (`urlTemporaria`); nunca `getPublicUrl`.
  - **Sem UPDATE:** para trocar um arquivo, envie uma nova versão.
  - **Envio:** se o registro do metadado falhar, o arquivo enviado é removido.
- **Documentos gerados (v7):** o gerador preenche a qualificação a partir de `clientes_cadastro` (PF ou PJ) e o valor, o percentual de êxito, a forma de pagamento e o objeto a partir do contrato de honorários mais recente.
  - O que for alterado no gerador só vai para o cadastro se o usuário marcar a opção.
  - Saídas: "Imprimir / salvar PDF" (iframe A4) e "Copiar formatado" (HTML + texto na área de transferência).
- **Mensagens prontas (v6):** `src/lib/mensagens-prontas.ts`, com SPIN e objeções.
  - Variáveis: `{nome}`, `{advogado}` e `{oab}` (a OAB vem dos dados do escritório no gerador de documentos).
  - No chat, o painel "Mensagens prontas" só preenche o campo de resposta, nunca envia sozinho.
  - Antes de enviar: variáveis pendentes bloqueiam o envio, e `avisosOab` (valor, percentual, promessa de resultado) pede confirmação.
  - O teste de integração reprova mensagem pronta com `R$`, `%`, "garant…" ou "com certeza".
- **Google Calendar (preparação):**
  - colunas `google_*` e `link_reuniao` em `agenda_advogados`;
  - fila `agenda_google_fila`, alimentada pelo trigger `crm_agenda_google_sync` apenas para advogados com `agenda_google_contas.ativo`;
  - RPCs do worker: `crm_google_retirar_fila`, `crm_google_concluir` e `crm_google_aplicar_alteracao`, esta com `crm.origem_sync = 'google'` para não gerar eco;
  - Edge Function `02-backend-integracao/supabase/functions/google-calendar-webhook`.
- **Indicadores:** RPC `crm_indicadores` (só contagens). Só o **sócio** tem o escopo `escritorio`. Advogado, estagiário e desenvolvedor veem o próprio escopo, que inclui os estagiários supervisionados. Contas `desenvolvedor` ficam fora da visão do escritório.

## Hierarquia: sócios, titulares e estagiários

- **Sócio:** `cargo = 'socio'` e `supervisor_id = NULL`. São os donos do escritório (Fernanda e Kayo, promovidos depois da v4).
  - Atua como titular: entra no rodízio do bot, tem agenda própria, recebe e assume atendimentos e pode supervisionar estagiários.
  - Tem supervisão total: vê, edita e filtra fichas, atendimentos, agenda, prazos e indicadores de todo o escritório.
  - O isolamento continua: registros atribuídos a contas `desenvolvedor` ficam fora. `pode_acessar_ficha` usa uma lista explícita (`advogado`, `socio`, `estagiario`) para o responsável.
- **Titular:** `cargo = 'advogado'` e `supervisor_id = NULL`. "Titular" no código (`ehTitular`) significa advogado **ou** sócio.
- **Estagiário:** `cargo = 'estagiario'` e `supervisor_id` aponta para o titular que supervisiona (autorrelacionamento em `advogados`).
- **Desenvolvedor:** `cargo = 'desenvolvedor'` e `supervisor_id = NULL`. É uma conta de teste e manutenção. Tem o mesmo escopo do estagiário: vê e edita **só o que está atribuído ao próprio id** (fichas, agenda e disponibilidade de teste) e não supervisiona ninguém. Não tem acesso de leitura a dados reais de clientes (LGPD). A sidebar mostra o selo "Modo desenvolvedor".
- **Marketing digital (v13):** `cargo = 'marketing_digital'` e `supervisor_id = NULL`. Gestor de tráfego: vê só `/painel/marketing`, desde a v18 `/painel/leads` e, desde a v20, o quadro comercial de `/painel/kanban` em modo leitura (o layout redireciona as demais rotas; `rotaPermitidaMarketing`) com métricas agregadas, origem dos leads, fila de disparos, configuração não secreta e o construtor de formulários. Na v18 passa a auditar a jornada dos leads da equipe real (nome, telefone, origem, qualificação, etapa e conversão) pelas views da jornada, **só leitura** (não cadastra lead nem muda etapa). **Não** lê a tabela de fichas, relato, conversa, documento, cadastro, financeiro, prospecção nem respostas de formulário, **não** vê valor contratado e **não** edita grade. Fica fora de `pode_acessar_ficha` e do rodízio.

Equipe atual (seed):

| Nome | Cargo | Áreas | Supervisor |
|---|---|---|---|
| Fernanda Lemos Fernandes Rigo | advogado → **socio** (v4) | trabalhista, empresarial | — |
| Kayo Ronnaro Silva Dias | advogado → **socio** (v4) | civil | — |
| Guilherme Alves da Silva | advogado | cartorario_reurb | — |
| Karolina Kedma Araujo | advogado | trabalhista, previdenciario | — |
| Caio Pereira Melo | advogado | tributario | — |
| Ana Júlia Rodrigues de Souza | estagiario | trabalhista | Fernanda |

Regras confirmadas:
- **Rodízio automático (bot):** só entram `cargo IN ('advogado', 'socio') AND ativo = true`, desde a v4. Estagiários e desenvolvedores **nunca** recebem fichas do bot. O filtro precisa ser uma lista explícita, e não `<> 'estagiario'`.
- **Delegação:** o estagiário só recebe uma ficha quando o titular supervisor a delega manualmente no CRM.
- **Validação de cargo:** é feita no código do CRM e, desde a v4, também no banco, pelo CHECK `advogados_cargo_valido`. A função `validarPerfil` em `03-crm-frontend/src/lib/advogados.ts` exige três coisas:
  - que `cargo` esteja em `CARGOS` (`'advogado'`, `'socio'`, `'estagiario'`, `'desenvolvedor'`, `'marketing_digital'`);
  - que titular, sócio, desenvolvedor e marketing digital não tenham supervisor;
  - que o estagiário tenha.

  **Ordem de implantação de um cargo novo:** migração, depois deploy do CRM, depois o UPDATE dos usuários. O CRM antigo desloga quem tiver um cargo que ele não conhece. Ao criar um cargo novo, atualize também `pode_acessar_ficha` (seção 5.2); sem isso, o RLS esconde tudo do usuário sem dar erro. Reutilize essa função em qualquer tela que crie ou edite advogados.
- **Login:** o `email` de todos (titulares e estagiária) já está preenchido. O usuário do Supabase Auth é ligado ao registro em `advogados` pelo e-mail, sem diferenciar maiúsculas de minúsculas. Usuário sem registro, inativo ou com cargo inválido é deslogado na hora.

## As 6 áreas jurídicas

Esses são os valores canônicos usados em `areas_atuacao` e `area_identificada`: minúsculos, sem acento, com `_`.

| Valor | Área | Titular(es) |
|---|---|---|
| `trabalhista` | Direito do Trabalho | Fernanda + Karolina (rodízio por `ultima_atribuicao`) |
| `empresarial` | Direito Empresarial | Fernanda |
| `civil` | Direito Civil | Kayo |
| `cartorario_reurb` | Cartorário / REURB (regularização fundiária) | Guilherme |
| `previdenciario` | Direito Previdenciário | Karolina |
| `tributario` | Direito Tributário | Caio |

Ao atribuir um caso, atualize `ultima_atribuicao = now()` do advogado escolhido para manter o rodízio equilibrado.

## Frontend (`03-crm-frontend/`)

Comandos (rodar dentro de `03-crm-frontend/`):
- `npm run dev`: servidor de desenvolvimento
- `npm run build`: build de produção
- `npm run lint`: lint

As variáveis do Supabase ficam em `03-crm-frontend/.env.local`: `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Nunca exponha a `service_role` key no client.

Variáveis **só do servidor** (sem `NEXT_PUBLIC_`), para as rotas `/api/outbound/*` (v22): `MOTOR_OUTBOUND_URL` (URL base da API do Motor, ex.: `https://<ref-do-motor>.supabase.co/functions/v1/api-crm-bridge`; HTTPS, ou `http://localhost` em desenvolvimento) e `OUTBOUND_API_KEY` (`mob_<org>_<segredo>`, gerada no `/admin` do Motor). Só `src/lib/outbound-servidor.ts` as lê (o `check_integration.py` confere). Na Vercel, cadastre-as em Environment Variables.

É Next.js 16: leia `03-crm-frontend/AGENTS.md` e a documentação em `node_modules/next/dist/docs/` antes de usar APIs do framework.

Organização:
- `src/lib/supabase/client.ts`: cliente Supabase do navegador (singleton).
- `src/lib/advogados.ts`: tipos `Advogado`/`Cargo`/`AreaJuridica`, rótulos das áreas, `validarPerfil` e `buscarPerfilPorEmail`.
- `src/components/auth-provider.tsx`: contexto de autenticação (`useAuth()` → `estado`, `perfil`, `entrar`, `sair`). O perfil vindo de `advogados` fica disponível para todo o app.
- `src/lib/fichas.ts`: tipos `Ficha`/`Prioridade`/`StatusAtendimento`, `ordenarFila` e `buscarFichas(perfil)`, que aplica a regra titular/estagiário. CPF não é carregado na listagem (LGPD).
- `src/lib/leads.ts` (v5): qualificação, `calcularTemperatura`, `TEMPERATURA_INFO` (cores), `situacaoProximaAcao`, `contemDocumentoPessoal`/`mascararDocumento`, `simularExemplo` e `salvarLead`.
- `src/components/fichas/editar-lead-modal.tsx` (v5/v6): botão "Editar lead" no cartão. Edita etapa do funil (ou status, sem a v6), motivo de perda, "não contatar", próxima ação (obrigatória), qualificação com prévia da cor e a simulação de exemplo. Ao trocar de etapa, sugere o 1º toque da cadência. Não mostra nem edita CPF.
- `src/lib/funil.ts` + `src/components/fichas/tarefas-do-dia.tsx` + `registrar-toque-modal.tsx` (v6): funil, cadência, tarefas do dia e registro de toque com mensagem sugerida e link wa.me.
- `src/lib/mensagens-prontas.ts` + `src/components/atendimentos/mensagens-prontas-painel.tsx` (v6): biblioteca de mensagens no chat.
- `src/lib/cadastro.ts`, `src/lib/financeiro.ts`, `src/lib/repositorio.ts` + `src/components/clientes/*` (v7):
  - botão "Cliente e honorários" no cartão da ficha, que abre o `FichaClienteModal` com as abas Cadastro, Honorários e Documentos;
  - `registrar-pagamento-modal.tsx`, compartilhado com `src/app/painel/financeiro`.
- `src/lib/atendimento-manual.ts` + `src/components/fichas/novo-atendimento-modal.tsx` (v12): botão "+ Novo atendimento" no topo da fila (`fila-fichas.tsx`; `app/painel/page.tsx` é protegido por hash e não muda). O CRM chama só a RPC e envia só os 4 campos; a validação espelha a do banco.
- `src/lib/origem-ficha.ts` + `OrigemBadge` (`badges.tsx`): selo "Bot", "Cadastro manual", "Formulário" ou "Prospecção Outbound" no cartão da fila.
  - A origem vem de `origem_cadastro` (`'manual_crm'` = RPC v12; `'formulario'` = v14; `'outbound'` = v22; NULL = bot), lida numa consulta à parte porque `fichas.ts` é protegido.
  - Sem a v12 (`42703`), o selo some.
  - Só esse módulo cita a coluna, e só para leitura (o `check_integration.py` confere).
- `src/lib/tipo-caso-ficha.ts` + `TipoCasoBadge` (`badges.tsx`, v24): selo da área / tipo de caso da prospecção outbound no cartão da fila (`fila-fichas.tsx` → `ficha-card.tsx`, prop `tipoCaso`). Lê `fichas_clientes.tipo_caso` numa consulta à parte (só esse módulo, só leitura; o `check_integration.py` confere); sem a v24 (`42703`), o selo some.
- `src/components/fichas/`: `badges.tsx` (cores de prioridade e status e a etiqueta "Sob supervisão - Nome"), `ficha-card.tsx` e `fila-fichas.tsx` (filtros por status e resumo por prioridade).
- `src/components/esqueci-senha-modal.tsx`: modal que chama `resetPasswordForEmail` com `redirectTo` apontando para `/redefinir-senha`.
- `src/lib/agenda.ts`: interface `AgendaAdvogado` (espelho da tabela) e `EventoAgenda` (+ estagiário). `buscarAgenda(perfil)` aplica a regra titular/estagiário e ordena por `data_hora_inicio` crescente.
- Funções de equipe em `advogados.ts`:
  - `buscarEquipeVisivel(perfil)` devolve as pessoas cujos registros o usuário vê, com ele primeiro: o sócio recebe o escritório todo, sem desenvolvedores; o titular recebe ele mais os estagiários; os demais, só a si mesmos. Fichas, agenda e prazos montam IDs, nomes e filtros por advogado com ela, espelhando `pode_acessar_ficha`.
  - `buscarEstagiariosSupervisionados(perfil)` devolve só os estagiários do titular ou sócio.
  - `ehTitular`, `ehSocio` e `rotuloMembro` são auxiliares.
  - `Ficha`, `EventoAgenda` e `PrazoNaTela` têm `responsavel`, preenchido quando o responsável não é o usuário, e `estagiario`. Na tela, os dois viram `VinculoBadge`.
- `src/components/painel/sidebar.tsx`: menu lateral (desktop) e abas no topo (mobile). Para adicionar uma página, inclua o item na seção adequada de `SECOES`; `cargos` restringe o item a alguns cargos.
- `src/app/painel/prospeccao/page.tsx` + `src/lib/prospeccao.ts` + `src/lib/csv-prospeccao.ts` (v11): prospecção de execuções fiscais, só para sócios e titulares. Filtros (tribunal, origem, período, valor mínimo, busca), botões que chamam a Edge Function e "Exportar CSV" (colunas fixas em `COLUNAS_CSV`, separador `;`, proteção contra injeção de fórmula, até 5.000 linhas, registrado em `prosp_auditoria`).
- **Prospecção Outbound (v22):** `src/app/painel/prospeccao/outbound/page.tsx` + `src/components/prospeccao-outbound/*` + `src/lib/outbound.ts` (navegador) / `outbound-regras.ts` (puro, testado) / `outbound-servidor.ts` (só servidor) / `xlsx-leitor.ts`. Item "Prospecção" na seção Gestão, só sócio e advogado titular (o menu marca o item mais específico, então "Prospecção (CNPJ)" não acende junto).
  - **Rotas internas** `src/app/api/outbound/{resumo,campanhas,importar-lote,templates,templates/enviar,historico}/route.ts` → Motor (`GET /resumo`, `POST`/`PATCH /campanhas`, `POST /importar-lote`; v23: `GET /templates`, `POST /templates/enviar`, `GET /historico`) com `x-org-api-key: OUTBOUND_API_KEY`. A sessão do CRM fica no navegador (sem cookie): o navegador manda `Authorization: Bearer <JWT>` e a rota chama `crm_cargo_atual()` com esse JWT pela chave anon (o PostgREST valida assinatura e validade); só `socio`/`advogado` passam (401/403 antes de tocar o Motor). Só as chaves conhecidas seguem (`handoff_automatico` não: fica `true`, senão a resposta do lead não chega à fila). 401 do Motor vira 502 `motor_chave_invalida` (não desloga o usuário). Corpo até 4 MB.
  - **Área / tipo de caso (v24):** obrigatório na "Nova campanha" (select com `TIPO_CASO_INFO`). O Motor não aceita o campo, então a rota `POST /api/outbound/campanhas` cria no Motor e depois grava em `crm_outbound_campanhas` com o JWT do usuário (se falhar, devolve a campanha com `aviso`). `GET /resumo` junta o tipo às campanhas (`aplicarTiposCaso`; selo na tabela) e `POST /importar-lote` lê o tipo **no CRM** e o põe em `dados_extras.tipo_caso` + `area_juridica` de cada lead (`injetarTipoCaso`; o da campanha vence o da planilha). O Motor devolve `dados_extras` no aviso de resposta e à IA: a ficha nasce na área certa, com o selo.
  - **Agenda da IA (v24):** `src/app/api/outbound/{horarios-disponiveis,agendar-reuniao}/route.ts` + `src/lib/outbound-agenda-servidor.ts`. Chamadas pelo Motor (não pelo navegador), com `x-outbound-webhook-token`. Só repassam à Edge `outbound-agenda` (parâmetros conhecidos em `queryHorarios`, corpo até 64 KB, `redirect: "error"`): o Next não tem o token nem a chave de servidor, e quem confere o token é a Edge. No Motor, a IA usa `https://<crm>/api/outbound/horarios-disponiveis` e `.../agendar-reuniao` com o mesmo token do webhook.
  - **Tela:** cartões (Total de leads, Enviados, Respostas, Taxa de resposta), "Nova campanha" (nome, template escolhido no **catálogo do Motor** — v23, `catalogo-templates.tsx`: os 9 aprovados na Meta por uso, com categoria Marketing/Utilidade, descrição e variáveis; idioma e quantidade de `{{n}}` vêm do template; cada `{{n}}` → `primeiro_nome`/`nome`/`empresa`/`segmento`/`telefone`/`extras.<chave>`/`fixo:<texto>`, janela de disparo, cadência), "Importar leads e disparar", "Enviar template individual" (v23) e a tabela de campanhas (Iniciar/Pausar/Concluir com `confirm`). Aviso fixo de OAB (Provimento 205/2021) e LGPD.
  - **Janela de disparo:** padrão do escritório **07:00–22:00, todos os dias**, no **horário de Brasília** (`America/Sao_Paulo`, `FUSO_OUTBOUND`; desde a migração 004 do Motor, antes `America/Cuiaba`), término **exclusivo** (último lote até 21:59), em `JANELA_PADRAO_OUTBOUND` (`outbound-regras.ts`). `dias_semana` segue o **ISO do Motor: 1 = segunda … 7 = domingo** (`extract(isodow)`, CHECK `<@ {1..7}`), não o `Date#getDay` da grade de disponibilidade. O formulário sempre envia a janela; a rota `POST /api/outbound/campanhas` completa o que faltar (`comJanelaPadrao`), senão o Motor usaria o padrão dele (segunda a sexta, 08:30–18:00). `horario_fim` é exclusivo. A janela só é definida na criação (o `PATCH /campanhas` do Motor não a aceita) e vale também para os follow-ups. A tabela mostra a janela de cada campanha.
  - **Catálogo (v23):** `normalizarCatalogo`, `TITULO_TEMPLATE` (rótulos dos 9 nomes do Motor; template novo usa a descrição) e o resto das regras em `outbound-regras.ts`. O Motor **não** manda o texto aprovado: a prévia mostra a finalidade e o valor de cada `{{n}}` (se o Motor passar a mandar `corpo`, a prévia troca os `{{n}}` no texto).
  - **Importação guiada (v23):** `exigenciasDaCampanha` lê o `variaveis_mapeamento` da campanha; a tela pede exatamente as colunas do template (`extras.<chave>` com seletor de coluna, enviado com a chave exata) e marca a linha sem valor obrigatório (o Motor falharia o envio com `ErroMapeamento`). Item `{ campo, padrao }` não é obrigatório.
  - **Envio individual (v23):** `enviar-template-individual.tsx` → `/api/outbound/templates/enviar`. Corpo estrito (`validarEnvioTemplate`, também na rota: só `template`, `telefone`, `variaveis`; nunca `lead_id`), sem CPF/CNPJ (`contemDocumentoPessoal`, agora em `src/lib/documento-regras.ts`, puro e reexportado por `leads.ts`), link só `https://`. A rota bloqueia "Não contatar" (`contatoBloqueadoNoCrm`, com o JWT do usuário) **antes** do Motor e limita 30 envios/10 min por usuário (`registrarEnvio`, memória da instância). "Consultar no Motor" usa `/api/outbound/historico`, que passa por `resumirHistoricoMotor` (sem `dados_extras`, `wamid` nem ids internos).
  - **Jornada (v23):** bloco "4. Conversa da prospecção" (`components/leads/conversa-outbound-bloco.tsx` + `src/lib/outbound-conversa.ts`, só leitura de `crm_outbound_mensagens`/`crm_outbound_leads`): resumo da Cláudia e a conversa em balões (`conversa-mensagens.tsx`). Não aparece para o marketing; sem a v23 (`42703`), mostra só as respostas antigas.
  - **Planilha:** lida só no navegador. CSV com `;`/`,`/tab, aspas e fallback Windows-1252; `.xlsx` pela 1ª aba com o leitor próprio (`xlsx-leitor.ts`, sem dependência: ZIP + `DecompressionStream`, teto de 80 MB descompactado e de 20.000 linhas). Telefone por `normalizarTelefoneE164`, **cópia de `higienizarTelefoneBR` do Motor** (manter iguais). Repetidos e inválidos ficam de fora com o motivo na prévia; colunas de documento (CPF, CNPJ, RG…) nunca viram `dados_extras`. Envio em lotes de até 1.000 leads e 3 MB; o Motor ignora quem já está na campanha ou em opt-out.
- `src/app/login`: tela de login. `src/app/redefinir-senha`: destino do link de recuperação (`updateUser({ password })`).
- `src/app/painel/layout.tsx`: protege todas as rotas `/painel/*` (manda para `/login` sem sessão) e renderiza a Sidebar. As páginas internas podem assumir que `useAuth().perfil` existe.
- `src/app/painel/page.tsx`: fila de fichas. `src/app/painel/agenda/page.tsx`: agenda de reuniões em cartões, agrupada por dia, com filtro Próximos/Todos e o botão "Nova reunião". Clicar num cartão abre a edição. **Desde a v26, a agenda (lista, calendário mensal e formulário de reunião) mostra e recebe os horários sempre no horário de Brasília**, qualquer que seja o fuso do aparelho (ex.: computador em Cuiabá), pelos utilitários `*Brasilia` de `datas.ts`; o instante gravado não muda.
- `src/components/agenda/reuniao-modal.tsx`: formulário de criar e editar reunião. O responsável só pode ser o usuário ou os estagiários dele. Ao escolher uma ficha, sugere área, prioridade e título. Mostra avisos (não bloqueiam) de dia ou horário fora da grade, limite diário e conflito de horário.
- `src/app/painel/disponibilidade/page.tsx` (v15) + `src/lib/disponibilidade-grade.ts` + `src/lib/disponibilidade-regras.ts` + `src/components/disponibilidade/*`: "Disponibilidade & notificações". Seletor de equipe para sócios, grade segunda–domingo com switch de almoço por dia e "Copiar horário para os outros dias úteis", bloqueios/ausências, WhatsApp de aviso e canal/local padrão, status ao vivo e avisos com reenvio. Grava pela RPC `crm_disponibilidade_salvar`; **não usa** `src/lib/disponibilidade.ts` (protegido, continua só para o `reuniao-modal`).
- **Marketing (v13–v14):** `src/app/painel/marketing/page.tsx` (abas Desempenho, Formulários & Campanhas, Disparos, Integrações) + `src/lib/marketing.ts`/`marketing-regras.ts` + `src/components/marketing/*`. Formulários: `src/lib/formularios.ts`/`formularios-regras.ts`, `components/marketing/formularios/*` (cards com Visitas, Leads, Incompletos, Qualificados e % Conversão; editor com 7 sub-abas e prévia ao vivo; "Respostas" só para sócio).
- **Página pública `src/app/f/[slug]/page.tsx` (v14):** params dentro de `<Suspense>` (Cache Components). `components/formularios/formulario-visual.tsx` é o MESMO componente da prévia. Meta Pixel (`src/lib/meta-pixel.ts`) só nessa rota: a CSP com `connect.facebook.net`/`www.facebook.com` vale só para `/f/:slug*` em `next.config.ts`.
- **Leads por advogado (v16):** `src/app/painel/leads/page.tsx` + `src/lib/leads-advogados.ts`/`leads-advogados-regras.ts` + `src/components/leads/*`. Item "Leads por advogado" na seção Marketing do menu, para sócio, advogado, desenvolvedor e (v18) marketing digital, este só leitura (`podeEditarLeads` esconde "+ Adicionar lead" e "Mudar etapa"). Sócio, desenvolvedor e marketing têm abas "Todos" + uma por advogado (badge com total e taxa); o advogado vê só os dele. Cards (total, em andamento, convertidos, taxa, conversões Ads) por contagem exata na view; lista dos 100 mais recentes; "Mudar etapa" grava em `fichas_clientes` pelo caminho do "Editar lead" (próxima ação obrigatória, motivo de perda); "+ Adicionar lead" chama só a RPC (o seletor de responsável aparece para sócio e desenvolvedor). No construtor de formulários, o sócio escolhe o advogado padrão e vê os links `?adv=`.
- **Rastreamento & qualificação (v18):** `src/lib/rastreamento.ts` (só lê `vw_rastreamento_ponta_a_ponta`) + `src/components/leads/jornada-lead-modal.tsx` (blocos Origem, Perfil & qualificação com selo colorido, Conversão), aberto pelo botão "Jornada" na tela de leads e no cartão da ficha; `/painel/leads?ficha=<uuid>` abre direto (link interno do CRM). `src/lib/qualificacao-regras.ts`: os 15 campos, rótulos, status, `qualificacaoDaUrl`/`buscaSemQualificacao` (a página `/f/[slug]` tira esses dados da URL com `replaceState` **antes** de carregar o Pixel) e o modelo "Qualificação — Execução Fiscal" (botão "Usar modelo" no editor; nasce como rascunho). No editor, cada pergunta tem "Salvar como" (`campo`). Sem a v18 (`42703`), o CRM cai para o comportamento da v16.
- **Diagnóstico tributário (v19):** em `src/lib/qualificacao-regras.ts`, `CAMPOS_DIAGNOSTICO` (8) fica separado de `CAMPOS_QUALIFICACAO` (15, os únicos aceitos na URL e pela Edge). `CAMPOS_SALVAR_COMO` (23) alimenta o "Salvar como". `CODIGOS` traz os rótulos, `classificacaoDiagnostico` lê o selo **gravado pelo banco** (o CRM não calcula prioridade) e `DIAGNOSTICO_TRIBUTARIO` tem as 8 perguntas oficiais (iguais às da migração; o `check_integration.py` confere). No editor, o modelo "Diagnóstico de Dívidas Tributárias (8 perguntas)" fica ao lado do de Execução Fiscal (lista `MODELOS`). Usa o endereço `diagnostico-tributario-campanha` para não colidir com o oficial; troque-o a cada campanha nova. Na Jornada, o bloco "Perfil & qualificação" mostra o selo colorido pela prioridade e as 8 respostas.
- **Kanban (v20):** `src/app/painel/kanban/page.tsx` + `src/lib/kanban.ts` (lê só as views; escreve só pelas RPCs) + `src/lib/kanban-regras.ts` (puro: colunas, semáforo de prazo no fuso de Brasília, ordenação, filtros, contadores, cargos) + `src/components/kanban/*` (`kanban-board.tsx`, `kanban-card.tsx`, `kanban-detalhe-modal.tsx`, `kanban-dialogos.tsx`). Item "Kanban" na seção Atendimento do menu.
  - Abas "Atendimento & Comercial" (etapas reais do funil; o prazo do card é a data da próxima ação) e "Esteira Jurídica & Prazos" (tarefas). Marketing digital vê só a primeira, sem arrastar, sem seletor, sem checklist nem histórico.
  - Filtros: busca (nome, telefone, processo), advogado, área, prioridade e prazo (atrasado, vence hoje, no prazo). Coluna: contagem, atrasados e soma do valor contratado (só no comercial, nunca para o marketing).
  - Mover: arrastar e soltar nativo (HTML5) ou o seletor "Mover etapa" do card (celular). Atualização otimista; se a RPC recusar, o card volta. Soltar em "Perdido" pede o motivo.
  - Ordem na coluna: atrasados e "vence hoje" primeiro, depois prioridade, prazo, posição e antiguidade.
  - Detalhe (tela cheia no celular): tarefa edita título, prazo fatal, prioridade, responsável, área, processo e descrição; ficha mostra o resumo e o atalho "Jornada" (a edição do lead continua no "Editar lead" da fila). Abas Checklist e Histórico (movimentações automáticas + comentários).
- **Edge `submeter-formulario-campanha` (v18):** aceita `qualificacao` (objeto ou campos soltos; lista fechada em `_shared/ficha-lead.ts`), valida, grava a ficha com a qualificação (`idade_lead`, `qualificacao_dados`, `status_qualificacao`, `melhor_horario_contato`) e a atribuição (`crm_atribuicao_leads`) pelo `crm_form_enviar` e devolve o resultado à página.
  - **A ficha fica só no CRM.** Desde 04/12/2026, a Edge **não envia** a ficha, a qualificação nem a jornada ao WhatsApp do advogado. O campo `notificar` que o banco ainda devolve é ignorado. A equipe vê o lead em `/painel/leads` (modal "Jornada").
  - A Edge não lê `CRM_URL`, `WHATSAPP_TEMPLATE_FICHA_LEAD`, `WHATSAPP_TEMPLATE_IDIOMA`, `META_ACCESS_TOKEN` nem `WHATSAPP_PHONE_NUMBER_ID`. Se `CRM_URL` e `WHATSAPP_TEMPLATE_FICHA_LEAD` foram cadastrados, podem ser apagados (`supabase secrets unset`). `WHATSAPP_TEMPLATE_IDIOMA`, `META_ACCESS_TOKEN` e `WHATSAPP_PHONE_NUMBER_ID` continuam sendo usados pelo aviso de **reunião** (`notificar-reuniao-advogado`).
  - O `check_integration.py` reprova a volta do envio (`/messages`, `notificar` ou esses secrets na função).
- **v3 (migração `20261118_v3_crm_modulos.sql`):**
  - `src/app/painel/atendimentos` (inbox em 3 colunas) + `src/components/atendimentos/*` + `src/lib/atendimentos.ts`.
  - `src/app/painel/processos` + `src/components/processos/prazo-modal.tsx` + `src/lib/prazos.ts` (validação CNJ e calculadora de prazo).
  - `src/components/agenda/calendario-mensal.tsx`: visão mensal da agenda, com os prazos fatais.
  - `src/components/documentos/gerar-documentos-modal.tsx` + `src/lib/documentos.ts`: modelos, edição e impressão.
  - `src/app/painel/dashboard` + `src/lib/indicadores.ts`.
  - O menu (`sidebar.tsx`) é organizado em `SECOES`.
- `src/lib/datas.ts` (v26): `FUSO_BRASILIA` e os utilitários do horário de Brasília. **Instante** (`timestamptz`): `relogioBrasilia`, `chaveDiaBrasilia`, `inicioDoDiaBrasilia`, `noDiaBrasilia` (ex.: amanhã às 9h), `instanteBrasilia` (aceita estouro de dia/mês), `paraInputBrasilia`/`deInputBrasilia` (todo `datetime-local`), `minutosDoDiaBrasilia`, `diaSemanaBrasilia`, `fmtHoraBrasilia`. **Data de calendário** sem hora (vencimento, prazo fatal, células do calendário): Date local ao meio-dia, `diaBrasilia()` = "hoje" de Brasília, comparada por `chaveDia`. Todos os `Intl.DateTimeFormat` do CRM levam `timeZone: FUSO_BRASILIA` (o `check_integration.py` confere). Os antigos `paraInputLocal`/`deInputLocal`/`minutosDoDia`/`fmtHora` (fuso do aparelho) foram removidos. Testes com o aparelho em Cuiabá: `tests/agenda-brasilia.test.mjs`. `src/components/toast.tsx`: aviso de sucesso.
- A rota `/` redireciona para `/painel`.

A URL `<domínio>/redefinir-senha` precisa estar em *Authentication → URL Configuration → Redirect URLs* no Supabase (em localhost e em produção).

Na máquina de desenvolvimento, `npm run build` pode falhar por falta de memória (pouca RAM livre). Use `NODE_OPTIONS="--max-old-space-size=640 --max-semi-space-size=2"` em `tsc`, `lint` e `build`. O teste do RLS (PGlite) **não** pode usar esse `NODE_OPTIONS`: o WebAssembly não inicia; ele já roda com `--liftoff-only --single-threaded`.

A autenticação roda no client (sessão no `localStorage`, gerenciada pelo supabase-js). Por isso a proteção real dos dados precisa vir do **RLS no Supabase**, não do redirecionamento de rotas.

Identidade visual: azul-marinho (`navy-*`, definido em `src/app/globals.css`) com cinza-ardósia (`slate-*` do Tailwind) e o dourado do logotipo (`ouro-300/400/500/700`).

Logotipo oficial (extraído em vetor de `Logotipo 7.pdf`, cores FOGRA39 → sRGB), em `03-crm-frontend/public/`:
- `logo-dias-fernandes-completo.svg/.png`: arte oficial (dourado + claro) para **fundo escuro**;
- `logo-dias-fernandes-claro.svg/.png`: mesma arte em azul-marinho e dourado fechado para **fundo claro**;
- `logo-df-simbolo.svg` + `-512.png`/`-180.png`: só o monograma "dF" num disco azul-marinho;
- `icon.png` (512), `apple-touch-icon.png` (180, quadrado cheio) e `src/app/favicon.ico` (16/32/48), ligados em `metadata.icons` de `app/layout.tsx`.
- Use os componentes de `src/components/marca.tsx` (`Marca`, com `claro` para fundo escuro, e `SimboloDF`), nunca `<img>` solto. São usados no menu (`sidebar.tsx`), no login, no "redefinir senha" e nos formulários públicos (`formulario-visual.tsx`: logo completo na capa e no resultado, compacto nas perguntas). SVG local não precisa de `dangerouslyAllowSVG` e a CSP já libera `img-src 'self'`.
