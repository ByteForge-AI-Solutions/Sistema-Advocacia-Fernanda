# STATUS — estado operacional do CRM e do Motor Outbound

Fonte única do estado operacional dos dois repositórios do escritório Dias & Fernandes Advogados:

- **CRM:** `Sistema-Advocacia-Fernanda` (este repositório). Supabase `sboqdoxodhnroxffjdah`, front na Vercel.
- **Motor Outbound:** `Motor-Outbound-WhatsApp`. Supabase `xpnuasaurjbtjkmhjkfa`.

Como usar:

- Leia este arquivo antes de qualquer tarefa operacional (deploy, migração, campanha, importação, limpeza de dados).
- Ao concluir cada entrega, nos dois repositórios, atualize **Situação atual**, **Pendências** e **Próximos passos** e acrescente uma linha no **Registro de entregas**. O Motor não tem STATUS próprio.
- Números, commits e situação da fila são **evidência datada** (horário de Brasília). Não substitua um dado mais recente por um mais antigo; o que não foi conferido continua pendente.
- Nunca registre aqui telefone, CPF/CNPJ, nome de lead, relato de cliente, token, chave ou conteúdo de `.env`.

## Situação atual (14/12/2026)

- **Prospecção ativa REABERTA em produção em 14/12/2026 (horário de Brasília), por autorização expressa do Davi.** A aba "Prospecção" do CRM está `liberada` (Vercel Ready às 17:13) e os dois controles do Motor (`operacoes_liberadas` e `envios_liberados`) estão `true` desde 17:10:56. A suspensão vigorou de 13/12, 19:25, a 14/12, 17:08. Nenhum lote foi importado, nenhuma campanha foi ativada e nada foi enviado. Detalhes e evidências na seção "Suspensão da prospecção (13/12/2026) e reabertura (14/12/2026)". A aba "Prospecção (CNPJ)" e o atendimento receptivo não foram afetados.
- A implantação do fuso de Brasília e do agendamento pela Cláudia está **publicada** nos dois repositórios (retrato abaixo).
- A **primeira campanha oficial NÃO está liberada.** A reabertura liberou a configuração do sistema, não a campanha: a implantação concluída não autoriza importar nem disparar o lote oficial enquanto as pendências 1 e 2 estiverem abertas. As pendências 4 e 5 também precisam ser resolvidas ou aceitas de forma explícita. A pendência 3 foi concluída em 12/12/2026 e a 6 (registros de teste), em 13/12/2026.
- Fila do Motor na última checagem (14/12/2026, 17:14, somente leitura, depois da reabertura): 0 campanhas (0 ativas), 0 leads, 0 reservas de primeiro contato e de follow-up, 0 mensagens e 0 opt-outs. Os 4 ciclos do cron depois da liberação (17:11 a 17:14) responderam sem a marca de suspensão, com 0 reservas e 0 envios. **Com os envios liberados, qualquer campanha ativada passa a disparar no ciclo seguinte do cron, dentro da janela.**
- **Banco do Motor:** estado efetivo e histórico remoto reconciliados. Em 12/12/2026, o reparo foi feito manualmente num terminal interativo, e o histórico registrava 001, 002, 003 e 004. Em 13/12/2026, a 005 (suspensão) foi aplicada por `db push`: o histórico agora vai de 001 a 005. A validação posterior, somente leitura, confirmou que defaults e funções não mudaram (seção "Reconciliação do histórico do Motor").
- **Banco do CRM:** a v25 está efetiva. O CRM não tem schema de histórico de migrações (`supabase_migrations`); as migrações seguem a ordem do `CLAUDE.md`, sem baseline.

## Pendências abertas antes da primeira campanha oficial

1. **Limite global de destinatários: plano técnico preparado (12/12/2026), não implementado.** Hoje o `limite_diario` do Motor é por campanha e conta só o primeiro contato. Falta implementar e validar um controle compartilhado entre campanhas e cadências (primeiro contato + follow-ups) que respeite a cota efetiva do portfólio Meta numa janela móvel de 24 horas. A cota deve ser conferida na Meta, nunca deduzida do nome dos CSVs ("Top250", "Top1000", "Tier1/Tier2"). Resumo do plano na seção "Plano da pendência 1".
   - **Ainda pendente de conferência:**
     - o valor real da cota no WhatsApp Manager (Ferramentas da conta > Limites de mensagens);
     - se o número do CRM (bot n8n e aviso de reunião) está no mesmo portfólio do número do Motor;
     - o volume que esse número envia fora da janela de atendimento.
2. **Origem, autorização e conformidade.** O opt-out já existe. Falta registrar a origem dos contatos, a evidência de autorização para contato pelo WhatsApp e a base legal aplicável. Aguarda a validação do advogado responsável sobre o fluxo e a elegibilidade do lote (OAB, Provimento 205/2021, e LGPD). Lote higienizado não significa contato autorizado.
3. ~~**Histórico de migrações do Motor.**~~ **CONCLUÍDA em 12/12/2026.**
   - A `003_janela_disparo_padrao.sql` só altera os três defaults de `campanhas` (`horario_inicio`, `horario_fim` e `dias_semana`). A `004_fuso_brasilia_janela_disparo.sql` redefine as duas funções de reserva (`claim_lote_disparo` e `claim_followups_cadencia`) no horário de Brasília.
   - Antes do reparo (somente leitura): defaults iguais aos da 003, funções idênticas às da 004 e histórico remoto só com 001 e 002.
   - Reparo `migration repair 003 004 --status applied` feito **manualmente num terminal interativo**, com a confirmação da CLI. A tentativa anterior em modo agente fica como registro histórico.
   - Validação em produção (somente leitura): histórico com 001, 002, 003 e 004; defaults, definições e permissões das duas funções iguais às de antes do reparo.
   - Regra que continua valendo: não reaplicar 001 ou 002 sem reaplicar a 004 em seguida, porque elas trazem as funções antigas, no horário de Cuiabá. Reaplicar a 003 não afeta as funções. Migração nova do Motor entra como `005_…` e pode seguir o fluxo normal da CLI.
4. **Google Calendar, n8n e grade.** O teste simulado cobriu só a criação da fila `agenda_google_fila`. Situação conferida em 12/12/2026, somente leitura e só por contagens:
   - **zero** contas em `agenda_google_contas` (nenhuma ativa): nenhuma reunião entra na fila do Google hoje;
   - **uma única** grade ativa em `disponibilidade_advogados` (1 advogado), com 2 dias ativos no fim de semana.

   Falta:
   - decidir quais advogados ligam o Google Calendar, cadastrar as contas e validar o worker do n8n e a sincronização real de ponta a ponta;
   - confirmar com o escritório se a grade única, com atendimento no fim de semana, é o atendimento pretendido para a Cláudia. Segundo o relato anterior, os horários de fim de semana são de Caio Pereira Melo, o que não foi reconferido. Os demais advogados ficam sem horários a oferecer.
