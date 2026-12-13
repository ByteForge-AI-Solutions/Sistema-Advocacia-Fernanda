# STATUS — estado operacional do CRM e do Motor Outbound

Fonte única do estado operacional dos dois repositórios do escritório Dias & Fernandes Advogados:

- **CRM:** `Sistema-Advocacia-Fernanda` (este repositório). Supabase `sboqdoxodhnroxffjdah`, front na Vercel.
- **Motor Outbound:** `Motor-Outbound-WhatsApp`. Supabase `xpnuasaurjbtjkmhjkfa`.

Como usar:

- Leia este arquivo antes de qualquer tarefa operacional (deploy, migração, campanha, importação, limpeza de dados).
- Ao concluir cada entrega, nos dois repositórios, atualize **Situação atual**, **Pendências** e **Próximos passos** e acrescente uma linha no **Registro de entregas**. O Motor não tem STATUS próprio.
- Números, commits e situação da fila são **evidência datada** (horário de Brasília). Não substitua um dado mais recente por um mais antigo; o que não foi conferido continua pendente.
- Nunca registre aqui telefone, CPF/CNPJ, nome de lead, relato de cliente, token, chave ou conteúdo de `.env`.

## Situação atual (12/12/2026)

- A implantação do fuso de Brasília e do agendamento pela Cláudia está **publicada** nos dois repositórios (retrato abaixo).
- A **primeira campanha oficial NÃO está liberada.** A implantação concluída não autoriza importar nem disparar o lote oficial enquanto as pendências 1, 2 e 6 estiverem abertas. As pendências 4 e 5 também precisam ser resolvidas ou aceitas de forma explícita. A pendência 3 foi concluída em 12/12/2026.
- Fila do Motor na última checagem (12/12/2026, pós-deploy): zero envios e zero reservas. Uma campanha ativa com um único lead, que já tinha respondido, sem pendentes nem follow-ups programados.
- **Banco do Motor:** estado efetivo e histórico remoto reconciliados. Em 12/12/2026, o reparo foi feito manualmente num terminal interativo, e o histórico agora registra 001, 002, 003 e 004. A validação posterior, somente leitura, confirmou que defaults e funções não mudaram (seção "Reconciliação do histórico do Motor").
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
6. **Registros de teste: resíduos aguardando aprovação.** A auditoria de 12/12/2026 encontrou resíduos do teste do Victor (fixture local `Teste_Victor_1Lead.csv`) que ainda precisam de limpeza. Eles não foram reconferidos nesta entrega, porque isso exigiria ler dados identificáveis.
   - Antes de importar o primeiro lote, listar os registros exatos nos dois Supabases e pedir aprovação específica para a limpeza.
   - Nomes, telefones e identificadores desses registros não entram neste arquivo nem nos CLAUDE.md.

## Próximos passos

1. Fechar a pendência 2 com o advogado responsável. Isso define se e como o lote pode ser usado.
2. Pendência 1, nesta ordem:
   1. conferir no WhatsApp Manager a cota do portfólio e se o número do CRM pertence a ele;
   2. aprovar as decisões em aberto do plano;
   3. implementar a migração `005` e o código no Motor, com os testes locais listados;
   4. só com autorização específica, aplicar em produção e configurar a cota conferida.
3. Definir a grade de cada advogado e as contas do Google Calendar, e validar o worker do n8n (pendência 4).
4. Confirmar o aviso à equipe do bot (pendência 5).
5. Listar os resíduos do teste do Victor e, com aprovação específica, limpá-los (pendência 6).
6. Só então planejar a importação do lote oficial: uma campanha, volume dentro da cota conferida e acompanhamento da fila.

A pendência 3 (histórico do Motor) foi concluída em 12/12/2026 e saiu desta lista. A primeira campanha oficial continua bloqueada pelas pendências 1, 2, 4, 5 e 6.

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
