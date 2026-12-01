---
name: security-audit
description: Auditoria de segurança ofensiva e defensiva (AppSec) para Next.js, Supabase (PostgreSQL/RLS/RPC), Edge Functions (Deno) e integrações externas (WhatsApp/Meta, Google Calendar, DataJud/Receita). Use sob demanda ao criar novos módulos, endpoints, webhooks, migrações SQL ou antes de releases para produção.
---

# Auditoria de Segurança e Blindagem (Stack Jurídica / LGPD)

Execute esta auditoria em **duas camadas**: primeiro respeitando as invariantes específicas do projeto definidas em `CLAUDE.md` e `check_integration.py`, e depois aplicando o checklist de AppSec abaixo.

## 1. Hierarquia e Invariantes do Projeto (Prioridade Máxima)
Antes de qualquer sugestão ou correção, verifique se o código preserva:
- **Integridade de arquivos críticos:** Nenhum dos 8 arquivos protegidos por hash no `check_integration.py` pode ser modificado sem autorização explícita.
- **Privilégio mínimo no banco:** Tabelas críticas (como `fichas_clientes`) não aceitam `INSERT`/`DELETE` direto de `authenticated` ou `anon`; entradas do CRM ocorrem apenas por RPCs validadas (ex.: `crm_ficha_criar_manual`) ou `service_role` no backend/bot.
- **Isolamento de ambientes e perfis:** Contas `is_dev` ou equivalente (no banco, o cargo `desenvolvedor`) permanecem 100% isoladas nos dois sentidos; estagiários, advogados, sócios e `anon` respeitam rigorosamente o RLS por carteira/cargo.
- **Compatibilidade com o bot (`DFU V2`):** RPCs `dfu_*`, tabelas internas (`conversas_memoria`, `dfu_erros`, `dfu_origens`, `dfu_revisoes`) e funções de gatilho bloqueadas na v10 permanecem intactas e restritas à `service_role`.
- **Zero `service_role` no frontend:** Nunca exponha ou mencione `service_role` em código ou comentários do CRM.

## 2. Checklist de AppSec por Camada

### A. Banco de Dados, RLS e RPCs (PostgreSQL / Supabase)
- **RLS ativo e forçado:** Toda tabela nova ou view deve respeitar `SECURITY INVOKER` / RLS do usuário consultante; views nunca devem vazar dados com privilégios de `postgres` sem filtro.
- **Sequences e funções:** Revogue privilégios padrão (`GRANT ALL` para `anon`/`authenticated`) em sequences, schemas e funções `SECURITY DEFINER`. Defina `SET search_path = ''` em toda função `SECURITY DEFINER`, com todos os objetos qualificados (`public.x`); é a regra mais restritiva do projeto e não deve ser trocada por `public`.
- **Validação server-side em RPCs:** Nunca confie em campos calculados enviados pelo navegador (`criado_por`, `origem_cadastro`, prioridade, status, timestamps). Valide tamanho, formato, caracteres e rate limit dentro da própria RPC.
- **Prevenção de IDOR / Enumeração:** Consultas e verificações de duplicidade não devem revelar a existência de registros pertencentes a outros advogados/carteiras.

### B. Edge Functions, Webhooks e Chamadas Externas (Deno)
- **Autenticação antes de rate limit por IP:** Em webhooks (`meta-webhook`, `google-calendar-webhook`), valide sempre assinatura HMAC / token / JWT **antes** de contabilizar falha por IP, evitando ataque de negação de serviço (DoS) por forja de cabeçalhos.
- **Extração confiável de IP e limites de payload:** Priorize cabeçalhos de borda confiáveis (`cf-connecting-ip`, `x-real-ip`), limite o tamanho máximo de estruturas em memória e recuse payloads excessivos (`413`) antes de ler o corpo inteiro.
- **Anti-SSRF e bloqueio de redirects:** Toda chamada `fetch` externa deve validar o host contra allowlist fixa, usar `redirect: "error"` (ou validar cada salto manualmente sem repassar tokens para fora dos hosts autorizados) e definir timeout inteiro (`Math.round`) compatível com o limite da função.
- **CORS restrito:** Valide `Origin` contra `CRM_ORIGENS`, sem wildcard (`*`) em endpoints autenticados.

### C. Frontend (Next.js) e Privacidade (LGPD)
- **Prevenção de XSS e CSV Injection:** Sanitize entradas e neutralize fórmulas (`=`, `+`, `-`, `@`, `\t`, `\r`) em qualquer exportação CSV/planilha.
- **Proteção de PII / Dados Sensíveis:** Bloqueie coleta ou armazenamento indevido de CPF/CNPJ/dados pessoais em campos livres quando não exigidos, e exclua MEI/empresário individual nas etapas de prospecção onde o CNPJ expõe CPF do titular.
- **Logs e mensagens de erro:** Nunca retorne stack traces, SQL errors, tokens ou dados pessoais em respostas HTTP ou logs de erro; registre apenas códigos/categorias técnicas.

## 3. Protocolo de Execução e Memória
Ao executar esta skill:
1. Audite os arquivos alterados ou o módulo alvo apontando cada achado com **Severidade (Crítica, Alta, Média, Baixa)**, **Arquivo/Linha**, **Vetor de Ataque** e **Correção**.
2. Rode os testes e builds **em sequência** (nunca em paralelo para não esgotar paginação do sistema):
   - Testes de RLS (`--liftoff-only --single-threaded`, sem limitar heap se o PGlite exigir);
   - Testes unitários de Edge Functions e CSV;
   - `npx tsc --noEmit`, `npm run lint` e `npm run build` com `NODE_OPTIONS="--max-old-space-size=640 --max-semi-space-size=2"`;
   - `check_integration.py` (lembrando que a presença de `.env.local` na pasta de trabalho falha apenas a asserção final esperada).
3. Não execute `git commit` automaticamente ao final da auditoria, salvo se explicitamente solicitado.