5. **Arquivo protegido.** O hash de `03-crm-frontend/src/components/agenda/reuniao-modal.tsx` foi renovado em `01-agentes-ia/tests/check_integration.py` na v26 (11/12/2026). Falta confirmar se a equipe do bot foi avisada.
6. ~~**Registros de teste.**~~ **CONCLUÍDA em 13/12/2026.** A limpeza autorizada foi executada nos dois bancos, uma transação por banco, e validada em modo somente leitura. Detalhes na seção "Limpeza dos registros de teste (13/12/2026)".
   - Nomes, telefones e identificadores desses registros não entram neste arquivo nem nos CLAUDE.md.

## Próximos passos

0. A prospecção está reaberta (14/12/2026), mas isso não autoriza importar o lote nem ativar campanha. Antes de ativar qualquer campanha, fechar as pendências abaixo. Para suspender de novo, siga "Como suspender de novo" na seção da suspensão.
1. Fechar a pendência 2 com o advogado responsável. Isso define se e como o lote pode ser usado.
2. Pendência 1, nesta ordem:
   1. conferir no WhatsApp Manager a cota do portfólio e se o número do CRM pertence a ele;
   2. aprovar as decisões em aberto do plano;
   3. implementar a migração `005` e o código no Motor, com os testes locais listados;
   4. só com autorização específica, aplicar em produção e configurar a cota conferida.
3. Definir a grade de cada advogado e as contas do Google Calendar, e validar o worker do n8n (pendência 4).
4. Confirmar o aviso à equipe do bot (pendência 5).
5. Só então planejar a importação do lote oficial: uma campanha, volume dentro da cota conferida e acompanhamento da fila.

As pendências 3 (histórico do Motor, 12/12/2026) e 6 (registros de teste, 13/12/2026) foram concluídas e saíram desta lista. A primeira campanha oficial continua bloqueada pelas pendências 1, 2, 4 e 5.

## Suspensão da prospecção (13/12/2026) e reabertura (14/12/2026)

**Situação atual: reaberta e validada em produção em 14/12/2026.** Aba `liberada`, operações e envios `true`. A suspensão (13/12, 19:25 a 14/12, 17:08) está registrada abaixo como histórico.

### Reabertura completa (14/12/2026, horário de Brasília)

Autorização expressa do Davi para a configuração do sistema: aba, operações e envios. A autorização excluía importar lotes, ativar campanhas e enviar mensagens de teste ou templates a contatos reais, e nada disso foi feito.

**Versão publicada:** CRM `main` `132b069` (a versão da suspensão, sem commits novos), reconstruída na Vercel por `vercel redeploy --target production`. Motor `main` `0caed57`, sem deploy (só o dado da linha de controle mudou).

| Horário | Etapa | Evidência |
|---|---|---|
| 17:07 | Conferência | `main` remota sem commits novos (CRM `132b069`, Motor `0caed57`); produção servindo o deploy da suspensão (`ovp3jq999`) |
| 17:08 | Aba em `somente_leitura` | Variável criada em Production (tipo Config); redeploy `5ewkj5ogk` Ready às 17:09 e com o alias de produção. Chunk publicado com `"somente_leitura"` embutido |
| 17:09 | Validação da etapa 1 (Motor ainda bloqueado) | Sem sessão: `GET /resumo` e `GET /templates` → 401 `nao_autenticado` (chegam à autenticação); `POST /importar-lote`, `POST /campanhas`, `PATCH /campanhas` e `POST /templates/enviar` → 423 `prospeccao_somente_leitura` |
| 17:10:12 | Reconferência da fila (somente leitura) | Controle `false`/`false` (migração 005), 1 linha; 0 campanhas em qualquer status; 0 leads; 0 pendentes, 0 processando, 0 reservas de primeiro contato e de follow-up, 0 leads em cadência; 1 job de cron ativo |
| 17:10:56 | Liberação do Motor | Uma transação `SERIALIZABLE` com `lock_timeout` de 5 s e `LOCK TABLE campanhas, leads_outbound IN SHARE MODE` (sem escrita concorrente até o commit), mais `SELECT … FOR UPDATE` da linha de controle. Dentro dela: exigiu o controle ainda suspenso e a fila zerada (mesmas contagens), depois `UPDATE` só de `id = 1` com `operacoes_liberadas = true`, `envios_liberados = true`, `motivo`, `atualizado_por = 'autorizacao_davi_14-12-2026'` e `atualizado_em = now()`. **Exatamente 1 linha afetada.** Leitura separada depois do commit confirmou `true`/`true` |
| 17:11 | Aba `liberada` | Variável trocada em Production; redeploy `e0gk6fzto` Ready às 17:13 e com o alias de produção. Chunk publicado com `"liberada"` embutido; item "Prospecção" no menu publicado |
| 17:13–17:14 | Validação final, sem credencial (nada pode ser criado nem enviado) | CRM: as 6 rotas da prospecção → 401 `nao_autenticado` (passam pela trava da aba); agenda da Cláudia sem token → 401. Motor: `POST`/`PATCH /campanhas`, `POST /importar-lote` e `POST /templates/enviar` → 401 `nao_autorizado` (a trava 423 não atua mais e a autenticação continua) |
| 17:11–17:14 | Cron | 4 ciclos depois da liberação, todos HTTP 200 sem `suspenso`, com 0 reservados e 0 enviados (primeiro contato e follow-up) |
| 17:14:25 | Contagens finais (somente leitura) | Controles `true`/`true`; 0 campanhas, 0 ativas, 0 leads, 0 em fila ou reservados, 0 mensagens, 0 opt-outs |

**Não mudou:** schema, Edge Functions (`processar-fila-disparo` v7, `api-crm-bridge` v10, `webhook-whatsapp-meta` v10), cron, banco do CRM e a aba "Prospecção (CNPJ)".

**Verificações pendentes:**
- **Tela com sessão autorizada:** não havia sessão disponível para o agente; nenhuma credencial foi usada. Falta um sócio ou advogado abrir a aba e conferir formulários, botões e métricas.
- **Rotas autenticadas:** criar, importar e enviar não foram exercitadas com sessão, porque isso criaria dados ou dispararia mensagens.

### Como suspender de novo

- **Envios e operações:** pôr os dois campos em `false` no Motor, sem deploy. Vale no ciclo seguinte do cron e na chamada seguinte da API.
- **Aba:** apagar a variável ou pôr `suspensa`, com novo deploy.

### Registro da suspensão (13/12/2026)

### Controles (independentes)

| Controle | Onde | Valor em 13/12 (suspensão) → 14/12 (atual) | O que trava | Trocar exige |
|---|---|---|---|---|
| **Aba** | CRM, variável `NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA` na Vercel (lida só por `src/lib/prospeccao-controle.ts`) | ausente = `suspensa` → **`liberada`** (qualquer valor fora de `somente_leitura`/`liberada` vale `suspensa`) | Menu, página e as 6 rotas `/api/outbound` da prospecção (423 antes de conferir a sessão ou chamar o Motor) | Mudar a variável **e fazer novo deploy** (redeploy) do CRM: ela é fixada no build |
| **Operações** | Motor, `controle_prospeccao.operacoes_liberadas` (migração 005) | `false` → **`true`** | `POST /campanhas` e `PATCH /campanhas` (criar, ativar, pausar, concluir, limites) e `POST /importar-lote`: 423 `operacoes_suspensas` | Um `update` SQL no banco do Motor (**sem deploy**) |
| **Envios** | Motor, `controle_prospeccao.envios_liberados` (migração 005) | `false` → **`true`** | Primeiro contato e follow-up (`processar-fila-disparo` e as funções `claim_lote_disparo`/`claim_followups_cadencia`, nas duas camadas) e `POST /templates/enviar`: 423 `envios_suspensos` | Um `update` SQL no banco do Motor (**sem deploy**) |

