#!/usr/bin/env python3
"""Smoke tests ESTÁTICOS para bot v2.1; não acessa credenciais/rede.
Execute na raiz: python 01-agentes-ia/tests/check_integration.py
"""
from __future__ import annotations
import hashlib, json, pathlib, re, shutil, subprocess

ROOT=pathlib.Path(__file__).resolve().parents[2]
FLOW=ROOT/'01-agentes-ia/n8n/DFU_BOT_UNICO_CRM.json'
IMPORTER=ROOT/'01-agentes-ia/n8n/DFU_IMPORTADOR_CSV_OPCIONAL.json'
SQL=ROOT/'04-banco-dados/migrations/20261118_bot_unificado.sql'
EDGE=ROOT/'02-backend-integracao/supabase/functions/meta-webhook/index.ts'
CLI=ROOT/'03-crm-frontend'
js_count=0

for path in (FLOW,IMPORTER):
    wf=json.loads(path.read_text(encoding='utf-8'))
    nodes=wf['nodes']; names={n['name'] for n in nodes}
    assert len(names)==len(nodes), f'nomes duplicados em {path}'
    assert wf.get('active') is False, f'não entregar workflow ativo: {path}'
    assert all(n.get('id') and n.get('type') and n.get('position') for n in nodes)
    for src,ports in wf['connections'].items():
        assert src in names, f'origem não encontrada {src}'
        for destination in [e['node'] for edges in ports.values() for output in edges for e in output]:
            assert destination in names, f'alvo não encontrado {destination}'
    for n in nodes:
        if n['type']=='n8n-nodes-base.code':
            js_count+=1
            assert 'jsCode' in n['parameters']
            if shutil.which('node'):
                r=subprocess.run(['node','--input-type=module','--check','-'],input='async function __n8n_check__() {\n'+n['parameters']['jsCode']+'\n}\n',capture_output=True,text=True)
                assert r.returncode==0, f'JS inválido: {n["name"]}: {r.stderr[:300]}'

main=json.loads(FLOW.read_text(encoding='utf-8'))
ns={n['name']:n for n in main['nodes']}
assert len(ns)==27
assert all(name in ns for name in (
    '01 | Sinal interno da Edge (Meta persistida)',
    '04c | Contexto atualizado', '04d | Contexto disponível?',
    '15 | Portão de compliance e modo teste',
    '15a | Modo teste e compliance autorizados?',
    '15b | Revalidar opt-out no banco', '16 | Envio autorizado?',
    '21 | Recuperação de mensagens pendentes', '22 | Claim das pendências',
    '23 | Normalizar pendências'
))
con=main['connections']
def leads(a,b):
    return any(e['node']==b for edges in con[a].values() for output in edges for e in output)
assert leads('15 | Portão de compliance e modo teste','15a | Modo teste e compliance autorizados?')
assert leads('15a | Modo teste e compliance autorizados?','15b | Revalidar opt-out no banco')
assert leads('15a | Modo teste e compliance autorizados?','20 | Marcar envio bloqueado')
assert leads('15b | Revalidar opt-out no banco','16 | Envio autorizado?')
assert leads('04c | Contexto atualizado','04d | Contexto disponível?')
assert leads('21 | Recuperação de mensagens pendentes','22 | Claim das pendências')
assert leads('01 | Sinal interno da Edge (Meta persistida)','01b | Preparar sinal de atendimento')
assert 'COMPLIANCE_APROVADO' in ns['15 | Portão de compliance e modo teste']['parameters']['jsCode']
assert 'MODO_TESTE' in ns['15 | Portão de compliance e modo teste']['parameters']['jsCode']
assert ns['16 | Envio autorizado?']['parameters']['conditions']['conditions'][0]['leftValue']=='={{ $json.permitir === true }}'
assert 'dfu_recuperar_pendentes' in ns['22 | Claim das pendências']['parameters']['url']

s=SQL.read_text(encoding='utf-8')
assert s.startswith('-- Dias & Fernandes')
assert re.search(r'BEGIN\s*;',s)
assert s.rstrip().endswith('COMMIT;')
assert s.count('$$') % 2 == 0
for name in ('dfu_receber','dfu_contexto','dfu_recuperar_pendentes','dfu_ofertar','dfu_criar_ficha',
             'dfu_confirmar','dfu_aplicar_ia','dfu_retirar_saida','dfu_marcar_saida',
             'dfu_verificar_saida','dfu_gerar_followups','dfu_assumir_atendimento'):
    assert f'CREATE OR REPLACE FUNCTION public.{name}(' in s, name
assert 'pg_advisory_xact_lock' in s and 'FOR UPDATE SKIP LOCKED' in s
assert "status='AMBIGUO'" in s
assert 'ultima_msg_processada_id' in s and 'tentativas_ia' in s
assert "v_area:=coalesce(a.area,'civil')" not in s
assert 'public.pode_acessar_ficha' in s and 'CREATE OR REPLACE FUNCTION public.pode_acessar_ficha' not in s
assert 'CREATE OR REPLACE FUNCTION public.advogado_atual_id' not in s
assert 'CREATE OR REPLACE FUNCTION public.agenda_valida_ficha' not in s
assert 'DROP TABLE' not in s.upper()
assert 'v2.1' in s.lower()
assert 'NUNCA execute schema.sql inteiro' in s
assert "IF TG_OP = 'UPDATE' THEN" in s and "OLD.status IN ('agendado','confirmado')" in s
assert 'NEW.data_hora_fim IS NOT DISTINCT FROM OLD.data_hora_fim' in s
assert 'CREATE TABLE IF NOT EXISTS public.dfu_atendimentos' in s
preflight=(ROOT/'04-banco-dados/migrations/00_diagnostico_preinstalacao.sql').read_text(encoding='utf-8')
assert all(t not in preflight.upper() for t in ('UPDATE ', 'DELETE FROM', 'DROP TABLE', 'ALTER TABLE', 'INSERT INTO'))
assert 'ativos_sem_fim' in preflight and 'reuniao_a' in preflight and 'qtd_linhas' in preflight
patch=(ROOT/'04-banco-dados/migrations/20261118_v2_1_correcao_agenda_se_v2_ja_instalado.sql').read_text(encoding='utf-8')
assert 'CREATE OR REPLACE FUNCTION public.dfu_proteger_agenda()' in patch
assert 'DROP TRIGGER' not in patch and 'CREATE TABLE' not in patch

edge=EDGE.read_text(encoding='utf-8')
assert 'X-DFU-Internal-Secret' in edge
assert 'X-Hub-Signature-256'.lower() in edge.lower()
assert 'crypto.subtle.sign("HMAC"' in edge
assert 'dfu_receber' in edge
assert edge.index('const state = await persist(parsed)') < edge.index('await wakeN8n(parsed.p_telefone)')
assert edge.index('const state = await persist(parsed)') < edge.index('return new Response("EVENT_RECEIVED"')

# Hash SHA256 dos arquivos sensíveis: tomados da última versão enviada do CRM.
# v4 (cargo 'socio', 2026-11-18): advogados.ts, agenda.ts, fichas.ts, reuniao-modal.tsx e
# app/painel/page.tsx foram atualizados de propósito; hashes renovados abaixo.
# v5 (leads e pós-venda, 2026-11-18): fichas.ts ganhou os campos de lead, o fallback sem a
# migração v5 e a ordenação por cor; hash renovado.
# v6 (funil e follow-up, 2026-11-18): fichas.ts lê os campos do funil (com fallback sem a v6);
# hash renovado.
# v13 (marketing, 2026-12-02, aprovado): advogados.ts ganhou o cargo 'marketing_digital' (CARGOS,
# CARGO_LABEL e validarPerfil sem supervisor); só o hash de advogados.ts foi renovado.
# v26 (horário de Brasília na agenda, 2026-12-11): reuniao-modal.tsx passou a ler e gravar o formulário
# no horário de Brasília (datas.ts, *Brasilia), qualquer que seja o fuso do aparelho; só esse hash foi renovado.
# O hash é calculado com fim de linha normalizado (CRLF → LF): no Windows o git
# (core.autocrlf) troca o fim de linha no checkout sem alterar o conteúdo.
protected={
 '03-crm-frontend/src/lib/advogados.ts':'66336e3a82bea450aa4dfd7db77d6fd8257bf9fb5c0cc3f5be3bc0ceb961734d',
 '03-crm-frontend/src/lib/agenda.ts':'bb402cc76667354b4d8500f7db016b1b2086d01e88fbbdcb0c32cac5eb397a94',
 '03-crm-frontend/src/lib/disponibilidade.ts':'a41dd7d431b7f4bb046a63b8bd70c40a68d781312e1d94ea89632fd710642245',
 '03-crm-frontend/src/lib/fichas.ts':'4c4807ac87e343542bbc8fd8510b3f13011f2c11b1e00e5baf69169cd74d9b63',
 '03-crm-frontend/src/components/auth-provider.tsx':'e231dd519cb9c9f1d3a96dacc7c7e399a1a40566f1228b8c2f9265c68a6fa1e7',
 '03-crm-frontend/src/components/agenda/reuniao-modal.tsx':'77d54fc4631d580d4cb92f2d3ea1a221eae8de0ebb58161429a20bb54880b39a',
 '03-crm-frontend/src/app/painel/page.tsx':'fb576cafebf40d7765f00028f8953d5ec41477515b3184205ee112d1d9999182',
 '04-banco-dados/schema.sql':'e9ff8aab1021a7c0cb3e54c4152bdf310bde549dd0507022f98eadd502a42968',
}
for rel,expected in protected.items():
    actual=hashlib.sha256((ROOT/rel).read_bytes().replace(b'\r\n',b'\n')).hexdigest()
    assert actual==expected, f'Arquivo crítico alterado: {rel}'
