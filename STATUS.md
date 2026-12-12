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
- A **primeira campanha oficial NÃO está liberada.** A implantação concluída não autoriza importar nem disparar o lote oficial enquanto as pendências 1, 2 e 6 estiverem abertas. As pendências 3, 4 e 5 também precisam ser resolvidas ou aceitas de forma explícita.
- Fila do Motor na última checagem (12/12/2026, pós-deploy): zero envios e zero reservas. Uma campanha ativa com um único lead, que já tinha respondido, sem pendentes nem follow-ups programados.

## Pendências abertas antes da primeira campanha oficial

1. **Limite global de destinatários.** Hoje o `limite_diario` do Motor é por campanha e conta só o primeiro contato. Falta planejar e validar um controle compartilhado entre campanhas e cadências (primeiro contato + follow-ups) que respeite a cota efetiva do portfólio Meta numa janela móvel de 24 horas. A cota deve ser conferida na Meta, nunca deduzida do nome dos CSVs ("Top250", "Top1000", "Tier1/Tier2").
2. **Origem, autorização e conformidade.** O opt-out já existe. Falta registrar a origem dos contatos, a evidência de autorização para contato pelo WhatsApp e a base legal aplicável. Aguarda a validação do advogado responsável sobre o fluxo e a elegibilidade do lote (OAB, Provimento 205/2021, e LGPD). Lote higienizado não significa contato autorizado.
3. **Histórico de migrações do Motor.** As migrações `003_janela_disparo_padrao.sql` e `004_fuso_brasilia_janela_disparo.sql` foram reportadas como aplicadas em produção, mas fora do registro de migrações do Supabase. Antes de propor o reparo do histórico, conferir os arquivos e o estado efetivo do banco (definição atual de `claim_lote_disparo` e `claim_followups_cadencia`). Não reaplicar 001, 002 ou 003 depois da 004: elas trazem as funções antigas, no horário de Cuiabá.
4. **Google Calendar, n8n e grade.** O teste simulado cobriu só a criação da fila `agenda_google_fila`. Falta validar:
   - o worker externo do n8n e a sincronização real de ponta a ponta;
   - quais advogados ativos estão com `agenda_google_contas.ativo`;
   - se a grade de `disponibilidade_advogados` corresponde ao atendimento pretendido, incluindo os horários de fim de semana de Caio Pereira Melo.
5. **Arquivo protegido.** O hash de `03-crm-frontend/src/components/agenda/reuniao-modal.tsx` foi renovado em `01-agentes-ia/tests/check_integration.py` na v26 (11/12/2026). Falta confirmar se a equipe do bot foi avisada.
6. **Registros de teste.** Antes de importar o primeiro lote, verificar nos dois Supabases se ainda existem os registros do teste do Victor (fixture local `Teste_Victor_1Lead.csv`). Se existirem, identificar os registros exatos e pedir aprovação específica para a limpeza. O telefone desse teste não deve ser escrito neste arquivo nem nos CLAUDE.md.

Pendência documental (não bloqueia a campanha): a migração `20261211_v25_aviso_reuniao_ia_whatsapp.sql` existe e está na lista `MIGRACOES` do teste de RLS, mas não aparece na ordem de aplicação do `CLAUDE.md`.

## Próximos passos

1. Fechar a pendência 2 com o advogado responsável. Isso define se e como o lote pode ser usado.
2. Conferir a cota real do número na Meta e desenhar o limite global (pendência 1), com teste no Motor antes de qualquer disparo.
3. Conferir o estado do banco do Motor e propor, sem executar, o reparo do histórico de migrações (pendência 3).
4. Validar o Google Calendar pelo n8n e revisar a grade com cada advogado (pendência 4).
5. Confirmar o aviso à equipe do bot (pendência 5).
6. Verificar e, com aprovação, limpar os registros do teste do Victor (pendência 6).
7. Só então planejar a importação do lote oficial: uma campanha, volume dentro da cota conferida e acompanhamento da fila.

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
| 12/12/2026 | CRM e Motor | Criação deste `STATUS.md` e revisão dos `CLAUDE.md` dos dois repositórios (só documentação) | Alterações locais, sem commit |