- Falha fechada: no Motor, linha ausente ou erro de leitura valem suspenso. No CRM, variável ausente vale `suspensa`.
- Não há botão de reativação em nenhum painel. A tabela do Motor só é acessível à `service_role` (RLS sem policies).
- **Preservados e conferidos:** webhook da Meta, Cláudia e handoff ao CRM (`webhook-whatsapp-meta` não mudou, segue na v10), opt-out, `/responder` (resposta humana dentro da janela de 24 h), leituras do Motor, agenda da Cláudia (`/api/outbound/horarios-disponiveis` e `/agendar-reuniao` sem a trava), `receber-lead-outbound`, fichas, agenda e `notificar-reuniao-advogado`. Nada mudou no banco do CRM.
- Código, dados e histórico preservados: a tela foi movida para `tela-prospeccao-outbound.tsx`, intacta, e só é carregada fora do modo suspenso.

### O que foi publicado

| Componente | Detalhe |
|---|---|
| Motor, GitHub | `main` `47c93da` → `0caed57` (fast-forward; branch `feat/congelar-prospeccao`) |
| Motor, banco (`xpnuasaurjbtjkmhjkfa`) | `db push` com dry-run antes: só a `005_suspensao_prospeccao.sql`. Histórico 001–005 |
| Motor, Edge Functions | `processar-fila-disparo` v7 e `api-crm-bridge` v10 (`--no-verify-jwt`, como antes). `webhook-whatsapp-meta` não foi publicado de novo. O painel do Motor (Vercel) não mudou e não foi publicado |
| CRM, GitHub | `main` `8827d4b` → `132b069` (fast-forward; branch `feat/congelar-prospeccao`) |
| CRM, Vercel | Deploy de produção automático, Ready às 19:25 de 13/12/2026, sem a variável da aba |
| CRM, Supabase | Nada (nem migração nem Edge Function) |

**Regra de reaplicação:** a 005 redefine as duas funções de reserva (cópias literais da 004 mais a trava). **Se a 004 (ou a 001/002) for reaplicada, reaplique a 005 depois.** Reaplicar a 005 não muda os valores já gravados em `controle_prospeccao`.

### Validação em produção (13/12/2026, sem possibilidade de envio real)

As chamadas foram feitas **sem credencial**: mesmo se a trava falhasse, a autenticação recusaria antes de gravar ou chamar a Meta.
- **Motor, `api-crm-bridge`:** `POST /campanhas`, `PATCH /campanhas` e `POST /importar-lote` → 423 `operacoes_suspensas`; `POST /templates/enviar` → 423 `envios_suspensos`. As leituras (`/resumo`, `/templates`) seguiram para a autenticação (401 sem chave), como esperado.
- **Motor, fila:** chamada direta sem token → 401. As respostas do próprio cron (`net._http_response`, só o resumo de contagens) mostram `{"suspenso":true,"codigo":"envios_suspensos","reservados":0,...}` em todos os ciclos desde a publicação.
- **Motor, banco (somente leitura):** controle com operações e envios `false`; RLS ligado, sem acesso para `anon`/`authenticated`; as duas funções com a trava, `SECURITY DEFINER`, `search_path=""` e EXECUTE só para `service_role`. Contagens: 0 campanhas, 0 leads, 0 reservas, 0 mensagens, 0 opt-outs. Antes da suspensão já eram 0, então a fila vazia sozinha não comprova nada: a comprovação vem das respostas 423, do resumo `suspenso` do cron e da trava nas funções.
- **CRM:** as 7 chamadas às rotas da prospecção (resumo, catálogo, histórico, criar, ativar ou alterar campanha, importar, template avulso) → 423 `prospeccao_suspensa`, antes da sessão; vale para qualquer perfil e para a aba que já estava aberta. A página publicada carrega só o aviso, nenhum pedaço com formulário. No menu publicado, o item depende de `abaNoMenu(modoAbaProspeccao())`, que dá `suspensa` sem a variável.
- **Não conferido em produção:** login real de advogado e de sócio (o 423 vem antes da sessão, e os dois perfis foram testados localmente). Meta, n8n e Google seguem sem teste real.

### Testes locais (dados sintéticos, sem rede)

| Suíte | Resultado |
|---|---|
| Motor `npm test` | 15 arquivos, 238/238 (27 novos: `tests/suspensao-prospeccao.test.ts` e `tests/sql/suspensao.test.ts`) |
| Motor `typecheck`, `lint`, `check:functions` (deno check das 3 funções) | sem erros |
| CRM `tests/prospeccao-suspensa.test.mjs` (handlers reais das rotas, `fetch` simulado) | 11/11 |
| CRM `tsc --noEmit`, `lint`, `build` | sem erros |
| CRM `check_integration.py` numa cópia sem `.env*` | APROVADO: 173 testes Edge/CSV e 582/582 RLS |

O que foi coberto:
- **Perfis:** sócio, advogado e sem sessão.
- **Acesso:** URL direta e aba já aberta.
- **API do CRM e do Motor:** chamadas diretas, cadastro de campanha, ativação e retomada, importação de leads e template avulso.
- **Fila:** primeiros contatos e follow-ups, com controle ausente ou ilegível (falha fechada).
- **Reabertura simulada:** em `somente_leitura`, as consultas passam e todas as escritas recebem 423; com a aba `liberada` e o Motor travado, o Motor recusa e a tela mostra a mensagem.
- **Liberação parcial:** só as operações liberadas não libera o template avulso.
- **Fluxos preservados:** webhook com handoff e opt-out, `/responder` dentro da janela, agenda da Cláudia e o RLS inteiro.

### Etapa 1: reabrir a aba só para revisão (executada em 14/12/2026)

Não mexe no Motor. Operações e envios continuam travados lá, e a aba nunca inicia campanha, retoma fila ou dispara follow-up.

1. Vercel → projeto `sistema-advocacia-fernanda` → Settings → Environment Variables → em **Production**, criar `NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA` = `somente_leitura`.
2. **Novo deploy obrigatório:** Deployments → último de produção → Redeploy (sem cache de build), ou um novo push na `main`.
3. Validar, sem credencial: `POST /api/outbound/importar-lote`, `/campanhas` e `/templates/enviar` → 423 `prospeccao_somente_leitura`; `GET /api/outbound/resumo` sem sessão → 401 (agora chega à autenticação).
4. Validar com a sessão de um sócio: o item "Prospecção" volta ao menu e a página mostra métricas e campanhas com o aviso "Modo somente leitura", sem formulários nem botões de iniciar, pausar ou concluir.
5. Conferir no Motor (somente leitura) que `controle_prospeccao` continua com operações e envios `false`.