assert 'desenvolvedor' in (CLI/'src/lib/advogados.ts').read_text(encoding='utf-8')
# v4: cargo 'socio' (supervisão total, fora dos dados de teste) e sócios no rodízio do bot.
assert '"socio"' in (CLI/'src/lib/advogados.ts').read_text(encoding='utf-8')
v4=(ROOT/'04-banco-dados/migrations/20261118_v4_cargo_socio.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v4) and v4.count('$$') % 2 == 0 and v4.rstrip().endswith('=====') and 'COMMIT;' in v4
assert 'DROP TABLE' not in v4.upper()
assert "outro.cargo IN ('advogado', 'socio', 'estagiario')" in v4, 'sócio não pode ver contas desenvolvedor'
assert v4.count("cargo IN ('advogado','socio')") == 3, 'dfu_ofertar/dfu_criar_ficha/dfu_confirmar devem incluir sócios'
assert "cargo='advogado'" not in v4, 'rodízio do bot não pode excluir sócios'
assert 'estagiario' not in v4.split('7. RODÍZIO DO BOT')[1], 'estagiário nunca entra no rodízio'
assert "SELECT cargo = 'socio' INTO v_escritorio" in v4
# v5: leads (próxima ação obrigatória, cor de prioridade) e pós-venda; não pode travar o bot.
v5=(ROOT/'04-banco-dados/migrations/20261118_v5_leads_posvenda.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v5) and v5.count('$$') % 2 == 0 and v5.rstrip().endswith('COMMIT;')
assert 'DROP TABLE' not in v5.upper() and 'DROP POLICY' not in v5.upper()
assert "IF current_user = 'authenticated' THEN" in v5, 'regra de ouro só para edição direta do CRM (bot/RPCs livres)'
assert 'CREATE OR REPLACE FUNCTION public.pode_acessar_ficha' not in v5 and 'CREATE OR REPLACE FUNCTION public.dfu_' not in v5
assert 'ALTER COLUMN numero_cnj DROP NOT NULL' in v5 and 'prazos_cnj_obrigatorio' in v5
leads=(CLI/'src/lib/leads.ts').read_text(encoding='utf-8')
# v23: as regras de CPF/CNPJ ficam em documento-regras.ts (puro, usado também pelas rotas do servidor);
# leads.ts as reexporta para quem já importava dele.
doc_regras=(CLI/'src/lib/documento-regras.ts').read_text(encoding='utf-8')
assert 'export function calcularTemperatura' in leads and 'export function contemDocumentoPessoal' in doc_regras
assert re.search(r'export \{[^}]*contemDocumentoPessoal[^}]*\} from "@/lib/documento-regras"', leads), 'leads.ts reexporta contemDocumentoPessoal'
assert 'from "@/' not in doc_regras, 'documento-regras.ts sem dependências (puro)'
assert 'insert' not in leads.split('simularExemplo')[1].split('// ---------- gravação')[0], 'simulação nunca é gravada'
# v6: funil de 12 etapas, motivo de perda obrigatório, toques de follow-up e mensagens prontas.
v6=(ROOT/'04-banco-dados/migrations/20261118_v6_funil_followup.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v6) and v6.count('$$') % 2 == 0 and v6.rstrip().endswith('COMMIT;')
assert 'DROP TABLE' not in v6.upper()
assert "CHECK (etapa_funil <> 'perdido' OR motivo_perda IS NOT NULL)" in v6, 'motivo de perda obrigatório no banco'
assert "IF current_user = 'authenticated' THEN" in v6, 'regra de ouro só para edição direta do CRM'
assert 'SECURITY INVOKER' in v6.split('crm_followup_registrar(')[1].split('$$')[0], 'registro de toque respeita RLS'
assert 'public.pode_acessar_ficha(f.advogado_id)' in v6 and 'GRANT SELECT, INSERT ON public.crm_followup_toques' in v6
for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_',
                 'CREATE OR REPLACE FUNCTION public.crm_indicadores('):
    assert proibido not in v6, proibido
funil=(CLI/'src/lib/funil.ts').read_text(encoding='utf-8')
etapas=re.search(r'export const ETAPAS = \[(.*?)\] as const', funil, re.S).group(1)
assert len(re.findall(r'"[a-z_]+"', etapas))==12, '12 etapas no funil'
for e in re.findall(r'"([a-z_]+)"', etapas):
    assert f"'{e}'" in v6, f'etapa {e} ausente no CHECK do banco'
# Mensagens prontas: OAB (sem valor, percentual ou promessa de resultado).
msgs=(CLI/'src/lib/mensagens-prontas.ts').read_text(encoding='utf-8')
textos=msgs.split('export const MENSAGENS_PRONTAS')[1].split('];')[0]
assert not re.search(r'R\$|%|garant|com certeza|100\s?%|sem risco', textos, re.I), 'mensagem pronta fere regra da OAB'
for id_ in ('primeiro_contato_formulario','primeiro_contato_urgente','spin_problema','spin_implicacao',
            'spin_convite_ligacao','objecao_vou_pensar','objecao_desconfianca','objecao_ja_tem_advogado','objecao_sem_interesse'):
    assert f'id: "{id_}"' in msgs, id_
# v7: cadastro do cliente, honorários e repositório de documentos (Storage privado).
v7=(ROOT/'04-banco-dados/migrations/20261119_v7_financeiro_documentos.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v7) and v7.count('$$') % 2 == 0 and v7.rstrip().endswith('COMMIT;')
assert 'DROP TABLE' not in v7.upper()
for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha(', 'CREATE OR REPLACE FUNCTION public.dfu_',
                 'CREATE OR REPLACE FUNCTION public.crm_fichas_lead', 'CREATE OR REPLACE FUNCTION public.crm_indicadores'):
    assert proibido not in v7, proibido
for tabela in ('clientes_cadastro','fichas_documentos','fin_contratos','fin_parcelas'):
    assert f'ALTER TABLE public.{tabela} ENABLE ROW LEVEL SECURITY' in v7, f'RLS ausente em {tabela}'
    assert f'REVOKE ALL ON public.{tabela}' in v7 or f'public.{tabela} FROM PUBLIC, anon' in v7 or f'public.fin_contratos, public.fin_parcelas FROM PUBLIC, anon' in v7
assert "'documentos-clientes', 'documentos-clientes', false" in v7 and 'SET public = false' in v7, 'bucket precisa ser privado'
assert 'text/html' not in v7 and 'image/svg' not in v7, 'bucket não aceita HTML/SVG (XSS)'
for pol in ('crm documentos: leitura','crm documentos: envio','crm documentos: exclusão'):
    assert f'"{pol}" ON storage.objects' in v7, pol
assert 'FOR UPDATE' not in v7.split('ON storage.objects')[-1].split('-- ====')[0], 'arquivo não é sobrescrito'
assert 'SECURITY INVOKER' in v7.split('crm_fin_criar_contrato(')[1].split('$$')[0], 'criação de contrato respeita RLS'
assert 'ON DELETE RESTRICT' in v7.split('CREATE TABLE IF NOT EXISTS public.fin_contratos')[1].split(');')[0], 'histórico financeiro protegido'
repo=(CLI/'src/lib/repositorio.ts').read_text(encoding='utf-8')
assert 'createSignedUrl' in repo and 'getPublicUrl' not in repo, 'documentos só por URL assinada'
assert 'crypto.randomUUID()' in repo, 'nome original fora do caminho do Storage (LGPD)'
assert 'cpf' not in (CLI/'src/lib/financeiro.ts').read_text(encoding='utf-8').lower(), 'financeiro não lê CPF'
# v8 (skill appsec-juridico): sem política USING (true) restante; desenvolvedor isolado em advogados.
v8=(ROOT/'04-banco-dados/migrations/20261122_v8_hardening_rls.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v8) and v8.count('$$') % 2 == 0 and v8.rstrip().endswith('COMMIT;')
assert 'DROP POLICY IF EXISTS "equipe lê advogados" ON public.advogados;' in v8
assert 'DROP POLICY IF EXISTS "crm feriados leitura" ON public.dfu_feriados;' in v8
assert "public.crm_cargo_atual() IN ('advogado', 'socio', 'estagiario')" in v8 and "AND cargo IN ('advogado', 'socio', 'estagiario')" in v8
v8_codigo='\n'.join(l for l in v8.splitlines() if not l.lstrip().startswith('--'))
assert not re.search(r'USING\s*\(\s*true\s*\)', v8_codigo, re.I) and 'CREATE OR REPLACE FUNCTION public.pode_acessar_ficha' not in v8
# Toda política USING (true) dos arquivos antigos precisa ter sido derrubada por uma migração posterior.
for arquivo, politica in (('04-banco-dados/schema.sql','equipe lê advogados'),
                          ('04-banco-dados/migrations/20261118_v3_crm_modulos.sql','crm feriados leitura')):
    assert politica in (ROOT/arquivo).read_text(encoding='utf-8') and f'"{politica}"' in v8, politica
# Cabeçalhos de segurança HTTP no Next.
cfg=(CLI/'next.config.ts').read_text(encoding='utf-8')
for h in ('Content-Security-Policy','Strict-Transport-Security','X-Frame-Options','X-Content-Type-Options'):
    assert h in cfg, f'cabeçalho {h} ausente no next.config'
assert "frame-ancestors 'none'" in cfg and "object-src 'none'" in cfg
# service_role nunca no front-end: nem no código, nem no next.config.
for f in [CLI/'next.config.ts', *(CLI/'src').rglob('*.ts'), *(CLI/'src').rglob('*.tsx')]:
    assert 'service_role' not in f.read_text(encoding='utf-8').lower(), f'service_role citada em {f.name}'

# ===================== Auditoria AppSec (v9): verificações gerais =====================
# Lê schema.sql + migrações em ordem, sem comentários.
MIG=ROOT/'04-banco-dados/migrations'
# Ordem de aplicação: data e depois número da versão (alfabético poria v10 antes de v8). Bot (sem vN) = v2.
def ordem_migracao(p):
    v=re.search(r'_v(\d+)_',p.name)
    return (p.name[:8], int(v.group(1)) if v else 2)
sql_arquivos=[ROOT/'04-banco-dados/schema.sql']+sorted(MIG.glob('2026*.sql'), key=ordem_migracao)
_v10=MIG/'20261122_v10_advisor_funcoes.sql'
v10_texto=_v10.read_text(encoding='utf-8') if _v10.is_file() else ''
def sem_comentarios(t): return re.sub(r'--[^\n]*','',t.replace('\r\n','\n'))
sql_todo='\n'.join(sem_comentarios(p.read_text(encoding='utf-8')) for p in sql_arquivos)
# 1) Toda tabela criada tem RLS ativado.
tabelas=set(re.findall(r'CREATE TABLE(?: IF NOT EXISTS)? (?:public\.)?([a-z_]+)\s*\(',sql_todo,re.I))
com_rls=set(re.findall(r'ALTER TABLE (?:public\.)?([a-z_]+) ENABLE ROW LEVEL SECURITY',sql_todo,re.I))
assert tabelas and not (tabelas-com_rls), f'tabelas sem RLS: {sorted(tabelas-com_rls)}'
# 2) Toda função SECURITY DEFINER fixa search_path; 3) as que não são de gatilho negam EXECUTE à anon.
revokes=re.findall(r'REVOKE[^;]*;',sql_todo)
for m in re.finditer(r'CREATE OR REPLACE FUNCTION public\.([a-z_0-9]+)\(.*?\)\s*RETURNS\s+(\w+)(.*?)AS \$',sql_todo,re.S):
    nome,ret,cab=m.group(1),m.group(2).lower(),m.group(3)
    if 'SECURITY DEFINER' not in cab: continue
    assert 'SET search_path' in cab, f'SECURITY DEFINER sem search_path: {nome}'
    if ret!='trigger':
        assert any(f'public.{nome}(' in r and re.search(r'\banon\b',r.split('FROM')[-1]) for r in revokes), \
            f'função SECURITY DEFINER executável pela anon: {nome}'
    else:
        # Advisor 0028/0029: função de gatilho SECURITY DEFINER sem EXECUTE para anon e authenticated
        # (REVOKE direto ou na lista do bloco da v10).
        assert any(f'public.{nome}(' in r and re.search(r'\banon\b.*\bauthenticated\b|\bauthenticated\b.*\banon\b',r.split('FROM')[-1]) for r in revokes) \
            or f"'public.{nome}()'" in v10_texto, \
            f'função de gatilho SECURITY DEFINER exposta na API: {nome}'
# 4) Nenhuma política em vigor com USING (true)/WITH CHECK (true) (a última definição de cada nome vale).
vigor={}
for p in sql_arquivos:
    t=sem_comentarios(p.read_text(encoding='utf-8'))
    for nome,tab in re.findall(r'DROP POLICY IF EXISTS "([^"]+)" ON ([a-z_.]+);',t): vigor.pop((tab,nome),None)
    for nome,tab,corpo in re.findall(r'CREATE POLICY "([^"]+)" ON ([a-z_.]+)\s+(.*?);',t,re.S): vigor[(tab,nome)]=corpo
abertas=[k for k,c in vigor.items() if re.search(r'(USING|CHECK)\s*\(\s*true\s*\)',c,re.I)]
assert not abertas, f'políticas irrestritas em vigor: {abertas}'
# 5) Segredos fora do cliente: nada de chave secreta, JWT ou service_role no código do CRM.
for f in [CLI/'next.config.ts', *(CLI/'src').rglob('*.ts'), *(CLI/'src').rglob('*.tsx'), *(CLI/'public').rglob('*')]:
    if not f.is_file(): continue
    t=f.read_text(encoding='utf-8',errors='ignore')
    assert not re.search(r'sb_secret_|eyJ[A-Za-z0-9_-]{10,}\.eyJ',t), f'possível chave/JWT embutido em {f.name}'
    for var in re.findall(r'process\.env\.(NEXT_PUBLIC_[A-Z_]+)',t):
        # 13/12/2026: NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA é só o modo da aba (suspensa/somente_leitura/liberada), sem segredo.
        assert var in ('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_ANON_KEY','NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA'), f'variável pública inesperada {var} em {f.name}'
        assert var != 'NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA' or f.name == 'prospeccao-controle.ts', f'modo da aba lido fora de prospeccao-controle.ts ({f.name})'
# 6) Cabeçalhos HTTP completos.
for h in ('Referrer-Policy','Permissions-Policy','Cross-Origin-Opener-Policy'):
    assert h in cfg, f'cabeçalho {h} ausente no next.config'
assert '"DENY"' in cfg and '"nosniff"' in cfg and 'poweredByHeader: false' in cfg
# 7) Storage: links assinados de no máximo 120 s, nomes anônimos e conteúdo conferido.
for seg in re.findall(r'createSignedUrl\([^,]+,\s*(\d+)',repo):
    assert int(seg)<=120, f'URL assinada longa demais: {seg}s'
assert 'tipoPelaAssinatura' in repo and 'contentType: tipo' in repo, 'upload sem conferência do tipo real'
v9=(MIG/'20261122_v9_security_hardening.sql').read_text(encoding='utf-8')
assert '"crm documentos: envio" ON storage.objects' in v9 and r"\.(pdf|jpg|png|webp|docx|xlsx)$'" in v9, 'Storage sem caminho UUID/extensão'
assert 'REVOKE UPDATE ON public.fichas_clientes FROM authenticated' in v9, 'fichas sem restrição de colunas'
assert 'crm_pode_acessar_ficha_id(c.ficha_id)' in v9, 'financeiro precisa ser autorizado pela ficha'
# 8) Webhooks: autenticação + limite de tentativas inválidas.
FN=ROOT/'02-backend-integracao/supabase/functions'
for fn in ('meta-webhook','google-calendar-webhook'):
    t=(FN/fn/'index.ts').read_text(encoding='utf-8')
    assert 'fixedTimeEquals' in t and 'registrarFalha(ip)' in t and 'bloqueado(ip)' in t, f'{fn} sem auth/limite'
    assert 'console.' not in t, f'{fn} não deve logar payloads'
assert 'hostDeMidiaPermitido' in (FN/'meta-webhook/index.ts').read_text(encoding='utf-8'), 'download de mídia sem allowlist (SSRF)'
# Auditoria 24/11/2026: IP forjado não bloqueia tráfego autêntico; nenhuma saída segue redirect livre.
lim=(FN/'_shared/limite-falhas.ts').read_text(encoding='utf-8')
assert 'cf-connecting-ip' in lim and 'MAX_ENTRADAS' in lim, 'limite por IP sem cabeçalho da borda ou sem teto de memória'
for fn in ('meta-webhook','google-calendar-webhook','prospeccao-execucoes'):
    t_fn=(FN/fn/'index.ts').read_text(encoding='utf-8')
    # Nenhuma função barra pelo IP antes de autenticar (o bloqueio só vale para requisição inválida).
    assert not re.search(r'if \(bloqueado\(ip\)\) return', t_fn), f'{fn}: bloqueio por IP antes da autenticação (DoS com IP forjado)'
    n_fetch=len(re.findall(r'(?<![\w.])fetch\(', t_fn)); n_redir=t_fn.count('redirect: "error"')
    assert n_redir>=n_fetch, f'{fn}: {n_fetch} fetch e só {n_redir} com redirect: "error"'
meta_src=(FN/'meta-webhook/index.ts').read_text(encoding='utf-8')
assert 'buscarComRedirecionamentoControlado(data.url' in meta_src and 'lerCorpoLimitado(' in meta_src, 'mídia: redirect/tamanho sem controle'
# 9) Logs do navegador mascarados em produção.
assert '<LogSeguro />' in (CLI/'src/app/layout.tsx').read_text(encoding='utf-8')
# 10) Teste de invasão do RLS num Postgres real (PGlite), se as dependências estiverem instaladas.
rls_dir=ROOT/'04-banco-dados/tests'
if (rls_dir/'node_modules/@electric-sql/pglite').is_dir() and shutil.which('node'):
    r=subprocess.run(['node','--liftoff-only','--single-threaded','testar_rls.mjs'],cwd=rls_dir,capture_output=True,text=True,encoding='utf-8',timeout=600)
    assert r.returncode==0, 'teste de RLS falhou:\n'+r.stdout[-2000:]+r.stderr[-1000:]
    rls_msg=r.stdout.strip().splitlines()[-1]
else:
    rls_msg='teste de RLS (PGlite) não executado: rode "npm ci" em 04-banco-dados/tests'
# ===================== v11: prospecção de execuções fiscais (CNPJ) =====================
v11=(MIG/'20261123_v11_prospeccao_execucoes.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v11) and v11.count('$$') % 2 == 0 and v11.rstrip().endswith('COMMIT;')
v11_codigo=sem_comentarios(v11)
assert 'DROP TABLE' not in v11_codigo.upper() and 'SECURITY DEFINER' not in v11_codigo, 'v11 não cria SECURITY DEFINER nem apaga tabela'
for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_',
                 'CREATE OR REPLACE FUNCTION public.crm_', 'fichas_clientes'):
    assert proibido not in v11_codigo, proibido
for tabela in ('prosp_processos','prosp_cnpj_cache','prosp_pgfn_devedores','prosp_auditoria'):
    assert re.search(rf'ALTER TABLE public\.{tabela}\s+ENABLE ROW LEVEL SECURITY', v11_codigo), f'RLS ausente em {tabela}'
assert re.search(r'REVOKE ALL ON public\.prosp_processos, public\.prosp_cnpj_cache, public\.prosp_pgfn_devedores, public\.prosp_auditoria\s+FROM PUBLIC, anon, authenticated', v11_codigo)
assert 'WITH (security_invoker = true)' in v11_codigo, 'view de prospecção precisa aplicar o RLS de quem consulta'
assert v11_codigo.count("public.crm_cargo_atual()) IN ('advogado', 'socio')") >= 3, 'prospecção só para sócio e advogado'
assert "cnpj ~ '^[0-9]{14}$'" in v11_codigo and 'valor_causa > 100000' in v11_codigo and "<> '2135'" in v11_codigo, 'só CNPJ (sem MEI) e > R$ 100 mil'
assert re.search(r'GRANT INSERT \(acao, parametros, qtd_registros\) ON public\.prosp_auditoria TO authenticated', v11_codigo), 'auditoria: autoria não forjável'
assert 'prosp_cnpjs_para_enriquecer(integer) FROM PUBLIC, anon, authenticated' in v11_codigo
PE=FN/'prospeccao-execucoes'
pe_idx,pe_fontes,pe_regras=((PE/n).read_text(encoding='utf-8') for n in ('index.ts','fontes.ts','regras.ts'))
for nome,t in (('index.ts',pe_idx),('fontes.ts',pe_fontes),('regras.ts',pe_regras)):
    assert 'console.' not in t, f'prospeccao-execucoes/{nome} não deve logar dados'
    assert not re.search(r'APIKey\s+[A-Za-z0-9+/=]{20,}', t), f'chave do DataJud embutida em {nome}'
assert 'env("DATAJUD_API_KEY")' in pe_idx and 'crm_cargo_atual' in pe_idx and 'validarPedido(corpo)' in pe_idx
assert 'usuario.cargo !== "socio" && usuario.cargo !== "advogado"' in pe_idx, 'Edge precisa conferir o cargo no servidor'
assert 'esperaDoLimite(usuario.id)' in pe_idx and 'CHAMADAS_POR_MINUTO = 6' in pe_idx and 'registrarFalha(ip)' in pe_idx, 'Edge sem limite de chamadas'
assert 'redirect: "error"' in pe_fontes and 'HOSTS_PERMITIDOS.has(u.hostname)' in pe_fontes, 'chamadas externas sem allowlist (SSRF)'
assert pe_fontes.count('fetch(') == 1, 'toda chamada externa deve passar por buscarSeguro()'
# Chave do DataJud rotacionada/expirada (401/403): aviso claro com o comando de atualização.
assert 'throw new ChaveRecusada("datajud")' in pe_fontes and '"datajud_chave_recusada"' in pe_idx
assert 'supabase secrets set DATAJUD_API_KEY' in pe_idx and 'supabase functions deploy prospeccao-execucoes' in pe_idx
# Fila sem perda: reserva antes da consulta, devolução no fim e fonte fora do ar sem gastar tentativa.
assert 'proxima_tentativa_em=lte.${agora}' in pe_idx and 'devolverAFila([...naoTentados])' in pe_idx
assert 'devolverAFila([p.id], REAGENDAR_FONTE_FORA_MS)' in pe_idx, 'fonte fora do ar não pode gastar tentativa'
assert 'await aoReceber(novos)' in pe_fontes, 'DataJud precisa gravar página a página'
# MEI/empresário individual fora (LGPD) na Edge, na view e na fila de contatos.
assert 'pareceEmpresarioIndividual' in pe_regras and 'NATUREZA_EMPRESARIO_INDIVIDUAL' in pe_fontes
assert v11_codigo.count("!~ '([0-9]{3}") == 2 and 'encontrado IS NOT FALSE' in v11_codigo and 'NOT EXISTS (SELECT 1 FROM public.prosp_processos p2' in v11_codigo
cfg_supa=(ROOT/'02-backend-integracao/supabase/config.toml').read_text(encoding='utf-8')
assert re.search(r'\[functions\.prospeccao-execucoes\]\s*\nverify_jwt = true', cfg_supa), 'prospeccao-execucoes precisa de JWT'
if shutil.which('node'):
    testes_node=[str(PE/'regras.test.ts'),str(PE/'fontes.test.ts'),str(FN/'_shared/seguranca-edge.test.ts'),str(CLI/'tests/csv-prospeccao.test.mjs'),
                 # v13: payloads Meta/Google (sem PII), anti-SSRF, ponte [Ref], handlers de marketing e regras do CRM.
                 str(FN/'disparar-conversao-ads/ads.test.ts'),str(FN/'_shared/seguranca-ads.test.ts'),str(CLI/'tests/marketing.test.mjs'),
                 # v14/v15: formulários (CAPI de site, planilha, wa.me), avisos de reunião e regras de grade/formulário no CRM.
                 str(FN/'_shared/formularios.test.ts'),str(FN/'_shared/seguranca-formularios.test.ts'),str(CLI/'tests/formularios-disponibilidade.test.mjs'),
                 # v16: regras da tela de leads por advogado.
                 str(CLI/'tests/leads-advogados.test.mjs'),
                 # v18: qualificação estruturada (ficha só no CRM, sem aviso no WhatsApp) e regras da jornada no CRM.
                 str(FN/'_shared/ficha-lead.test.ts'),str(CLI/'tests/qualificacao.test.mjs'),
                 # v20: Kanban (SLA/prazo fatal, ordenação, filtros, contadores e cargos).
                 str(CLI/'tests/kanban.test.mjs'),
                 # v22: webhook do Motor Outbound e regras da tela (telefone E.164, CSV/XLSX, lotes).
                 str(FN/'receber-lead-outbound/receber-lead-outbound.test.ts'),str(CLI/'tests/outbound.test.mjs'),
                 # v24/v26: agenda da IA da prospecção (horário de Brasília, contrato, token, RPCs e workers).
                 str(FN/'outbound-agenda/outbound-agenda.test.ts'),
                 # v26: agenda do CRM no horário de Brasília, com o aparelho em outro fuso.
                 str(CLI/'tests/agenda-brasilia.test.mjs'),
                 # 13/12/2026: suspensão da aba Prospecção (rotas reais com fetch simulado, menu e página).
                 str(CLI/'tests/prospeccao-suspensa.test.mjs')]
    r=subprocess.run(['node','--test',*testes_node],capture_output=True,text=True,encoding='utf-8',timeout=300)
    assert r.returncode==0, 'testes das Edge Functions/CSV falharam:\n'+r.stdout[-2000:]+r.stderr[-1000:]
    edge_msg=[l for l in r.stdout.splitlines() if l.startswith('ℹ pass')]
prosp=(CLI/'src/lib/prospeccao.ts').read_text(encoding='utf-8')+(CLI/'src/lib/csv-prospeccao.ts').read_text(encoding='utf-8')
colunas=re.search(r'export const COLUNAS_CSV = \[(.*?)\] as const', prosp, re.S).group(1)
assert re.findall(r'"([^"]+)"', colunas)==['CPF/CNPJ','nome','data da distribuição','polo ativo','número do processo',
    'tribunal','valor da causa','classe','telefone','e-mail'], 'colunas do CSV diferentes das pedidas'
assert 'neutralizarFormula' in prosp and r'/^[=+\-@\t\r]/' in prosp, 'CSV sem proteção contra injeção de fórmula'
assert 'registrarExportacao' in prosp and 'functions.invoke("prospeccao-execucoes"' in prosp and 'prosp_oportunidades' in prosp
assert 'class ErroProspeccao' in prosp and 'aguardeSegundos' in prosp, 'tela sem tratamento de limite/falha da Edge'
assert not re.search(r'https://(api-publica\.datajud|comunicaapi|minhareceita|brasilapi|publica\.cnpj)', prosp), 'fonte externa chamada do navegador'
assert '"/painel/prospeccao"' in (CLI/'src/components/painel/sidebar.tsx').read_text(encoding='utf-8')
assert 'podeProspectar(perfil.cargo)' in (CLI/'src/app/painel/prospeccao/page.tsx').read_text(encoding='utf-8')

# ===================== v12: cadastro manual de atendimento ("+ Novo atendimento") =====================
v12=(MIG/'20261126_v12_ficha_manual.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v12) and v12.count('$$') % 2 == 0 and v12.rstrip().endswith('COMMIT;')
v12_codigo=sem_comentarios(v12)
assert 'DROP TABLE' not in v12_codigo.upper() and 'CREATE POLICY' not in v12_codigo, 'v12 não cria política nem apaga tabela'
for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_',
                 'ultima_atribuicao', 'GRANT INSERT', 'GRANT UPDATE'):
    assert proibido not in v12_codigo, f'v12: {proibido}'
rpc12=v12_codigo.split('CREATE OR REPLACE FUNCTION public.crm_ficha_criar_manual(')[1].split('$$;')[0]
assert "SECURITY DEFINER SET search_path = ''" in rpc12 and 'v_eu uuid := public.advogado_atual_id()' in rpc12
assert 'v_eu, ' in rpc12.split('VALUES')[1], 'responsável da ficha manual tem de ser quem cadastra (JWT)'
assert "v_cargo NOT IN ('advogado', 'socio', 'estagiario', 'desenvolvedor')" in rpc12
assert 'REVOKE INSERT, DELETE, TRUNCATE ON public.fichas_clientes FROM anon, authenticated' in v12_codigo
man=(CLI/'src/lib/atendimento-manual.ts').read_text(encoding='utf-8')
assert 'rpc("crm_ficha_criar_manual"' in man and 'contemDocumentoPessoal' in man
assert not re.search(r'p_(advogado|prioridade|status|etapa|temperatura|origem|proxima)', man), 'CRM não envia campo protegido'
for f in (CLI/'src').rglob('*.ts*'):
    assert not re.search(r'from\("fichas_clientes"\)\s*\.(insert|upsert|delete)', f.read_text(encoding='utf-8')), f'INSERT/DELETE direto em fichas_clientes em {f.name}'
assert 'NovoAtendimentoModal' in (CLI/'src/components/fichas/fila-fichas.tsx').read_text(encoding='utf-8')
# Selo de origem (Bot x Cadastro manual): o CRM só LÊ origem_cadastro, num único módulo, e nunca grava.
for f in (CLI/'src').rglob('*.ts*'):
    if 'origem_cadastro' in f.read_text(encoding='utf-8'):
        assert f.name == 'origem-ficha.ts', f'origem_cadastro só pode ser lida em src/lib/origem-ficha.ts (achada em {f.name})'
origem=(CLI/'src/lib/origem-ficha.ts').read_text(encoding='utf-8')
assert '.select("id,origem_cadastro")' in origem and not re.search(r'\.(update|insert|upsert|delete|rpc)\(', origem), 'origem-ficha.ts deve ser só leitura'
assert 'buscarOrigens' in (CLI/'src/components/fichas/fila-fichas.tsx').read_text(encoding='utf-8')
assert 'OrigemBadge' in (CLI/'src/components/fichas/ficha-card.tsx').read_text(encoding='utf-8')

# ===================== v13: atribuição de marketing, conversões offline e cargo marketing_digital =====================
v13=(MIG/'20261202_v13_marketing_ads.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v13) and v13.count('$$') % 2 == 0 and v13.rstrip().endswith('COMMIT;')
v13_codigo=sem_comentarios(v13)
assert 'DROP TABLE' not in v13_codigo.upper(), 'v13 não apaga tabela'
for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_',
                 'CREATE OR REPLACE FUNCTION public.crm_fichas_lead', 'CREATE OR REPLACE FUNCTION public.crm_indicadores',
                 'ultima_atribuicao', 'ON public.fichas_clientes TO', 'POLICY "crm fichas'):
    assert proibido not in v13_codigo, f'v13: {proibido}'
# Cargo novo sem tirar os antigos; marketing fora de pode_acessar_ficha e do rodízio (não redefinidos acima).
assert "CHECK (cargo IN ('advogado', 'socio', 'estagiario', 'desenvolvedor', 'marketing_digital'))" in v13_codigo
assert "public.crm_cargo_atual() IN ('socio', 'marketing_digital')" in v13_codigo, 'marketing: só sócio e marketing_digital'
# Ponte de cliques e origem pendente: só service_role (RLS sem política).
for t13 in ('crm_ponte_cliques','crm_atribuicao_pendente'):
    assert not re.search(rf'CREATE POLICY "[^"]+" ON public\.{t13}\b', v13_codigo), f'{t13} não pode ter política'
assert re.search(r'REVOKE ALL ON SEQUENCE public\.crm_marketing_auditoria_id_seq FROM PUBLIC, anon, authenticated', v13_codigo)
assert re.search(r"erro_tecnico IS NULL OR erro_tecnico ~ '\^\[a-z0-9_\]\{1,60\}\$'", v13_codigo), 'erro_tecnico só aceita código (nunca corpo de resposta)'
assert 'event_id             text NOT NULL UNIQUE' in v13, 'fila de conversões precisa ser idempotente'
assert re.search(r'REVOKE ALL ON FUNCTION public\.crm_ads_criar_ponte\(text, text, text, text, text, text\),\s*'
                 r'public\.crm_ads_registrar_contato\(text, text, text, text, text\),\s*public\.crm_conversoes_retirar\(integer\),\s*'
                 r'public\.crm_conversoes_concluir\(uuid, text, text\)\s*FROM PUBLIC, anon, authenticated', v13_codigo), 'RPCs da fila/ponte expostas ao CRM'
assert v13_codigo.count("EXCEPTION WHEN OTHERS THEN") >= 2, 'gatilhos da v13 não podem impedir a gravação da ficha'
# Edge Functions novas: sem log, saída só com redirect error/allowlist, autenticação antes do limite por IP.
RCA,DCA=FN/'registrar-clique-ads',FN/'disparar-conversao-ads'
for arq in (RCA/'index.ts', DCA/'index.ts', DCA/'ads.ts', FN/'_shared/atribuicao.ts'):
    t13=arq.read_text(encoding='utf-8')
    assert 'console.' not in t13, f'{arq.name} não deve logar'
    n_fetch=len(re.findall(r'(?<![\w.])fetch\(', t13)); n_redir=t13.count('redirect: "error"')
    assert n_redir>=n_fetch, f'{arq.parent.name}/{arq.name}: {n_fetch} fetch e só {n_redir} com redirect: "error"'
    assert not re.search(r'if \(bloqueado\(ip\)\) return', t13), f'{arq.name}: bloqueio por IP antes da autenticação'
ads_src=(DCA/'ads.ts').read_text(encoding='utf-8'); dca_src=(DCA/'index.ts').read_text(encoding='utf-8'); rca_src=(RCA/'index.ts').read_text(encoding='utf-8')
assert ads_src.count('fetch(')==1 and 'hostAdsPermitido(url)' in ads_src and 'Math.round(prazoMs)' in ads_src, 'APIs de anúncios sem allowlist/timeout inteiro'
assert re.search(r'HOSTS_ADS = new Set\(\["graph\.facebook\.com", "googleads\.googleapis\.com", "oauth2\.googleapis\.com"\]\)', ads_src)
assert 'fixedTimeEquals(token, env("ADS_DISPARO_TOKEN"))' in dca_src and 'CARGOS_PERMITIDOS = new Set(["socio", "marketing_digital"])' in dca_src
assert dca_src.index('identificar(jwt)') < dca_src.index('esperaDoLimite(usuario.id)'), 'limite por usuário só depois de autenticar'
assert 'LANDING_ORIGENS' in rca_src and 'esperaDoIp(ip)' in rca_src and 'validarClique(corpo)' in rca_src
assert meta_src.index('await persist(parsed)') < meta_src.index('await registrarOrigem('), 'origem de marketing só depois de gravar a mensagem'
assert re.search(r'\[functions\.registrar-clique-ads\]\s*\nverify_jwt = false', cfg_supa) and re.search(r'\[functions\.disparar-conversao-ads\]\s*\nverify_jwt = false', cfg_supa)
# CRM: só leitura das tabelas de marketing; escrita pela RPC; marketing preso ao próprio módulo.
for f in (CLI/'src').rglob('*.ts*'):
    assert not re.search(r'from\("(crm_atribuicao_leads|crm_conversoes_ads|crm_ponte_cliques|crm_atribuicao_pendente)"\)\s*\.(insert|upsert|update|delete)', f.read_text(encoding='utf-8')), f'escrita direta em tabela de marketing em {f.name}'
mkt_src=(CLI/'src/lib/marketing.ts').read_text(encoding='utf-8')
assert 'rpc("crm_conversoes_reprocessar"' in mkt_src and 'rpc("crm_marketing_painel"' in mkt_src and 'functions.invoke("disparar-conversao-ads"' in mkt_src
assert 'rotaPermitidaMarketing(pathname)' in (CLI/'src/app/painel/layout.tsx').read_text(encoding='utf-8'), 'marketing digital precisa ficar preso a /painel/marketing'
assert '"/painel/marketing"' in (CLI/'src/components/painel/sidebar.tsx').read_text(encoding='utf-8')
assert 'podeVerMarketing(perfil.cargo)' in (CLI/'src/app/painel/marketing/page.tsx').read_text(encoding='utf-8')

# ===================== v14/v15: formulários externos, disponibilidade e avisos de reunião =====================
v14=(MIG/'20261202_v14_formularios_campanhas.sql').read_text(encoding='utf-8')
v15=(MIG/'20261202_v15_disponibilidade_notificacoes.sql').read_text(encoding='utf-8')
for nome_v,txt_v in (('v14',v14),('v15',v15)):
    assert re.search(r'BEGIN\s*;',txt_v) and txt_v.count('$$') % 2 == 0 and txt_v.rstrip().endswith('COMMIT;'), f'{nome_v}: transação'
    cod_v=sem_comentarios(txt_v)
    assert 'DROP TABLE' not in cod_v.upper(), f'{nome_v} não apaga tabela'
    for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_confirmar',
                     'CREATE OR REPLACE FUNCTION public.dfu_criar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_receber', 'ultima_atribuicao ='):
        assert proibido not in cod_v, f'{nome_v}: {proibido}'
v14_codigo,v15_codigo=sem_comentarios(v14),sem_comentarios(v15)
# Segredos: só service_role (sem política), o CRM grava pela RPC e nunca lê o valor.
assert 'REVOKE ALL ON public.crm_formularios, public.crm_formulario_perguntas, public.crm_formulario_regras_qualificacao,\n  public.crm_formulario_submissoes, public.crm_integracoes_segredos FROM PUBLIC, anon, authenticated' in v14_codigo
assert not re.search(r'CREATE POLICY "[^"]+" ON public\.crm_integracoes_segredos\b', v14_codigo), 'segredos não podem ter política'
assert "'token_configurado', true, 'final', '••••' || right(v_valor, 4)" in v14_codigo, 'o CRM só recebe os 4 últimos caracteres do token'
assert 'FOR SELECT TO authenticated USING (public.crm_cargo_atual() = \'socio\')' in v14_codigo, 'respostas dos formulários só para sócio'
assert re.search(r'REVOKE ALL ON FUNCTION public\.crm_form_publico\(text\), public\.crm_form_visita\(text, text, jsonb\),\s*public\.crm_form_progresso\(text, integer\), public\.crm_form_enviar\(text, jsonb\), public\.crm_segredo_ler\(text\)\s*FROM PUBLIC, anon, authenticated', v14_codigo)
assert 'respostas' not in v14_codigo.split('FUNCTION public.crm_form_progresso(')[1].split('$$;')[0], 'abandono grava só a etapa (LGPD)'
assert "'valor_fechado', CASE WHEN v_socio THEN s.valor END" in v14_codigo, 'valor contratado só para sócio no painel'
assert "google_sheets_webhook_url ~ '^https://script\\.google\\.com/macros/s/[A-Za-z0-9_-]{20,200}/exec$'" in v14_codigo, 'planilha só Apps Script'
assert 'CREATE TRIGGER crm_atendimento_liga_formulario BEFORE INSERT ON public.dfu_atendimentos' in v14_codigo
# v15: dfu_ofertar é cópia da v4 com UMA condição a mais; bloqueio estrito com o código do bot (23505 → 'ocupado').
assert v15_codigo.count('CREATE OR REPLACE FUNCTION public.dfu_ofertar(') == 1
assert "AND coalesce(public.crm_slot_motivo(p.advogado_id,p.inicio,p.fim,false),'') NOT IN ('almoco','ausencia')" in v15_codigo
assert "cargo IN ('advogado','socio')" in v15_codigo.split('FUNCTION public.dfu_ofertar(')[1].split('$$;')[0], 'rodízio do bot continua só com advogado e sócio'
assert "USING ERRCODE = '23505', HINT = 'crm_horario_indisponivel'" in v15_codigo, 'bloqueio estrito precisa do código que o dfu_confirmar trata'
assert 'LIMIT 2' in v15_codigo.split('FUNCTION public.crm_sugerir_horarios_alternativos(')[1].split('$$;')[0], 'exatamente 2 alternativas'
assert "public.crm_cargo_atual() IN ('advogado', 'socio', 'desenvolvedor')" in v15_codigo, 'grade: estagiário e marketing não editam'
assert 'crm_ofertar_alternativas(text, timestamptz) FROM PUBLIC, anon, authenticated' in v15_codigo
assert v15_codigo.count('EXCEPTION WHEN OTHERS THEN') >= 1 and 'CREATE TRIGGER crm_agenda_notificar AFTER INSERT' in v15_codigo, 'aviso nunca impede gravar a agenda'
# Edge Functions novas: sem log; toda saída com allowlist, redirect controlado e prazo inteiro.
SFC,NRA=FN/'submeter-formulario-campanha',FN/'notificar-reuniao-advogado'
for arq in (SFC/'index.ts', NRA/'index.ts', NRA/'mensagem.ts', FN/'_shared/formularios.ts'):
    t_v=arq.read_text(encoding='utf-8')
    assert 'console.' not in t_v, f'{arq.name} não deve logar'
    assert not re.search(r'if \(bloqueado\(ip\)\) return', t_v), f'{arq.name}: bloqueio por IP antes da autenticação'
sfc_src=(SFC/'index.ts').read_text(encoding='utf-8'); nra_src=(NRA/'index.ts').read_text(encoding='utf-8'); form_src=(FN/'_shared/formularios.ts').read_text(encoding='utf-8')
for nome_f,t_f in (('submeter-formulario-campanha',sfc_src),('notificar-reuniao-advogado',nra_src)):
    n_fetch=len(re.findall(r'(?<![\w.])fetch\(', t_f)); n_redir=t_f.count('redirect: "error"')
    assert n_redir>=n_fetch, f'{nome_f}: {n_fetch} fetch e só {n_redir} com redirect: "error"'
    assert 'buscarAds(' in t_f, f'{nome_f}: chamada à Meta fora da allowlist'
assert form_src.count('fetch(')==1 and 'if (!planilhaPermitida(url)) throw' in form_src and 'redirect: "manual"' in form_src and 'Math.round(prazoMs)' in form_src, 'planilha sem allowlist/redirect controlado'
assert 'validarPedidoFormulario(corpo)' in sfc_src and 'LIMITES[p.acao]' in sfc_src and 'origensPermitidas().includes' in sfc_src
assert nra_src.index('fixedTimeEquals(req.headers.get("x-notificacao-token")') < nra_src.index('bloqueado(ip)'), 'token antes do limite por IP'
for fn13 in ('submeter-formulario-campanha','notificar-reuniao-advogado'):
    assert re.search(rf'\[functions\.{fn13}\]\s*\nverify_jwt = false', cfg_supa), f'{fn13} no config.toml'
# CRM: Pixel só na página pública; segredo nunca lido; respostas só leitura.
assert '{ source: "/f/:slug*", headers: [{ key: "Content-Security-Policy", value: cspFormulario }] }' in cfg and 'const csp = montarCsp(false);' in cfg, 'Pixel liberado fora de /f'
for f in (CLI/'src').rglob('*.ts*'):
    t_c=f.read_text(encoding='utf-8')
    assert 'from("crm_integracoes_segredos")' not in t_c, f'o CRM não lê a tabela de segredos ({f.name})'
    assert not re.search(r'from\("crm_formulario_submissoes"\)\s*\.(insert|upsert|update|delete)', t_c), f'escrita direta em respostas ({f.name})'
    # disponibilidade.ts (protegido por hash, legado) ainda tem o upsert antigo; a tela nova não o usa e o RLS da v15 vale para ele.
    if f.name != 'disponibilidade.ts':
        assert not re.search(r'from\("(disponibilidade_advogados|crm_notificacoes_reuniao)"\)\s*\.(insert|upsert|update|delete)', t_c), f'grade/avisos só pelas RPCs ({f.name})'
assert 'disponibilidade.ts' not in (CLI/'src/app/painel/disponibilidade/page.tsx').read_text(encoding='utf-8') and 'crm_disponibilidade_salvar' in (CLI/'src/lib/disponibilidade-grade.ts').read_text(encoding='utf-8')
assert 'ehSocio &&' in (CLI/'src/components/marketing/formularios/lista-formularios.tsx').read_text(encoding='utf-8'), 'botão Respostas só para sócio'

# ===================== v16: leads por advogado, link individual e limpeza do banco =====================
v16=(MIG/'20261203_v16_leads_por_advogado.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v16) and v16.count('$$') % 2 == 0 and v16.rstrip().endswith('COMMIT;'), 'v16: transação'
v16_codigo=sem_comentarios(v16)
assert 'DROP TABLE' not in v16_codigo.upper(), 'v16 não apaga tabela'
for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_confirmar',
                 'CREATE OR REPLACE FUNCTION public.dfu_criar_ficha', 'CREATE OR REPLACE FUNCTION public.dfu_receber',
                 'auth.uid()', 'ultima_atribuicao ='):
    assert proibido not in v16_codigo, f'v16: {proibido}'
# Desvios do banco real removidos (USING true em advogados e políticas temporárias da atribuição).
for pol in ('"Advogados ativos leem equipe" ON public.advogados', 'atribuicao_select_policy ON public.crm_atribuicao_leads',
            'atribuicao_insert_policy ON public.crm_atribuicao_leads', 'atribuicao_update_policy ON public.crm_atribuicao_leads'):
    assert f'DROP POLICY IF EXISTS {pol}' in v16_codigo, f'v16 precisa remover {pol}'
assert "'eh_socio_ou_dev', 'sync_advogado_atribuicao'" in v16_codigo and 'DROP TRIGGER IF EXISTS trg_sync_advogado_atribuicao ON public.dfu_atendimentos' in v16_codigo
assert 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.crm_atribuicao_leads FROM PUBLIC, anon, authenticated' in v16_codigo
rpc16=v16_codigo.split('CREATE OR REPLACE FUNCTION public.crm_adicionar_lead_advogado(')[1].split('$$;')[0]
assert "SECURITY DEFINER SET search_path = ''" in rpc16 and 'v_eu uuid := public.advogado_atual_id()' in rpc16 and 'public.crm_cargo_atual()' in rpc16, 'RPC de lead: autoria pelo JWT'
assert "v_cargo = 'socio' AND p_advogado_id IS NOT NULL" in rpc16, 'só o sócio escolhe o responsável (desenvolvedor isolado)'
assert 'dfu_' not in rpc16, 'o cadastro de lead não toca no estado do bot (dfu_*)'
assert v16_codigo.count('WITH (security_invoker = true)') == 2, 'views de leads precisam aplicar o RLS de quem consulta'
assert "f.etapa_funil = 'cliente_ativo' OR ct.ficha_id IS NOT NULL) AS convertido" in v16_codigo, 'convertido = definição da v13'
assert "a.cargo IN ('advogado', 'socio')" in v16_codigo.split('FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb, p_advogado_slug text)')[1].split('$$;')[0], 'link ?adv só de advogado ou sócio'
ofertar16=v16_codigo.split('CREATE OR REPLACE FUNCTION public.dfu_ofertar(')[1].split('$$;')[0]
assert 'AND (v_fixo IS NULL OR adv.id=v_fixo)' in ofertar16 and "cargo IN ('advogado','socio')" in ofertar16 and 'a.area=ANY(x.areas_atuacao)' in ofertar16, 'dfu_ofertar: advogado fixo só se atende a área'
assert "r.cargo IN ('advogado', 'socio', 'estagiario')" in v16_codigo.split('FUNCTION public.crm_atendimento_liga_formulario()')[1].split('$$;')[0], 'conversa real nunca liga em ficha de desenvolvedor'
assert "crm_cargo_atual() = 'socio'" in v16_codigo.split('FUNCTION public.crm_formularios_valida_advogado()')[1].split('$$;')[0], 'advogado padrão do formulário: só sócio'
# Edge: link individual validado antes do banco.
sfc16=(FN/'submeter-formulario-campanha/index.ts').read_text(encoding='utf-8')
assert 'slugAdvogadoValido(advUrl)' in sfc16 and 'p_advogado_slug: p.adv ?? advUrl' in sfc16
# CRM: nunca escreve em dfu_*; tela de leads fora do alcance do marketing digital.
for f in (CLI/'src').rglob('*.ts*'):
    # dfu_notas_internas é a exceção prevista na v3 (INSERT com política própria, sem UPDATE/DELETE).
    assert not re.search(r'from\("dfu_(?!notas_internas")[a-z_]+"\)\s*\.(insert|upsert|update|delete)', f.read_text(encoding='utf-8')), f'escrita direta em dfu_* ({f.name})'
leads_pg=(CLI/'src/app/painel/leads/page.tsx').read_text(encoding='utf-8')
assert 'podeVerLeadsPorAdvogado(perfil.cargo)' in leads_pg and 'veEquipeNosLeads(perfil.cargo)' in leads_pg
# v18 (aprovado): marketing digital passa a ver a tela de leads, só leitura (conferido no bloco v18).

# ===================== v17: "Novo atendimento" para todo advogado ativo =====================
v17=(MIG/'20261203_v17_permissao_novo_atendimento_advogados.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v17) and v17.count('$$') % 2 == 0 and v17.rstrip().endswith('COMMIT;'), 'v17: transação'
v17_codigo=sem_comentarios(v17)
assert 'CREATE POLICY' not in v17_codigo and 'GRANT INSERT' not in v17_codigo, 'v17 não abre INSERT direto em fichas (só a RPC cadastra)'
rpc17=v17_codigo.split('CREATE OR REPLACE FUNCTION public.crm_ficha_criar_manual(')[1].split('$$;')[0]
assert "v_cargo NOT IN ('advogado', 'socio', 'estagiario', 'desenvolvedor')" in rpc17 and 'marketing_digital' not in rpc17, 'marketing digital continua sem cadastrar'
assert "SECURITY DEFINER SET search_path = ''" in rpc17 and 'v_eu, ' in rpc17.split('VALUES')[1], 'responsável = quem cadastra (JWT)'
assert "lower(auth.jwt() ->> 'email')" in v17_codigo.split('FUNCTION public.advogado_atual_id()')[1].split('$$;')[0], 'identidade pelo e-mail do JWT'
assert 'UPDATE public.advogados SET ativo = true WHERE ativo IS NULL' in v17_codigo
assert 'crm_sem_perfil' in (CLI/'src/lib/atendimento-manual.ts').read_text(encoding='utf-8')

# ===================== v18: rastreamento ponta a ponta, qualificação estruturada e marketing =====================
v18=(MIG/'20261204_v18_rastreamento_ponta_a_ponta.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v18) and v18.count('$$') % 2 == 0 and v18.rstrip().endswith('COMMIT;'), 'v18: transação'
v18_codigo=sem_comentarios(v18)
assert 'DROP TABLE' not in v18_codigo.upper(), 'v18 não apaga tabela'
for proibido in ('CREATE OR REPLACE FUNCTION public.pode_acessar_ficha', 'FUNCTION public.dfu_', 'auth.uid()', 'ultima_atribuicao =',
                 'GRANT UPDATE', 'GRANT INSERT', 'CREATE POLICY "crm fichas'):
    assert proibido not in v18_codigo, f'v18: {proibido}'
# Marketing vê a jornada por função que filtra pelo cargo; nunca relato nem CPF; tabela crua continua fechada.
rast=v18_codigo.split('CREATE FUNCTION public.crm_rastreamento_leads()')[1].split('$$;')[0]
assert "SECURITY DEFINER SET search_path = ''" in rast and 'public.crm_cargo_atual()' in rast, 'jornada: cargo pelo JWT'
assert 'resumo_fatos' not in rast and not re.search(r'\bcpf\b', rast), 'jornada sem relato nem CPF (LGPD/sigilo)'
assert "WHEN eu.cargo = 'marketing_digital' THEN (f.advogado_id IS NULL OR adv.cargo IN ('advogado', 'socio', 'estagiario'))" in rast, 'marketing nunca vê ficha de desenvolvedor'
assert 'ELSE public.crm_pode_acessar_ficha_id(f.id)' in rast and 'WHEN eu.cargo IS NULL THEN false' in rast, 'demais cargos: o que já veem; sem perfil: nada'
assert v18_codigo.count('WITH (security_invoker = true)') == 3, 'views da jornada: security_invoker'
assert 'vw_rastreamento_ponta_a_ponta, public.vw_marketing_leads_advogados,\n  public.vw_resumo_marketing_advogados FROM PUBLIC, anon' in v18_codigo
assert 'REVOKE ALL ON FUNCTION public.crm_qualificacao_registrar(text, jsonb) FROM PUBLIC, anon, authenticated' in v18_codigo, 'registro do bot: só service_role'
assert "public.crm_form_enviar(text, jsonb, text, jsonb) FROM PUBLIC, anon, authenticated" in v18_codigo, 'envio do formulário: só service_role'
assert 'REVOKE ALL ON public.crm_templates_qualificacao FROM PUBLIC, anon, authenticated' in v18_codigo
tpl18=v18.split('$fluxo$')[1]
assert not re.search(r'R\$|%|garant|com certeza', tpl18, re.I), 'roteiro de qualificação sem valores nem promessa (OAB)'
env18=v18_codigo.split('FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb, p_advogado_slug text, p_qualificacao jsonb)')[1].split('$$;')[0]
assert "'notificar', CASE WHEN v_whats IS NOT NULL" in env18 and 'resumo' not in env18.split("'notificar'")[1], 'aviso ao advogado sem o relato'
assert "a.cargo IN ('advogado', 'socio')" in env18, 'v18 mantém o link ?adv só de advogado ou sócio'
# Edge: qualificação em lista fechada. A ficha fica só no CRM: nenhum aviso ao WhatsApp do advogado.
fl18=(FN/'_shared/ficha-lead.ts').read_text(encoding='utf-8')
assert 'resumo_fatos' not in fl18 and 'export const CAMPOS_QUALIFICACAO' in fl18
assert not re.search(r'corpoAvisoLead|montarMensagemLead|messaging_product', fl18), 'ficha-lead.ts não monta mensagem de WhatsApp'
sfc18=(FN/'submeter-formulario-campanha/index.ts').read_text(encoding='utf-8')
for proibido18 in ('/messages`', 'avisarAdvogado', 'r.notificar', 'CRM_URL', 'WHATSAPP_TEMPLATE_FICHA_LEAD', 'WHATSAPP_TEMPLATE_IDIOMA',
                   'WHATSAPP_PHONE_NUMBER_ID', 'META_ACCESS_TOKEN', 'ficha-lead.ts'):
    assert proibido18 not in sfc18, f'submeter-formulario-campanha não envia a ficha ao WhatsApp do advogado ({proibido18})'
assert 'if (p.qualificacao) args.p_qualificacao = p.qualificacao' in sfc18, 'sem qualificação, mesma chamada da v16'
campos_sql=re.findall(r"'([a-z_]+)'", v18_codigo.split('CONSTRAINT perguntas_campo_valido')[1].split(';')[0])
campos_sql=[c for c in campos_sql if c not in ('nome', 'telefone')]
campos_ts=re.findall(r'"([a-z_]+)"', fl18.split('export const CAMPOS_PERFIL')[1].split('] as const;\nexport type')[0])
campos_crm=re.findall(r'"([a-z_]+)"', (CLI/'src/lib/qualificacao-regras.ts').read_text(encoding='utf-8').split('export const CAMPOS_QUALIFICACAO = [')[1].split('] as const')[0])
assert sorted(campos_sql)==sorted(campos_ts)==sorted(campos_crm) and len(campos_crm)==15, 'campos de qualificação iguais no banco, na Edge e no CRM'
# CRM: dados do link saem da URL antes do Pixel; marketing só lê; jornada só pela view.
pub18=(CLI/'src/components/formularios/formulario-publico.tsx').read_text(encoding='utf-8')
assert 'buscaSemQualificacao' in pub18 and pub18.index('window.history.replaceState') < pub18.index('carregarPixel(def.meta_pixel_id)'), 'qualificação sai da URL antes do Pixel'
leads18=(CLI/'src/app/painel/leads/page.tsx').read_text(encoding='utf-8')
assert 'podeEditarLeads(perfil.cargo)' in leads18 and '{podeEditar && (' in leads18 and 'JornadaLeadModal' in leads18
regras18=(CLI/'src/lib/leads-advogados-regras.ts').read_text(encoding='utf-8')
assert 'cargo !== "marketing_digital"' in regras18, 'marketing digital vê os leads, mas não cadastra nem muda etapa'
rast_crm=(CLI/'src/lib/rastreamento.ts').read_text(encoding='utf-8')
assert 'vw_rastreamento_ponta_a_ponta' in rast_crm and 'fichas_clientes' not in rast_crm and 'resumo_fatos' not in rast_crm

# ===================== v19: Diagnóstico de Dívidas Tributárias e classificação automática =====================
v19=(MIG/'20261204_v19_formulario_diagnostico_tributario.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v19) and v19.count('$$') % 2 == 0 and v19.rstrip().endswith('COMMIT;'), 'v19: transação'
v19_codigo=sem_comentarios(v19)
assert 'DROP TABLE' not in v19_codigo.upper() and 'SECURITY DEFINER' not in v19_codigo, 'v19 não apaga tabela nem cria SECURITY DEFINER'
for proibido in ('FUNCTION public.pode_acessar_ficha', 'FUNCTION public.dfu_', 'FUNCTION public.crm_form_enviar', 'auth.uid()',
                 'GRANT UPDATE', 'GRANT INSERT', 'CREATE POLICY', 'ultima_atribuicao ='):
    assert proibido not in v19_codigo, f'v19: {proibido}'
assert '20261204_v19_formulario_diagnostico_tributario.sql' in (ROOT/'04-banco-dados/tests/aplicar.mjs').read_text(encoding='utf-8'), 'v19 na lista MIGRACOES'
# Campos: CHECK = construtor (salvar) = CRM (15 + 8) = Edge (15 + 8); o diagnóstico nunca vem pela URL nem pelo corpo.
def lista_ts(txt, nome):
    return re.findall(r'"([a-z_]+)"', txt.split(f'export const {nome} = [')[1].split('] as const')[0])
qr19=(CLI/'src/lib/qualificacao-regras.ts').read_text(encoding='utf-8')
fl19=(FN/'_shared/ficha-lead.ts').read_text(encoding='utf-8')
diag_crm, diag_edge = lista_ts(qr19, 'CAMPOS_DIAGNOSTICO'), lista_ts(fl19, 'CAMPOS_DIAGNOSTICO')
check19=[c for c in re.findall(r"'([a-z_]+)'", v19_codigo.split('CONSTRAINT perguntas_campo_valido')[1].split(';')[0]) if c not in ('nome', 'telefone')]
salvar19=re.findall(r"'([a-z_]+)'", v19_codigo.split("p->>'campo' NOT IN (")[1].split(') THEN')[0])
assert len(diag_crm)==8 and diag_crm==diag_edge, 'campos do diagnóstico iguais no CRM e na Edge'
assert sorted(check19)==sorted(salvar19)==sorted(campos_crm+diag_crm)==sorted(campos_ts+diag_edge) and len(check19)==23, \
    'campos de "Salvar como" iguais no CHECK, no construtor, no CRM e na Edge (15 + 8)'
assert 'const LISTA = CAMPOS_QUALIFICACAO as readonly string[]' in fl19 and 'CAMPOS_DIAGNOSTICO' not in (FN/'_shared/formularios.ts').read_text(encoding='utf-8'), \
    'Edge: diagnóstico fora da qualificação aceita no corpo (prioridade não se forja)'
assert 'for (const k of CAMPOS_QUALIFICACAO)' in qr19.split('export function qualificacaoDaUrl')[1].split('\n}\n')[0], 'CRM: diagnóstico fora do link da campanha'
# Rótulos dos códigos: banco (crm_diagnostico_rotulo) = CRM (CODIGOS).
rot_sql=set(re.findall(r"\('([a-z_]+)', '([a-z0-9_]+)', '([^']+)'\)", v19_codigo.split('FUNCTION public.crm_diagnostico_rotulo')[1].split('$$;')[0]))
codigos_ts=qr19.split('export const CODIGOS')[1].split('\n};\n')[0]
rot_ts=set()
for c in diag_crm:
    bloco=codigos_ts.split(f'  {c}: {{')[1].split('}')[0]
    rot_ts |= {(c, k, v) for k, v in re.findall(r'([a-z0-9_]+): "([^"]+)"', bloco)}
assert rot_sql==rot_ts and len(rot_sql)==38, 'rótulos do diagnóstico iguais no banco e no CRM'
# Perguntas oficiais: as mesmas no formulário da migração e no modelo do CRM.
perg_sql=json.loads(v19.split('$perguntas$')[1])
seq_sql=[s for q in perg_sql[:8] for s in [q['campo'], q['texto_pergunta'], *q['opcoes']]]
seq_ts=re.findall(r'"([^"]+)"', qr19.split('export const DIAGNOSTICO_TRIBUTARIO')[1].split('\n];\n')[0])
assert seq_sql==seq_ts and [q['tipo'] for q in perg_sql[8:]]==['nome', 'telefone'], 'perguntas do diagnóstico iguais na migração e no modelo do CRM'
# Classificação: o banco decide; o gatilho grava a prioridade só com diagnóstico; status recalculado.
gat19=v19_codigo.split('FUNCTION public.crm_fichas_qualificacao()')[1].split('$$;')[0]
assert "NEW.qualificacao_dados ? 'prioridade_diagnostico'" in gat19 and "NEW.prioridade := NEW.qualificacao_dados->>'prioridade_diagnostico'" in gat19
assert 'RETURN o || public.crm_diagnostico_classificar(o)' in v19_codigo, 'prioridade e selo sempre recalculados (nunca aceitos de fora)'
assert 'DIAGNOSTICO_TRIBUTARIO' in qr19 and 'presetDiagnosticoTributario' in (CLI/'src/components/marketing/formularios/editor-formulario.tsx').read_text(encoding='utf-8')
assert 'classificacaoDiagnostico' in (CLI/'src/components/leads/jornada-lead-modal.tsx').read_text(encoding='utf-8')

# ===================== v20: Kanban estilo Projuris =====================
v20=(MIG/'20261205_v20_kanban_projuris.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v20) and v20.count('$$') % 2 == 0 and v20.rstrip().endswith('COMMIT;'), 'v20: transação'
v20_codigo=sem_comentarios(v20)
assert 'crm_diagnostico_classificar(jsonb)' in v20_codigo.split('crm20_preflight')[1], 'v20 confere que a v19 foi aplicada'
for proibido in ('DROP TABLE', 'FUNCTION public.pode_acessar_ficha', 'FUNCTION public.dfu_', 'FUNCTION public.crm_fichas_lead', 'auth.uid()',
                 "search_path = public", 'GRANT INSERT', 'GRANT UPDATE', 'GRANT DELETE', 'GRANT ALL ON public.crm_kanban_tarefas, public.crm_kanban_checklists, public.crm_kanban_comentarios TO authenticated'):
    assert proibido not in v20_codigo, f'v20: {proibido}'
assert 'REVOKE ALL ON public.crm_kanban_tarefas, public.crm_kanban_checklists, public.crm_kanban_comentarios FROM PUBLIC, anon, authenticated' in v20_codigo
assert 'GRANT SELECT ON public.crm_kanban_tarefas, public.crm_kanban_checklists, public.crm_kanban_comentarios TO authenticated' in v20_codigo, \
    'Kanban: authenticated só lê (escrita só pelas RPCs; movimentação não se forja)'
definers20=re.findall(r"CREATE OR REPLACE FUNCTION public\.(crm_kanban_[a-z_]+)\([^$]*?SECURITY DEFINER SET search_path = ''", v20_codigo, re.S)
assert sorted(set(definers20))==['crm_kanban_checklist_salvar','crm_kanban_comentario_criar','crm_kanban_comercial','crm_kanban_mover_card',
    'crm_kanban_tarefa_atualizar','crm_kanban_tarefa_criar'], f'v20: SECURITY DEFINER inesperado {definers20}'
assert v20_codigo.count('public.crm_kanban_exigir_operador()') >= 6 and "v_cargo NOT IN ('socio', 'advogado', 'estagiario', 'desenvolvedor')" in v20_codigo, \
    'RPCs do Kanban recusam marketing_digital e quem não tem perfil'
com20=v20_codigo.split('FUNCTION public.crm_kanban_comercial()')[1].split('$$;')[0]
assert 'resumo_fatos' not in com20 and not re.search(r'\bcpf\b', com20), 'quadro comercial sem relato nem CPF'
assert "WHEN eu.cargo = 'marketing_digital' THEN (f.advogado_id IS NULL OR adv.cargo IN ('advogado', 'socio', 'estagiario'))" in com20, 'marketing nunca vê ficha de teste'
assert v20_codigo.count('WITH (security_invoker = true)') == 2
# Colunas: banco (crm_kanban_rotulo_coluna) = kanban-regras.ts = ETAPA_INFO (funil.ts).
rot20=re.findall(r"\('(ficha|tarefa)', '([a-z_]+)', '([^']+)'\)", v20_codigo.split('FUNCTION public.crm_kanban_rotulo_coluna')[1].split('$$;')[0])
kr=(CLI/'src/lib/kanban-regras.ts').read_text(encoding='utf-8')
def colunas_ts(nome): return re.findall(r'\{ id: "([a-z_]+)", label: "([^"]+)" \}', kr.split(f'export const {nome} = [')[1].split('] as const')[0])
assert [(c,l) for t,c,l in rot20 if t=='ficha']==colunas_ts('COLUNAS_COMERCIAL'), 'colunas comerciais iguais no banco e no CRM'
assert [(c,l) for t,c,l in rot20 if t=='tarefa']==colunas_ts('COLUNAS_JURIDICAS'), 'colunas jurídicas iguais no banco e no CRM'
funil=(CLI/'src/lib/funil.ts').read_text(encoding='utf-8')
assert all(re.search(rf'\b{c}: \{{ numero: [^,]+, label: "{re.escape(l)}"', funil) for c,l in colunas_ts('COLUNAS_COMERCIAL')), 'colunas comerciais = etapas reais do funil'
assert re.findall(r"'([a-z]+)'", v20_codigo.split("coluna          text NOT NULL DEFAULT 'triagem'")[1].split(')),')[0])==[c for c,_ in colunas_ts('COLUNAS_JURIDICAS')], 'CHECK da coluna = esteira do CRM'
# CRM: lê só pelas views e escreve só pelas RPCs; marketing só leitura; menu e layout.
kl=(CLI/'src/lib/kanban.ts').read_text(encoding='utf-8')
assert not re.search(r'\.from\("crm_kanban_[a-z]+"\)\.(insert|update|upsert|delete)|\.from\("fichas_clientes"\)', kl), 'Kanban: sem escrita direta nem leitura de fichas_clientes'
colunas_kl=' '.join(re.findall(r'const COLUNAS_[A-Z]+ =\s*((?:"[^"]*"\s*\+?\s*)+);', kl))
assert 'vw_kanban_comercial_leitura' in kl and 'resumo_fatos' not in kl and colunas_kl and not re.search(r'\bcpf\b', colunas_kl), \
    'Kanban: colunas lidas sem relato nem CPF'
assert 'cargo === "marketing_digital" ? ["comercial"] : []' in kr and 'podeOperarKanban(cargo) || cargo === "marketing_digital"' in kr
assert '"/painel/kanban"' in (CLI/'src/components/painel/sidebar.tsx').read_text(encoding='utf-8')
assert 'ROTA_KANBAN' in (CLI/'src/lib/marketing-regras.ts').read_text(encoding='utf-8').split('export function rotaPermitidaMarketing')[1], 'marketing abre o Kanban (só leitura)'
assert '20261205_v20_kanban_projuris.sql' in (ROOT/'04-banco-dados/tests/aplicar.mjs').read_text(encoding='utf-8'), 'v20 na lista MIGRACOES'

# ===================== v21: hardening da auditoria AppSec v18–v20 =====================
v21=(MIG/'20261206_v21_hardening_seguranca.sql').read_text(encoding='utf-8')
assert re.search(r'BEGIN\s*;',v21) and v21.count('$$') % 2 == 0 and v21.rstrip().endswith('COMMIT;'), 'v21: transação'
v21_codigo=sem_comentarios(v21)
assert 'crm_kanban_mover_card(text, uuid, text, text)' in v21_codigo.split('crm21_preflight')[1], 'v21 confere que a v20 foi aplicada'
for proibido in ('DROP TABLE', 'CREATE POLICY', 'DROP POLICY', 'GRANT INSERT', 'GRANT UPDATE', 'GRANT DELETE', 'FUNCTION public.pode_acessar_ficha',
                 'FUNCTION public.dfu_', 'FUNCTION public.crm_fichas_lead', 'auth.uid()', 'search_path = public'):
    assert proibido not in v21_codigo, f'v21: {proibido}'
definers21=sorted(set(re.findall(r"CREATE OR REPLACE FUNCTION public\.([a-z_]+)\([^$]*?SECURITY DEFINER SET search_path = ''", v21_codigo, re.S)))
assert definers21==['crm_kanban_checklist_salvar','crm_kanban_mover_card','crm_kanban_tarefa_atualizar'], f'v21: nenhuma SECURITY DEFINER nova {definers21}'
for rpc21 in ('crm_kanban_mover_card(', 'crm_kanban_tarefa_atualizar(', 'crm_kanban_checklist_salvar('):
    corpo21=v21_codigo.split('CREATE OR REPLACE FUNCTION public.'+rpc21)[1].split('$$;')[0]
    assert 'public.crm_kanban_pode_editar(' in corpo21, f'v21: {rpc21} escreve só com crm_kanban_pode_editar (ver não basta)'
assert 'REVOKE ALL ON FUNCTION public.crm_kanban_pode_editar(text, uuid) FROM PUBLIC, anon, authenticated' in v21_codigo
env21=v21_codigo.split('FUNCTION public.crm_form_enviar(p_sessao text, p_respostas jsonb, p_advogado_slug text, p_qualificacao jsonb)')[1].split('$$;')[0]
descartadas21=env21.split('p_qualificacao - ARRAY[')[1].split(']')[0]
for c in ('tipo_divida', 'valor_divida', 'regime_tributario', 'situacao_divida', 'maior_problema', 'resultado_buscado',
          'decisor_financeiro', 'prazo_resolucao', 'prioridade_diagnostico', 'classificacao_diagnostico'):
    assert f"'{c}'" in descartadas21, f'v21: p_qualificacao nunca traz {c} (o diagnóstico só vem das respostas)'
assert 'public.crm_remover_documento(v)' in v21_codigo.split('FUNCTION public.crm_qualificacao_normalizar(p jsonb)')[1].split('$$;')[0]
assert 'public.crm_documento_no_texto(v)' in v21_codigo.split('FUNCTION public.crm_kanban_texto(')[1].split('$$;')[0]
assert '20261206_v21_hardening_seguranca.sql' in (ROOT/'04-banco-dados/tests/aplicar.mjs').read_text(encoding='utf-8'), 'v21 na lista MIGRACOES'
ntf=(ROOT/'02-backend-integracao/supabase/functions/notificar-reuniao-advogado/index.ts').read_text(encoding='utf-8')
assert 'b.length < MIN_TOKEN' in ntf and 'const MIN_TOKEN = 32' in ntf, 'aviso de reunião: token curto não autentica'
dsp=(ROOT/'02-backend-integracao/supabase/functions/disparar-conversao-ads/index.ts').read_text(encoding='utf-8')
assert 'b.length < MIN_TOKEN' in dsp and 'const MIN_TOKEN = 32' in dsp, 'disparo de conversões: ADS_DISPARO_TOKEN curto não autentica'
skill=(ROOT/'.claude/skills/appsec-juridico/SKILL.md').read_text(encoding='utf-8')
for item in ('5.1 Ver não é editar', '5.2 Sem edição de tarefa de outra carteira', '5.3 CPF/CNPJ com dígitos verificadores',
             '5.4 Diagnóstico e prioridade nunca vêm do link', '5.5 Tokens internos com no mínimo 32 caracteres',
             'NOTIFICACOES_TOKEN', 'ADS_DISPARO_TOKEN', 'crm_kanban_pode_editar', 'crm_documento_valido'):
    assert item in skill, f'skill appsec-juridico: verificação permanente ausente ({item})'

# v22: Prospecção Outbound (Motor Outbound WhatsApp). Webhook fechado sem token forte; ficha só pela RPC
# da chave de servidor; a chave do Motor só no servidor do CRM; tela e rotas só para sócio/titular.
v22=(MIG/'20261208_v22_prospeccao_outbound.sql').read_text(encoding='utf-8')
assert '20261208_v22_prospeccao_outbound.sql' in (ROOT/'04-banco-dados/tests/aplicar.mjs').read_text(encoding='utf-8'), 'v22 na lista MIGRACOES'
assert 'SECURITY DEFINER' not in v22.split('FUNCTION public.crm_outbound_receber_lead')[1].split('$$;')[0].split('AS $$')[0], 'v22: RPC do webhook sem SECURITY DEFINER'
assert 'REVOKE ALL ON FUNCTION public.crm_outbound_receber_lead(jsonb, text) FROM PUBLIC, anon, authenticated' in v22
assert 'GRANT SELECT ON public.crm_outbound_mensagens TO authenticated' in v22 and 'crm_pode_acessar_ficha_id(ficha_id)' in v22, 'v22: histórico só leitura, pela visibilidade da ficha'
assert v22.count('crm_remover_documento(') >= 5, 'v22: textos do Motor sem CPF/CNPJ (LGPD)'
RLO=FN/'receber-lead-outbound'
rlo=(RLO/'index.ts').read_text(encoding='utf-8')
for arq in (RLO/'index.ts', RLO/'payload.ts'):
    t22=arq.read_text(encoding='utf-8')
    assert 'console.' not in t22, f'receber-lead-outbound/{arq.name} não deve logar'
    n_fetch=len(re.findall(r'(?<![\w.])fetch\(', t22)); n_redir=t22.count('redirect: "error"')
    assert n_redir>=n_fetch, f'receber-lead-outbound/{arq.name}: {n_fetch} fetch e só {n_redir} com redirect: "error"'
    assert not re.search(r'if \(bloqueado\(ip\)\) return', t22), f'{arq.name}: bloqueio por IP antes da autenticação'
assert 'const MIN_TOKEN = 32' in rlo and 'token.length < MIN_TOKEN' in rlo, 'receber-lead-outbound: sem OUTBOUND_WEBHOOK_TOKEN forte a função fica fechada'
assert rlo.index('fixedTimeEquals(req.headers.get("x-outbound-webhook-token")') < rlo.index('bloqueado(ip)'), 'token antes do limite por IP'
assert 'rpc("crm_outbound_receber_lead"' in rlo and 'dados_extras' not in rlo.split('Deno.serve')[1], 'receber-lead-outbound: banco só pela RPC, sem dados_extras'
assert re.search(r'\[functions\.receber-lead-outbound\]\s*\nverify_jwt = false', cfg_supa), 'receber-lead-outbound no config.toml'
srv22=(CLI/'src/lib/outbound-servidor.ts').read_text(encoding='utf-8')
assert '"x-org-api-key": chave' in srv22 and 'redirect: "error"' in srv22 and 'rpc("crm_cargo_atual")' in srv22, 'rotas outbound: sessão + cargo e chave do Motor só no servidor'
for f in (CLI/'src').rglob('*.ts*'):
    if f.name != 'outbound-servidor.ts':
        t_o=f.read_text(encoding='utf-8')
        assert 'OUTBOUND_API_KEY' not in t_o and 'MOTOR_OUTBOUND_URL' not in t_o, f'chave/URL do Motor fora do servidor ({f.name})'
for rota in ('resumo', 'campanhas', 'importar-lote', 'templates', 'templates/enviar', 'historico'):
    t_r=(CLI/f'src/app/api/outbound/{rota}/route.ts').read_text(encoding='utf-8')
    assert t_r.count('await autenticar(req)') == t_r.count('export async function'), f'/api/outbound/{rota}: toda rota confere a sessão'
assert '"/painel/prospeccao/outbound"' in (CLI/'src/components/painel/sidebar.tsx').read_text(encoding='utf-8')
# 13/12/2026: a tela foi para tela-prospeccao-outbound.tsx (carregada só fora do modo suspenso); o cargo continua conferido nela.
assert 'podeUsarOutbound(perfil?.cargo)' in (CLI/'src/components/prospeccao-outbound/tela-prospeccao-outbound.tsx').read_text(encoding='utf-8')

# 13/12/2026: suspensão da aba Prospecção (Motor Outbound). Sem a variável, a aba fica suspensa (falha fechada);
# toda rota da prospecção trava antes da sessão; a agenda da Cláudia (receptivo) nunca é travada aqui.
ctl=(CLI/'src/lib/prospeccao-controle.ts').read_text(encoding='utf-8')
assert 'lerModoAba(process.env.NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA)' in ctl and ': "suspensa"' in ctl, 'aba da prospecção: padrão suspensa'
assert 'import' not in ctl.split('*/', 1)[1].split('export', 1)[0], 'prospeccao-controle.ts deve ser puro (testável no Node)'
for rota in ('resumo', 'templates', 'historico', 'campanhas', 'importar-lote', 'templates/enviar'):
    t_r=(CLI/f'src/app/api/outbound/{rota}/route.ts').read_text(encoding='utf-8')
    for f_r in t_r.split('export async function')[1:]:
        assert 'exigirProspeccao(' in f_r and f_r.index('exigirProspeccao(') < f_r.index('await autenticar(req)'), f'/api/outbound/{rota}: trava da prospecção antes da sessão'
for rota in ('horarios-disponiveis', 'agendar-reuniao'):
    assert 'exigirProspeccao' not in (CLI/f'src/app/api/outbound/{rota}/route.ts').read_text(encoding='utf-8'), f'/api/outbound/{rota}: agenda da Cláudia não é travada'
pag=(CLI/'src/app/painel/prospeccao/outbound/page.tsx').read_text(encoding='utf-8')
assert 'MODO === "suspensa"' in pag and 'nova-campanha-form' not in pag and 'importar-planilha' not in pag, 'página suspensa sem formulários'
assert 'abaNoMenu(modoAbaProspeccao())' in (CLI/'src/components/painel/sidebar.tsx').read_text(encoding='utf-8'), 'menu: Prospecção só fora do modo suspenso'

# v23: conversa completa com a IA (Cláudia), catálogo de templates e envio individual. Sem SECURITY DEFINER;
# histórico e resumo só leitura pela visibilidade da ficha; envio individual estrito e com "Não contatar".
v23=(MIG/'20261210_v23_outbound_historico_ia.sql').read_text(encoding='utf-8')
assert '20261210_v23_outbound_historico_ia.sql' in (ROOT/'04-banco-dados/tests/aplicar.mjs').read_text(encoding='utf-8'), 'v23 na lista MIGRACOES'
assert 'SECURITY DEFINER' not in re.sub(r'--[^\n]*', '', v23), 'v23: nenhuma função SECURITY DEFINER'
for fn23 in ('crm_outbound_receber_lead(jsonb, text)', 'crm_outbound_gravar_mensagem(uuid, text, text, text, timestamptz, text, text)'):
    assert f'REVOKE ALL ON FUNCTION public.{fn23} FROM PUBLIC, anon, authenticated' in v23, f'v23: {fn23} só da service_role'
assert 'GRANT SELECT ON public.crm_outbound_leads TO authenticated' in v23 and v23.count('crm_pode_acessar_ficha_id(ficha_id)') >= 1, 'v23: resumo da IA só leitura, pela visibilidade da ficha'
assert v23.count('crm_remover_documento(') >= 8, 'v23: conversa e resumo do Motor sem CPF/CNPJ (LGPD)'
assert 'MAX_HISTORICO' in (RLO/'payload.ts').read_text(encoding='utf-8'), 'receber-lead-outbound: histórico limitado'
env23=(CLI/'src/app/api/outbound/templates/enviar/route.ts').read_text(encoding='utf-8')
assert 'validarEnvioTemplate(' in env23 and 'contemDocumentoPessoal' in env23, '/templates/enviar: corpo estrito e sem CPF/CNPJ'
assert env23.index('contatoBloqueadoNoCrm(') < env23.index('chamarMotor('), '/templates/enviar: Não contatar conferido antes do Motor'
assert 'registrarEnvio(' in env23, '/templates/enviar: limite de envios por usuário'
assert 'resumirHistoricoMotor(' in (CLI/'src/app/api/outbound/historico/route.ts').read_text(encoding='utf-8'), '/historico: dados_extras e ids do Motor não vão ao navegador'
assert 'marketing_digital' in (CLI/'src/components/leads/jornada-lead-modal.tsx').read_text(encoding='utf-8'), 'Jornada: conversa da prospecção fora do marketing'

# v24: tipo de caso da campanha e agenda da IA (horários livres e reunião). Sem SECURITY DEFINER; RPCs só da
# service_role; reunião pelo mesmo INSERT do bot (gatilhos de grade, sobreposição, Google e aviso no WhatsApp).
v24=(MIG/'20261211_v24_outbound_tipo_caso_agendamento_ia.sql').read_text(encoding='utf-8')
v24_sem_coment=re.sub(r'--[^\n]*', '', v24)
assert '20261211_v24_outbound_tipo_caso_agendamento_ia.sql' in (ROOT/'04-banco-dados/tests/aplicar.mjs').read_text(encoding='utf-8'), 'v24 na lista MIGRACOES'
assert 'SECURITY DEFINER' not in v24_sem_coment, 'v24: nenhuma função SECURITY DEFINER'
for fn24 in ('crm_outbound_tipo_caso(text)', 'crm_outbound_tipo_caso_definir(uuid, text)', 'crm_outbound_horarios(text, uuid, text, integer, integer, integer)',
             'crm_outbound_agendar_reuniao(jsonb, text)', 'crm_notificacoes_retirar(integer)'):
    assert re.search(r'REVOKE ALL ON FUNCTION[^;]*public\.'+re.escape(fn24)+r'[^;]*FROM PUBLIC, anon, authenticated;', v24), f'v24: {fn24} só da service_role'
assert 'GRANT INSERT (motor_campanha_id, tipo_caso) ON public.crm_outbound_campanhas TO authenticated' in v24, 'v24: CRM grava só o tipo da campanha (autoria pelo banco)'
assert 'GRANT SELECT ON public.crm_outbound_agendamentos TO authenticated' in v24 and 'crm_pode_acessar_ficha_id(ficha_id)' in v24, 'v24: agendamentos só leitura, pela visibilidade da ficha'
assert 'crm_slot_motivo(' in v24 and 'INSERT INTO public.agenda_advogados' in v24, 'v24: grade e agenda do atendimento receptivo (mesmos gatilhos)'
assert 'GRANT UPDATE' not in v24_sem_coment, 'v24: tipo_caso fora do GRANT de UPDATE (só o servidor grava)'
OAG=FN/'outbound-agenda'
oag=(OAG/'index.ts').read_text(encoding='utf-8')
for arq in (OAG/'index.ts', OAG/'regras.ts'):
    t24=arq.read_text(encoding='utf-8')
    assert 'console.' not in t24, f'outbound-agenda/{arq.name} não deve logar'
    n_fetch=len(re.findall(r'(?<![\w.])fetch\(', t24)); n_redir=t24.count('redirect: "error"')
    assert n_redir>=n_fetch, f'outbound-agenda/{arq.name}: {n_fetch} fetch e só {n_redir} com redirect: "error"'
    assert not re.search(r'if \(bloqueado\(ip\)\) return', t24), f'outbound-agenda/{arq.name}: bloqueio por IP antes da autenticação'
assert 'const MIN_TOKEN = 32' in oag and 'token.length < MIN_TOKEN' in oag, 'outbound-agenda: sem OUTBOUND_WEBHOOK_TOKEN forte a função fica fechada'
assert oag.index('fixedTimeEquals(req.headers.get("x-outbound-webhook-token")') < oag.index('bloqueado(ip)'), 'outbound-agenda: token antes do limite por IP'
assert 'rpc("crm_outbound_horarios"' in oag and 'rpc("crm_outbound_agendar_reuniao"' in oag, 'outbound-agenda: banco só pelas RPCs'
assert re.search(r'\[functions\.outbound-agenda\]\s*\nverify_jwt = false', cfg_supa), 'outbound-agenda no config.toml'
# v25: aviso da reunião da IA (Cláudia) = WhatsApp sem link; worker só da service_role.
v25=(MIG/'20261211_v25_aviso_reuniao_ia_whatsapp.sql').read_text(encoding='utf-8')
assert '20261211_v25_aviso_reuniao_ia_whatsapp.sql' in (ROOT/'04-banco-dados/tests/aplicar.mjs').read_text(encoding='utf-8'), 'v25 na lista MIGRACOES'
assert 'SECURITY DEFINER' not in re.sub(r'--[^\n]*', '', v25), 'v25: nenhuma função SECURITY DEFINER'
assert re.search(r'REVOKE ALL ON FUNCTION[^;]*public\.crm_notificacoes_retirar\(integer\)[^;]*FROM PUBLIC, anon, authenticated;', v25), 'v25: worker de avisos só da service_role'
assert not re.search(r'\b(UPDATE|INSERT INTO|DELETE FROM)\s+public\.agenda_advogados', v25), 'v25: não altera a agenda (só o que o worker lê)'
msg25=(FN/'notificar-reuniao-advogado/mensagem.ts').read_text(encoding='utf-8')
assert 'agendado_pela_ia' in msg25 and 'no horário agendado' in msg25, 'v25: aviso da IA com instrução de contato'
# v26: todo o agendamento da Cláudia (horários, confirmação, aviso ao advogado e agenda do CRM) só no
# horário de Brasília. A janela de disparo das campanhas (America/Cuiaba no Motor) é outra coisa e não muda.
assert 'const TZ = "America/Sao_Paulo"' in msg25 and 'horário de Brasília' in msg25, 'v26: aviso da IA no horário de Brasília'
reg24=(FN/'outbound-agenda/regras.ts').read_text(encoding='utf-8')
assert 'export const FUSO = "America/Sao_Paulo"' in reg24 and '(horário de Brasília)' in reg24, 'v26: agenda da IA no horário de Brasília'
for arq in [*(FN/'outbound-agenda').glob('*.ts'), FN/'notificar-reuniao-advogado/mensagem.ts',
            CLI/'src/app/api/outbound/horarios-disponiveis/route.ts', CLI/'src/app/api/outbound/agendar-reuniao/route.ts']:
    if arq.name.endswith('.test.ts'): continue
    assert not re.search(r'cuiab', arq.read_text(encoding='utf-8'), re.I), f'v26: referência a Cuiabá no agendamento ({arq.name})'
for rel in ('src/app/painel/agenda/page.tsx', 'src/components/agenda/calendario-mensal.tsx'):
    ag=(CLI/rel).read_text(encoding='utf-8')
    assert 'fmtHoraBrasilia' in ag and not re.search(r'\bfmtHora\.format', ag), f'v26: {rel} fora do horário de Brasília'
# v26: fuso oficial = Brasília em todas as telas (formatadores, "hoje", datetime-local) e na janela de disparo.
for f in (CLI/'src').rglob('*.ts*'):
    t=f.read_text(encoding='utf-8')
    for m in re.finditer(r'new Intl\.DateTimeFormat\("pt-BR"(?:\)|, \{[^}]*\})', t):
        assert 'timeZone' in m.group(0), f'v26: formatador sem timeZone (fuso do aparelho) em {f.name}'
    # reuniao-modal.tsx (protegido) importa os utilitários de Brasília com os nomes antigos.
    aliases = 'deInputBrasilia as deInputLocal' in t and 'paraInputBrasilia as paraInputLocal' in t
    proibido = r'\b(toLocaleDateString|toLocaleTimeString)\(' if aliases else r'\b(paraInputLocal|deInputLocal|toLocaleDateString|toLocaleTimeString)\b'
    assert not re.search(proibido, t), f'v26: data no fuso do aparelho em {f.name}'
assert 'export const FUSO_OUTBOUND = "America/Sao_Paulo"' in (CLI/'src/lib/outbound-regras.ts').read_text(encoding='utf-8'), 'v26: janela de disparo no horário de Brasília'
modal=(CLI/'src/components/agenda/reuniao-modal.tsx').read_text(encoding='utf-8')
assert 'deInputBrasilia as deInputLocal' in modal and 'paraInputBrasilia as paraInputLocal' in modal and '.getDay()' not in modal, 'v26: formulário de reunião fora do horário de Brasília'
srv24=(CLI/'src/lib/outbound-agenda-servidor.ts').read_text(encoding='utf-8')
assert 'redirect: "error"' in srv24 and 'SERVICE_ROLE' not in srv24 and 'OUTBOUND_WEBHOOK_TOKEN' not in srv24.split('*/', 1)[1], 'rotas da agenda da IA: só repassam à Edge (sem chave de servidor nem token no Next)'
for rota in ('horarios-disponiveis', 'agendar-reuniao'):
    assert 'repassarParaAgenda(req' in (CLI/f'src/app/api/outbound/{rota}/route.ts').read_text(encoding='utf-8'), f'/api/outbound/{rota}'
assert 'tipo_caso' not in (CLI/'src/app/api/outbound/campanhas/route.ts').read_text(encoding='utf-8').split('const CRIAR')[1].split(';')[0], 'tipo_caso não vai ao Motor (schema estrito)'
assert 'injetarTipoCaso(' in (CLI/'src/app/api/outbound/importar-lote/route.ts').read_text(encoding='utf-8'), 'importação: tipo de caso lido do CRM, não do navegador'
for f in (CLI/'src').rglob('*.ts*'):
    if f.name not in ('tipo-caso-ficha.ts',) and re.search(r'from\("fichas_clientes"\)[^;]*tipo_caso', f.read_text(encoding='utf-8')):
        raise AssertionError(f'fichas_clientes.tipo_caso só é lido em src/lib/tipo-caso-ficha.ts ({f.name})')
assert not re.search(r'\.(update|insert|upsert|delete|rpc)\(', (CLI/'src/lib/tipo-caso-ficha.ts').read_text(encoding='utf-8')), 'tipo-caso-ficha.ts deve ser só leitura'

# v3: o item virou "Atendimentos" (inbox bot + humano); o que importa é a rota no menu.
assert '"/painel/atendimentos"' in (CLI/'src/components/painel/sidebar.tsx').read_text(encoding='utf-8')
assert 'FilaFichas' in (CLI/'src/app/painel/page.tsx').read_text(encoding='utf-8'), 'Painel original de fichas deve ser preservado'
assert 'ConversasBotPage' in (CLI/'src/app/painel/atendimentos/page.tsx').read_text(encoding='utf-8'), 'Tela do bot deve ficar na rota separada' 
assert 'dfu_assumir_atendimento' in (CLI/'src/app/painel/atendimentos/page.tsx').read_text(encoding='utf-8')

# Não incluir dados reais/sigilos em pacote de código.
assert not list(ROOT.rglob('Planilha1*.csv'))
assert not list(ROOT.rglob('unificado*.csv'))
assert not list(ROOT.rglob('.env.local'))
assert not list(ROOT.rglob('.env'))
assert (ROOT/'MANUAL_INSTALACAO_BOT.md').is_file()
print('APROVADO — 2 workflows JSON, %d scripts JS, %d arquivos críticos preservados,'%(js_count,len(protected)))
print('           2 gates de segurança para envio, RPC agenda/recuperação, Edge HMAC e UI CRM.')
print('SEGURANÇA — RLS em %d tabelas, SECURITY DEFINER com search_path, sem USING (true), sem segredos no cliente.'%len(tabelas))
print('           '+rls_msg)
print('           testes Edge/CSV (node --test): '+(globals().get('edge_msg') or ['não executados (node ausente)'])[0].replace('ℹ ',''))
print('LIMITAÇÃO — testes estáticos; SQL, n8n, Meta, OpenAI e build Next requerem homologação real.')