Para suspender de novo: apagar a variável (ou pôr `suspensa`) e fazer um novo deploy.

### Etapa 2: liberar operações e envios (executada em 14/12/2026, por autorização expressa do Davi)

Liberar só o que o Davi definir. As duas travas do Motor são independentes.
1. **Antes:** conferir no Motor (somente leitura) as campanhas `ativa`, os leads `pendente` e as reservas.
   - Liberar os envios faz o cron do minuto seguinte disparar para toda campanha ativa dentro da janela, inclusive follow-ups vencidos.
   - Pausar antes o que não deve sair.
   - Também conferir as pendências 1 e 2.
2. **Operações** (criar e importar sem enviar), no banco do Motor, com a confirmação da CLI (sem deploy):
   ```sql
   update public.controle_prospeccao set operacoes_liberadas = true, motivo = 'Liberação autorizada pelo Davi em <data>', atualizado_por = 'autorizacao_davi_<data>', atualizado_em = now() where id = 1;
   ```
3. **Envios** (primeiro contato, follow-up e template avulso), só se autorizados (sem deploy):
   ```sql
   update public.controle_prospeccao set envios_liberados = true, motivo = 'Envios autorizados pelo Davi em <data>', atualizado_por = 'autorizacao_davi_<data>', atualizado_em = now() where id = 1;
   ```
   Executar com `npx --yes supabase@3.6.0 db query --remote=xpnuasaurjbtjkmhjkfa -f <arquivo>.sql`, com a confirmação de escrita.
4. **Aba com escrita:** na Vercel, `NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA` = `liberada` e **novo deploy obrigatório**. Com a aba `liberada` e o Motor travado, as escritas recebem 423 do Motor (a tela mostra "Prospecção suspensa no Motor…").
5. Validar com contagens no Motor (somente leitura) e acompanhar as respostas do cron (`net._http_response`) nos primeiros ciclos.

**Para suspender de novo a qualquer momento:** pôr os dois campos em `false` no Motor (efeito no ciclo seguinte do cron e na chamada seguinte da API, sem deploy) e, se for o caso, voltar a aba para `suspensa` com um novo deploy.

## Plano da pendência 1: cota compartilhada do portfólio Meta (preparado em 12/12/2026, não implementado)

Só planejamento. Nenhuma migração, código, configuração ou dado foi alterado.

**Regra da Meta** (documentação "Messaging limits", consultada em 12/12/2026):
- o limite conta destinatários únicos fora da janela de atendimento, numa janela móvel de 24 h;
- é calculado no nível do portfólio e compartilhado por todos os números dele;
- a cota atual aparece no WhatsApp Manager e no campo `whatsapp_business_manager_messaging_limit` da API de números.

**Mapa atual dos envios no Motor** (commit `7fe900c`):

| Caminho | Reserva | Aceite pela Meta | Registro | Passa pela cota hoje? |
|---|---|---|---|---|
| Primeiro contato | `claim_lote_disparo` (`status = processando`, `tentativas + 1`) | `processar-fila-disparo/handler.ts` (wamid) | `marcarEnviado` + `mensagens_inbox` (`campanha`) + webhook `registrar_status_whatsapp` | Só `limite_diario` da campanha |
| Follow-up | `claim_followups_cadencia` (`cadencia_reservado_em`) | mesmo handler | `registrar_followup_enviado` (`cadencia`) | **Não** (só `lote_por_minuto`) |
| Template avulso do CRM (`POST /templates/enviar`) | nenhuma | `api-crm-bridge/handler.ts` | `registrarSaida` (`crm`), só se houver lead | **Não, contorna as duas funções** |
| Texto do operador (`/responder`) e respostas da IA | nenhuma | `api-crm-bridge` e `webhook-whatsapp-meta` | `registrarSaida` (`operador`, `ia`) | Não precisa: só dentro da janela de 24 h, que a Meta não conta |
| Fora do Motor | — | número do CRM: follow-up por template do bot n8n (nó 17) e `notificar-reuniao-advogado` | CRM | Invisível ao Motor; conta para a cota se o número estiver no mesmo portfólio |

**Decisões propostas:**
- Tabela `portfolios_meta` com cota configurável e `organizacoes.portfolio_id`.
  - A cota começa **sem valor**, e sem cota nada é disparado (não há valor padrão).
  - Campos: `reserva_outros_numeros` (margem para o número do CRM), `cota_conferida_em` e `envios_suspensos_ate`.
- Livro `cota_envios_meta`, com status `reservado`, `aceito`, `incerto` e `liberado`.
  - O uso é o número de telefones distintos com status diferente de `liberado` nas últimas 24 h, contadas a partir de `coalesce(aceito_em, reservado_em)`.
  - Telefone já contado na janela custa zero.
- `pg_advisory_xact_lock` por portfólio, travado em ordem nas duas funções de reserva e na reserva avulsa.
  - As assinaturas das duas funções não mudam: `CREATE OR REPLACE` com cópia da 004 mais a cota.
  - **Se a 004 for reaplicada, reaplicar a 005 depois.**
- O que não cabe na cota fica pendente, sem gastar tentativa.
- Desfechos:
  - wamid: `aceito`;
  - erro com resposta da Meta, ou envio não tentado: `liberado`;
  - rede, 5xx ou reserva órfã: `incerto`, que continua contando.
- Rate limit da Meta também suspende o portfólio por um tempo, não só a campanha.
- `/templates/enviar` passa a reservar cota: 429 `cota_portfolio_esgotada`. Não cobra o lead cuja última mensagem chegou há menos de **23 h**. Essa é uma **margem interna** do Motor: a janela de atendimento da Meta é de 24 h, e a hora a menos evita que o envio caia fora dela.
- Follow-ups reservados antes dos primeiros contatos. Com 4 follow-ups por lead sem resposta, o ritmo sustentável é de cerca de `(cota − reserva) / 5` primeiros contatos por dia.

**Arquivos que mudariam:**
- Motor:
  - `supabase/migrations/005_cota_portfolio_meta.sql`;
  - `_shared/tipos.ts` e `_shared/repositorio-supabase.ts`;
  - `processar-fila-disparo/handler.ts`;
  - `api-crm-bridge/handler.ts` (`/templates/enviar` e `/resumo`) e `_shared/validacao.ts`;
  - painel `/admin` (`src/app/admin/*`, `src/lib/organizacoes.ts`);
  - `tests/helpers/repositorio-memoria.ts`, `tests/sql/migracao.test.ts`, `tests/fila-disparo.test.ts` e `tests/api-templates.test.ts`;
  - `README.md` e `CLAUDE.md`.
- CRM: tratamento do 429 na rota `/api/outbound/templates/enviar` e em `outbound.test.mjs`.

**Comprovação local:**
- Motor: `npm run typecheck`, `npm run lint`, `npm test` (PGlite) e `npm run check:functions`.
- CRM: `check_integration.py` numa cópia sem `.env.local`.
- Limite do PGlite: ele não abre duas transações concorrentes. A concorrência real entre workers precisa de um Postgres com duas conexões (Supabase local ou branch), que fica como etapa de homologação.

**Pontos a fechar no desenho antes de implementar:**

1. **Consumo dos outros números do mesmo portfólio.** O Motor só enxerga os próprios envios. O número do CRM (follow-up por template do bot n8n e `notificar-reuniao-advogado`) também consome a cota se estiver no mesmo portfólio, o que ainda não foi conferido.
   - **Opção A, mínima:** `reserva_outros_numeros` fixa, descontada da cota. Simples, mas depende de uma estimativa e não reage a picos.
   - **Opção B, contábil:** as funções do CRM que mandam template fora da janela passam a registrar cada destinatário no livro do Motor antes de enviar (endpoint autenticado do Motor, sem conteúdo nem dados extras). Assim a contagem passa a ser compartilhada de fato. Exige mudar o n8n e uma Edge do CRM, e define o comportamento quando o Motor estiver fora do ar.
   - **Rede de segurança em qualquer opção:** erro de limite da Meta, em qualquer número, suspende o portfólio.
   - **A decidir:** A, B, ou A agora com B depois. Também o valor da reserva, que depende do volume real do número do CRM.
2. **Reconciliação de reservas órfãs pelo envio específico.** Hoje `leads_outbound.wamid` guarda **só o wamid do primeiro contato**. O wamid de cada follow-up fica só em `mensagens_inbox`, e a recuperação de órfãs da `claim_lote_disparo` se apoia em `l.wamid is not null`. O livro não pode repetir esse atalho.
   - Cada linha de `cota_envios_meta` identifica o envio, e não só o lead: `tipo` (`primeiro_contato`, `followup` ou `avulso`), `lead_id`, `etapa` (do follow-up) e o próprio `wamid`, com índice único.
   - O worker conclui a linha pelo id da reserva, gravando o wamid que a Meta devolveu nessa chamada.
   - Órfã de primeiro contato: só vira `aceito` se o lead ganhou wamid depois da reserva.
   - Órfã de follow-up: só vira `aceito` se existir saída `cadencia` com o template daquela etapa, criada depois da reserva. Nunca pelo `leads_outbound.wamid`, que é o do primeiro contato.
   - Sem prova do envio específico, a linha vira `incerto` e continua contando até sair da janela.
   - Atualizações de status do webhook localizam a linha pelo wamid dela.
3. **Contagem preventiva do Motor x regra da Meta.** O número do Motor é uma **estimativa interna e conservadora**, não o uso medido pela Meta.
   - **Por que diverge da Meta:**
     - conta reservas e tentativas aceitas, e não entregas;
     - conta os `incertos`;
     - mede o tempo por `coalesce(aceito_em, reservado_em)`;
     - decide o que está dentro da janela de atendimento com a margem interna de 23 h;
     - não vê os outros números do portfólio, salvo na opção B.
   - **Consequência:** o Motor pode travar antes da Meta, nunca depois, desde que a cota configurada seja a conferida e a reserva cubra os outros números.
   - **Nos nomes e nas telas:** `uso_preventivo_24h` e "limite preventivo do Motor". Nunca "uso na Meta".
   - **Referência oficial:** o WhatsApp Manager (cota e qualidade) e os erros de limite devolvidos pela Meta.

**Decisões em aberto:**
- contar ou não os templates do CRM enviados dentro da janela de atendimento;
- duração da suspensão por rate limit;
- prioridade dos follow-ups sobre os primeiros contatos;
- valor de `reserva_outros_numeros` e escolha entre as opções A e B do ponto 1;
- confirmar a margem interna de 23 h.

A cota real continua **pendente de conferência no WhatsApp Manager**. A pendência 1 continua aberta e a campanha oficial continua bloqueada.

## Reconciliação do histórico do Motor (concluída em 12/12/2026)

### Resultado: reparo manual e validação em produção (12/12/2026)

- **Reparo:** `migration repair 003 004 --status applied --remote=xpnuasaurjbtjkmhjkfa`, rodado manualmente num terminal interativo, com a confirmação da CLI. Foi a única execução bem-sucedida e não foi repetida.
- **Validação do operador (somente leitura):** histórico com 001, 002, 003 e 004; defaults de `campanhas` e definições e permissões das duas funções de reserva iguais às de antes.
- **Conferência independente (somente leitura, `db query --read-only`, alvo "Motor de Disparos Multi-Tenant WhatsApp (xpnuasaurjbtjkmhjkfa) · production"):**

  | Item | Depois do reparo | Comparação com antes |
  |---|---|---|
  | Histórico | `001 motor_outbound_multitenant` (71 statements), `002 catalogo_cadencia_agente_ia` (41), `003 janela_disparo_padrao` (1), `004 fuso_brasilia_janela_disparo` (10) | Ganhou só as linhas 003 e 004 |
  | Defaults de `campanhas` | `07:00:00`, `22:00:00`, `{1,2,3,4,5,6,7}` | Iguais |
  | `claim_lote_disparo` e `claim_followups_cadencia` | MD5 de corpo, retorno e comentário, linguagem, SECURITY DEFINER, `search_path`, dono, ACL e número de sobrecargas | Comparação campo a campo: **idênticos** |

  Os statements de 003 e 004 só ficaram registrados no histórico, sem serem executados: o estado efetivo não mudou.

### Tentativa autorizada de 12/12/2026 (registro histórico: recusada pela CLI, sem alteração)

1. **Reconfirmação somente leitura**, imediatamente antes:
   - os arquivos `003` e `004` estavam sem alteração local no commit `7fe900c` (SHA-256 `337e5d8a…f9fd8cb` e `7297ca46…8c274d3`);
   - o alvo era "Motor de Disparos Multi-Tenant WhatsApp (xpnuasaurjbtjkmhjkfa) · production";
   - histórico com `001` e `002`, defaults da 003, e corpos, retornos, atributos, permissões e comentários iguais aos da 004 (os MD5 dos comentários batem com os textos do arquivo). Tudo igual à tabela de evidência abaixo.
2. **`migration repair 003 004 --status applied --remote=xpnuasaurjbtjkmhjkfa`, sem `--yes`:** a CLI apresentou o alvo correto e encerrou com `HostedMutationConsentRequiredError`: "Confirmation required: Mark 2 migrations as applied (target: project Motor de Disparos Multi-Tenant WhatsApp (xpnuasaurjbtjkmhjkfa) · production). This run can't ask because it is running in agent mode. Nothing was changed."
3. **Conferência somente leitura logo depois:** histórico, defaults e funções idênticos aos de antes da tentativa.
4. **Não foi feito:** usar `--yes`, forçar o prompt (`--agent no` com resposta automática) ou rodar `db push`, porque isso dispensaria a confirmação interativa exigida.

Encaminhamento da época: rodar o comando num terminal interativo, sem `--yes`, e depois fazer a validação somente leitura. Isso foi feito (ver "Resultado", acima).

### Evidência do diagnóstico, antes do reparo (consultas somente leitura, `supabase db query --read-only`, CLI 3.6.0)

| Item | Remoto (`xpnuasaurjbtjkmhjkfa`) | Local | Resultado |
|---|---|---|---|
| Projeto | A CLI identifica o alvo como "Motor de Disparos Multi-Tenant WhatsApp (xpnuasaurjbtjkmhjkfa) · production", com `transaction_read_only = on` | `supabase/.temp/linked-project.json` aponta para o mesmo ref | Projeto comprovado pelo ref explícito |
| Vínculo da CLI | `projects list` mostra `"linked": false` (falta `supabase/.temp/project-ref`) | — | **A CLI não reconhece o vínculo.** Por isso os comandos usam `--remote=xpnuasaurjbtjkmhjkfa` e não dependem do link |
| `supabase_migrations.schema_migrations` | `001 motor_outbound_multitenant` (71 statements) e `002 catalogo_cadencia_agente_ia` (41) | arquivos 001–004 | 003 e 004 fora do histórico |
| Defaults de `campanhas` | `horario_inicio '07:00:00'`, `horario_fim '22:00:00'`, `dias_semana '{1,2,3,4,5,6,7}'::integer[]` | 003 | Iguais |
| `claim_lote_disparo(p_limite integer)` | `md5(prosrc)` `935fb74fd074c4f7a88daba91bb55fa0` (3.455 caracteres); `md5` do retorno `071d7755b8f85e3496ea72dd441cf5e6`; plpgsql, SECURITY DEFINER, `search_path=""`, sem `America/Cuiaba`; 1 sobrecarga | corpo entre `$$` da 004 com o mesmo MD5, tamanho e retorno | Idêntica |
| `claim_followups_cadencia(p_limite integer)` | `md5(prosrc)` `e767f7acdfe70ffcddf2bcbc25c6cdf8` (3.162 caracteres); `md5` do retorno `0cb6b300c3bfa3f596178787bfd7de67`; mesmos atributos; 1 sobrecarga | idem | Idêntica |
| Permissões (as duas) | `{postgres=X/postgres,service_role=X/postgres}`: nada para PUBLIC, `anon` ou `authenticated`; dono `postgres` | `revoke` + `grant execute ... to service_role` da 004 | Iguais |
| Comentários (os dois) | Textos "004: reserva ..." | `comment on function` da 004 | Iguais |

As funções não foram chamadas. Só foram lidos `pg_proc`, `information_schema.columns` e o histórico.

### Roteiro preparado: conferência antes do reparo (registro histórico; na raiz do `Motor-Outbound-WhatsApp`)

```bash
S="npx --yes supabase@3.6.0"; R="--remote=xpnuasaurjbtjkmhjkfa"
$S projects list                       # o ref existe e se chama "Motor de Disparos Multi-Tenant WhatsApp"
ls supabase/migrations                 # 001, 002, 003_janela_disparo_padrao.sql, 004_fuso_brasilia_janela_disparo.sql
git status --short supabase/migrations # sem alterações locais nos arquivos
$S db query $R --read-only "select version, name from supabase_migrations.schema_migrations order by version"
#   esperado: só 001 e 002 (se 003 ou 004 já aparecerem, pare: alguém já reparou)
```

Em seguida, rode as duas consultas de comparação abaixo e confira os valores da tabela de evidência.

### Roteiro preparado: comando de reparo (registro histórico; já executado manualmente, não repetir)

```bash
npx --yes supabase@3.6.0 migration repair 003 004 --status applied --remote=xpnuasaurjbtjkmhjkfa
```

- Sem `--remote`, o `repair` age no banco **local**. Use sempre o ref explícito, com `=`.
- Não use `--yes`: a CLI pede confirmação antes de alterar um projeto hospedado.
- O `repair --status applied` só grava as linhas de 003 e 004 em `supabase_migrations.schema_migrations`. Ele **não** executa o SQL das migrações.
- Não rode `migration repair` para outras versões, `db push`, `db reset` nem os SQLs de migração.

### Roteiro preparado: validação depois do reparo (consultas reutilizáveis, somente leitura)

```bash
$S db query $R --read-only "select version, name from supabase_migrations.schema_migrations order by version"
#   esperado: 001, 002, 003 janela_disparo_padrao, 004 fuso_brasilia_janela_disparo
$S db query $R --read-only "select column_name, column_default from information_schema.columns where table_schema='public' and table_name='campanhas' and column_name in ('horario_inicio','horario_fim','dias_semana') order by column_name"
#   esperado: os mesmos defaults da tabela de evidência
$S db query $R --read-only "select p.proname, pg_get_function_identity_arguments(p.oid) as args, md5(pg_get_function_result(p.oid)) as md5_result, p.prosecdef, p.proconfig, p.proacl::text as acl, md5(p.prosrc) as md5_src, obj_description(p.oid,'pg_proc') as comentario from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('claim_lote_disparo','claim_followups_cadencia') order by p.proname"
#   esperado: os mesmos MD5, atributos, ACL e comentários da tabela de evidência
```

Se algum valor divergir, não tente corrigir pela CLI. Registre a divergência aqui e reavalie.

## Limpeza dos registros de teste (13/12/2026)

**Situação: concluída e validada em produção.** Pela CLI, com `--yes` depois de liberado pelo operador, foram executados em cada banco uma simulação (sempre com ROLLBACK) e a transação real. Os quatro retornos usaram REPEATABLE READ. As simulações deram `SIMULACAO_OK` e as execuções deram `LIMPEZA_OK`, com exatamente as contagens da tabela abaixo, nenhuma linha fora do escopo alterada e 0 nas tabelas sem item no inventário: cadastro, conversões, follow-ups, submissões, tarefas, checklists, notas internas, documentos, contratos, prazos, fila do Google, origens, atribuição pendente, erros, revisões e opt-outs.

**Reconferência somente leitura depois dos commits:**
- todo o escopo está zerado nas 16 tabelas da tabela abaixo;
- nenhuma memória de conversa ficou órfã;
- nenhuma reunião apagada entrou na fila do Google;
- no Motor, há 0 campanhas ativas e 0 leads pendentes ou em processamento.

Restam no CRM 3 fichas, 1 tarefa, 6 comentários, 0 checklists e 0 atendimentos receptivos, todos preservados (hash idêntico antes e depois). O Motor ficou sem campanhas e sem leads. A tabela de opt-outs continua igual (0 linhas antes e depois).

Primeira tentativa (registro): a CLI em modo agente recusou a escrita sem `--yes` ("Nothing was changed"). A primeira tentativa com `--yes` foi bloqueada pela permissão do agente até a liberação do operador.

### Escopo autorizado e removido (só contagens)

| Banco | Tabela | Linhas |
|---|---|---|
| CRM | `fichas_clientes` | 4 (identidade conferida por hash, sem imprimir os dados) |
| CRM | `crm_atribuicao_leads` | 3 |
| CRM | `crm_kanban_comentarios` | 1 (0 tarefas e 0 checklists vinculados) |
| CRM | `agenda_advogados` | 2 |
| CRM | `crm_notificacoes_reuniao` | 2 |
| CRM | `crm_outbound_agendamentos` | 1 |
| CRM | `crm_outbound_leads` | 2 |
| CRM | `crm_outbound_mensagens` | 12 |
| CRM | `dfu_atendimentos` | 2 |
| CRM | `conversas_memoria` | 2 |
| CRM | `dfu_mensagens` | 18 |
| CRM | `dfu_outbox` | 9 |
| CRM | `crm_outbound_campanhas` | 1 |
| Motor | `campanhas` | 1 (a campanha de teste de agendamento) |
| Motor | `leads_outbound` | 1 |
| Motor | `mensagens_inbox` | 8 |

### Reconferência somente leitura em produção (13/12/2026): sem divergência

**CRM:**
- Fora do inventário, nenhum filho das 4 fichas: cadastro, conversões, follow-ups, submissões, tarefas, checklists, documentos, contratos, prazos e anexos no Storage.
- As 2 reuniões estão `confirmado`, sem evento Google, sem conta Google ativa e sem item na fila do Google. Os 2 avisos estão `enviado`.
- Os 2 atendimentos não têm processamento em andamento nem horários vigentes, e o telefone de cada um não aparece em outra ficha.
  - Um deles tem mensagem não processada, mas está `agendado` e por isso não é elegível para a recuperação de pendentes do n8n.
  - O outro está em andamento, sem mensagem pendente.
- No outbox, 8 itens estão `ENVIADO` e 1 está `AMBIGUO`, tentado há cerca de 76 h e sem envio associado. Nenhum está `PENDENTE`.
- Um dos `crm_outbound_leads` aponta para um lead do Motor que já não existe. Não há vínculo compartilhado.

**Motor:**
- A campanha está `ativa`, mas tem só o lead autorizado. Esse lead está respondido, com a cadência encerrada por resposta e sem reserva de envio ou de cadência.
- As 8 mensagens são todas as da campanha e do lead.
- Nenhum opt-out está ligado ao lead.
- FKs: `leads_outbound` e `mensagens_inbox` caem em cascata a partir da campanha. O gatilho de contadores só atualiza a própria campanha.

### Scripts

Ficam fora do repositório, no scratchpad temporário da sessão, e precisam ser regenerados se esse arquivo for limpo. São um por banco, cada um num bloco único em REPEATABLE READ. A execução segue estes passos:
1. bloqueia os registros-pai (`FOR UPDATE`);
2. reconfere tudo o que está acima;
3. guarda dentro da transação as chaves do receptivo, que nunca são impressas;
4. fotografa as tabelas afetadas, cascatas e tabelas sem FK (total, linhas do escopo e hash das demais linhas);
5. apaga na ordem das FKs, conferindo a contagem exata de cada DELETE;
6. fotografa de novo e exige:
   - escopo zerado;
   - total igual ao de antes menos o autorizado;
   - todas as demais linhas idênticas: fichas, cards, tarefas, comentários, checklists, atendimentos, opt-outs, documentos e fila do Google.

Qualquer divergência desfaz tudo e devolve só o motivo, sem dados. O modo simulação sempre termina em ROLLBACK.

### Testes locais dos scripts (PGlite, dados sintéticos, schema e migrações reais)

| Cenário | CRM | Motor |
|---|---|---|
| Simulação: nada muda | OK | OK |
| Dependência fora do inventário (checklist na ficha / outro lead na campanha) interrompe | OK | OK |
| Trabalho em andamento (aviso pendente / follow-up reservado) interrompe | OK | OK |
| Execução remove exatamente o escopo e preserva o "cliente real" sintético | OK | OK |

Esses testes pegaram e corrigiram um erro do script: nas tabelas sem chave de escopo, a montagem do filtro gerava SQL inválido.

### Simulações locais dos fluxos (13/12/2026, sem rede, integrações simuladas)

| Suíte | Resultado |
|---|---|
| Motor `npm test` (vitest, inclui os testes SQL em PGlite) | 13 arquivos, 211/211 |
| CRM, teste de RLS (`04-banco-dados/tests`) | 582/582 |
| CRM, `check_integration.py` numa cópia sem `.env*` | APROVADO, 162 testes Edge/CSV, 582/582 RLS |

**Cobertura por fluxo:**
- **Fila:** reserva da fila de disparo, limites, janela e blacklist no Motor (`fila-disparo`, `janela-disparo` e SQL); fila do CRM (ordenação e filas do RLS).
- **Atendimento:** compatibilidade com o bot DFU V2 e o fluxo do n8n como `service_role` (RLS 8d); ligação do atendimento à ficha do formulário; webhooks do Motor.
- **Kanban:** RLS 8m e 8n (mover card, checklist, histórico, isolamento, escrita só por quem edita) e `kanban.test.mjs`.
- **Agendamento:** RLS 8q (reunião marcada pela IA, com agenda, aviso e fila do Google), `outbound-agenda.test.ts` e `agenda-crm.test.ts` do Motor.
- **Conflito de horário:** horário ocupado ou fora da grade (RLS 8h e 8q; resposta 409 da agenda).
- **Bloqueio de duplicidade:** reunião idempotente (`duplicado`/200), reenvio do Motor sem ficha nem mensagem duplicada, aviso com chave única.
- **Confirmação no horário de Brasília:** `outbound-agenda` (saída `-03:00` e "horário de Brasília"), `agenda-brasilia.test.mjs` (aparelho em Cuiabá) e janela de disparo do Motor.
- **Notificação ao advogado:** RLS 8h (worker, remarcação, reenvio, sem aviso para ficha sem responsável), aviso com empresa/tipo e token mínimo.

**Sem cobertura:** ponta a ponta real com n8n, Meta (entrega de template e janela de 24 h), Google Calendar (zero contas ativas) e Edge Functions no runtime Deno publicado. Também sem cobertura: o cron real de recuperação de pendentes e a entrega real do aviso no WhatsApp do advogado. O build Next não foi executado, porque nenhum código mudou.

## Conferência local de 12/12/2026

Feita só nos arquivos locais, sem acesso a Supabase, Vercel, Meta ou GitHub e sem `git fetch`.

| Item | Resultado |
|---|---|
| Commit do CRM | `8827d4b` = `origin/main` na referência local. Branch local `feat/aviso-reuniao-ia-whatsapp`, no mesmo commit. |
| Commit do Motor | `47c93da` = `origin/main` na referência local. Branch local `feat/claudia-confirmacao-whatsapp`, no mesmo commit. |
| Migrações 003 e 004 do Motor | Os arquivos existem em `supabase/migrations/`. A aplicação em produção e o registro de migrações não foram conferidos. |
| Edge Functions | As pastas `outbound-agenda` e `notificar-reuniao-advogado` (CRM) e `webhook-whatsapp-meta` (Motor) existem. O deploy não foi conferido. |
| Hash do `reuniao-modal.tsx` | Renovação da v26 registrada em `check_integration.py`. O aviso à equipe do bot não foi conferido. |
| Lotes `Lote_1_OutNov_Top250_Tier1.csv`, `Lote_2_OutNov_Top1000_Tier2.csv` e `Lote_3_OutNov_Restante.csv` | **Não encontrados** nesta máquina (busca só pelo nome nos dois repositórios e na pasta do usuário, até 7 níveis, sem `AppData`). A disponibilidade local não foi confirmada. |
| Fixture `Teste_Victor_1Lead.csv` | Existe na pasta Downloads do usuário, fora dos repositórios. O arquivo não foi aberto. |
| Testes, build da Vercel, fila e deploys | Não executados nem conferidos nesta conferência. Os números do retrato abaixo são os reportados na publicação. |

## Histórico (retratos datados)

### 12/12/2026 — Publicação do fuso de Brasília e do agendamento pela Cláudia

Retrato reportado na publicação (horário de Brasília):

- **Fuso:** o oficial de todo o CRM e do Motor passa a ser Brasília (`America/Sao_Paulo`): agenda, mensagens, notificações, campanhas e follow-ups. A janela padrão de disparo é de segunda a domingo, das 07:00 às 22:00, com 22:00 fora da janela (último lote até 21:59). Os instantes dos agendamentos existentes foram preservados.
- **Agendamento pela Cláudia:**
  - agenda com a disponibilidade real do CRM e informa o horário de Brasília;
  - no horário combinado, o próprio advogado chama o cliente pelo WhatsApp, possivelmente de outro número, sem link de reunião;
  - o CRM registra o agendamento, atualiza o card e orienta o advogado a iniciar o contato;
  - a resposta informativa depois do agendamento não cria uma nova reunião.
- **Commits na `main`:** Motor `47c93da` e CRM `8827d4b`. O build de produção do CRM na Vercel estava Ready.
- **Banco do Motor (`xpnuasaurjbtjkmhjkfa`):** migração 004 aplicada. As funções de reserva de primeiros contatos e de follow-ups passaram a usar Brasília.
- **Edge Functions publicadas:** `outbound-agenda` e `notificar-reuniao-advogado` no CRM (`sboqdoxodhnroxffjdah`); `webhook-whatsapp-meta` no Motor (`xpnuasaurjbtjkmhjkfa`).
- **Validações:**
  - Motor: 170 testes de aplicação e 41 testes SQL;
  - CRM: 162 testes, `check_integration.py` aprovado e 582/582 verificações de RLS;
  - os limites de 07:00 e 22:00 e o fluxo de agendamento foram testados sem disparos reais.
- **Fila:** na checagem da publicação havia uma campanha ativa com um lead que já tinha respondido, sem pendentes, reservas ou follow-ups programados. Depois do deploy, zero envios e zero reservas. O lote oficial não foi importado nem disparado.
- **Lotes higienizados reportados:** `Lote_1_OutNov_Top250_Tier1.csv`, `Lote_2_OutNov_Top1000_Tier2.csv` e `Lote_3_OutNov_Restante.csv`. A higienização não comprova autorização para contato.

## Registro de entregas

| Data | Repositório | Entrega | Situação |
|---|---|---|---|
| 12/12/2026 | CRM e Motor | Publicação do fuso de Brasília e do agendamento pela Cláudia (CRM `8827d4b`, Motor `47c93da`) | Publicado; campanha oficial bloqueada pelas pendências |
| 12/12/2026 | CRM e Motor | Criação deste `STATUS.md` e revisão dos `CLAUDE.md` dos dois repositórios (só documentação) | Commitado: CRM `86bf4af` (`feat/aviso-reuniao-ia-whatsapp`), Motor `7fe900c` (`feat/claudia-confirmacao-whatsapp`). As branches remotas de mesmo nome contêm os commits (referência local, sem `git fetch`); não estão na `main` |
| 12/12/2026 | Motor (e CRM) | Diagnóstico somente leitura e preparação da reconciliação do histórico 003/004 do Motor. Conferência da v25, da grade e das contas Google no CRM (só estrutura e contagens). `CLAUDE.md` do CRM com a v25; `CLAUDE.md` do Motor com a descrição correta da 003 | Documentação local, sem commit. Reparo remoto **não executado**, aguardando autorização |
| 12/12/2026 | Motor | Reparo do histórico 003/004 autorizado. Reconfirmação somente leitura sem divergência. Tentativa sem `--yes` recusada pela CLI em modo agente ("Nothing was changed"), com estado conferido idêntico depois | **Não executado.** Falta rodar num terminal interativo e fazer a validação posterior |
| 12/12/2026 | Motor | Reparo do histórico 003/004 feito manualmente num terminal interativo (`xpnuasaurjbtjkmhjkfa`). Validação somente leitura do operador e conferência independente: histórico 001–004; defaults, definições e permissões das funções inalterados | **Concluído e validado em produção.** Pendência 3 fechada; campanha oficial continua bloqueada. `STATUS.md` atualizado localmente, sem commit |
| 12/12/2026 | Motor | Plano técnico da pendência 1 (cota compartilhada do portfólio Meta): inspeção do código e dos testes, mapa de envios, regra da Meta, desenho da migração 005, arquivos e testes | **Só preparado.** Nada implementado nem aplicado; pendência 1 aberta; campanha oficial bloqueada. Documentação commitada localmente (sem push), com os três pontos a fechar no desenho: outros números do portfólio, órfãs por envio específico, contagem preventiva x regra da Meta |
| 13/12/2026 | CRM e Motor | Limpeza autorizada dos registros de teste (pendência 6): reconferência somente leitura sem divergência, scripts transacionais por banco testados localmente (4 cenários cada) e simulações locais dos fluxos (Motor 211/211, RLS 582/582, `check_integration.py` aprovado) | **Concluída e validada em produção** (simulação e execução por banco, `LIMPEZA_OK`, reconferência somente leitura com escopo zerado). Pendência 6 fechada. Campanha oficial continua bloqueada (pendências 1, 2, 4 e 5). `STATUS.md` atualizado localmente, sem commit |
| 13/12/2026 | CRM e Motor | Suspensão temporária da prospecção ativa: aba fora do menu e com aviso, rotas do CRM e do Motor com 423, fila sem reservas (migração 005), controles independentes de aba, operações e envios, procedimento de reabertura em duas etapas. Testes: Motor 238/238 + typecheck/lint/deno check; CRM 11/11 novos, tsc/lint/build e `check_integration.py` aprovado (173 + 582/582) | **Publicado e validado em produção**: Motor `0caed57` (`main`; 005 aplicada; `processar-fila-disparo` v7 e `api-crm-bridge` v10), CRM `132b069` (`main`; Vercel Ready às 19:25). Aba e envios suspensos; nenhuma reativação executada |
| 14/12/2026 | CRM e Motor | Reabertura completa da prospecção, por autorização expressa do Davi: aba em `somente_leitura` (redeploy, validação com o Motor bloqueado), reconferência da fila e liberação de operações e envios numa transação com bloqueio (1 linha), aba `liberada` (redeploy), 4 ciclos do cron com 0 reservas e 0 envios | **Publicado e validado em produção**: CRM `132b069` (Vercel Ready às 17:13, aba `liberada`), Motor `controle_prospeccao` `true`/`true` às 17:10:56 (sem deploy, sem schema). Nenhum lote, campanha ou envio. Pendente: conferência da tela com sessão autorizada. Campanha oficial continua bloqueada (pendências 1, 2, 4 e 5). `STATUS.md` atualizado localmente, sem commit |
