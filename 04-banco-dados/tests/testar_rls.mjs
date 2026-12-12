// Testes de invasão do RLS num Postgres real (PGlite), simulando o PostgREST:
// SET ROLE authenticated/anon + request.jwt.claims com o e-mail de cada usuário.
// Dados 100% fictícios (CPF/CNPJ de exemplo de documentação).
// Uso: cd 04-banco-dados/tests && npm ci && npm test
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { montarBanco } from "./aplicar.mjs";

const raizRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const db = await montarBanco(raizRepo);
let falhas = 0;
let total = 0;
const ok = (cond, desc) => {
  total++;
  if (cond) console.log("  ok  ", desc);
  else {
    falhas++;
    console.log("  FALHA", desc);
  }
};

// ---------- dados (como dono do banco, sem RLS) ----------
const email = { fernanda: "fernanda@teste.local", kayo: "kayo@teste.local", caio: "caio@teste.local",
  karolina: "karolina@teste.local", guilherme: "guilherme@teste.local", ana: "ana@teste.local", dev: "dev@teste.local",
  mkt: "mkt@teste.local" };
await db.exec(`
  UPDATE advogados SET email = CASE
    WHEN nome LIKE 'Fernanda%' THEN '${email.fernanda}' WHEN nome LIKE 'Kayo%' THEN '${email.kayo}'
    WHEN nome LIKE 'Caio%' THEN '${email.caio}' WHEN nome LIKE 'Karolina%' THEN '${email.karolina}'
    WHEN nome LIKE 'Guilherme%' THEN '${email.guilherme}' WHEN nome LIKE 'Ana%' THEN '${email.ana}' END;
  UPDATE advogados SET cargo = 'socio' WHERE nome LIKE 'Fernanda%';
  INSERT INTO advogados (nome, email, cargo, areas_atuacao, ativo) VALUES ('Dev Teste', '${email.dev}', 'desenvolvedor', '{}', true);
  INSERT INTO advogados (nome, email, cargo, areas_atuacao, ativo) VALUES ('Marketing Teste', '${email.mkt}', 'marketing_digital', '{}', true);
`);
const id = async (sql) => (await db.query(sql)).rows[0]?.id;
const adv = {};
for (const k of Object.keys(email)) adv[k] = await id(`SELECT id FROM advogados WHERE email = '${email[k]}'`);

const novaFicha = async (nome, area, resp) =>
  id(`INSERT INTO fichas_clientes (nome_cliente, telefone, area_identificada, prioridade, resumo_fatos, advogado_id)
      VALUES ('${nome}', '5566900000000', '${area}', 'media', 'Relato fictício.', ${resp ? `'${resp}'` : "NULL"}) RETURNING id`);
const f = {
  caio: await novaFicha("Cliente Caio", "tributario", adv.caio),
  karol: await novaFicha("Cliente Karolina", "trabalhista", adv.karolina),
  ana: await novaFicha("Cliente Ana", "trabalhista", adv.ana),
  dev: await novaFicha("Cliente Dev", "civil", adv.dev),
  sem: await novaFicha("Cliente Sem Resp", "trabalhista", null),
  kayo: await novaFicha("Cliente Kayo", "civil", adv.kayo),
};
await db.exec(`
  INSERT INTO clientes_cadastro (ficha_id, tipo_pessoa, nome, documento) VALUES
    ('${f.caio}', 'pf', 'Cliente Caio', '52998224725'), ('${f.karol}', 'pj', 'Empresa Karol', '11222333000181');
`);
const contrato = async (ficha, resp) =>
  id(`INSERT INTO fin_contratos (ficha_id, advogado_id, tipo, descricao, valor_total) VALUES ('${ficha}', '${resp}', 'honorarios', 'Honorários', 3000) RETURNING id`);
const c = { caio: await contrato(f.caio, adv.caio), ana: await contrato(f.ana, adv.ana), karol: await contrato(f.karol, adv.karolina) };
await db.exec(`
  INSERT INTO fin_parcelas (contrato_id, numero, valor, vencimento) VALUES
    ('${c.caio}', 1, 3000, '2026-12-10'), ('${c.ana}', 1, 1500, '2026-12-10'), ('${c.ana}', 2, 1500, '2027-01-10'),
    ('${c.karol}', 1, 3000, '2026-12-10');
  INSERT INTO fichas_documentos (ficha_id, categoria, nome, caminho, tamanho_bytes, tipo_mime, enviado_por) VALUES
    ('${f.caio}', 'procuracao', 'Procuração', '${f.caio}/0f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.pdf', 1000, 'application/pdf', '${adv.caio}'),
    ('${f.ana}', 'comprovante', 'Comprovante', '${f.ana}/1f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.pdf', 1000, 'application/pdf', '${adv.ana}');
  INSERT INTO storage.objects (bucket_id, name) VALUES
    ('documentos-clientes', '${f.caio}/0f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.pdf'),
    ('documentos-clientes', '${f.karol}/2f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.pdf');
`);

// ---------- simulação do PostgREST ----------
async function como(quem, sql, params = []) {
  const claims = quem === "anon" ? "{}" : JSON.stringify({ email: email[quem], role: "authenticated" });
  try {
    return await db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${quem === "anon" ? "anon" : "authenticated"}`);
      await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [claims]);
      const r = await tx.query(sql, params);
      return { rows: r.rows, afetadas: r.affectedRows ?? r.rows.length, erro: null };
    });
  } catch (e) {
    return { rows: [], afetadas: 0, erro: e.message };
  }
}
const ids = (r) => new Set(r.rows.map((x) => x.id));
const iguais = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

console.log("\n1. Isolamento de fichas (quem vê o quê)");
const esperado = {
  caio: [f.caio], karolina: [f.karol, f.sem], ana: [f.ana], dev: [f.dev],
  fernanda: [f.caio, f.karol, f.ana, f.sem, f.kayo], kayo: [f.kayo],
};
for (const [quem, lista] of Object.entries(esperado)) {
  const r = await como(quem, "SELECT id FROM fichas_clientes");
  ok(iguais(ids(r), new Set(lista)), `${quem} vê exatamente ${lista.length} ficha(s)${r.erro ? " — " + r.erro : ""}`);
}

console.log("\n2. IDOR: advogado comum tentando dados de outro advogado pela API");
ok((await como("caio", "SELECT * FROM clientes_cadastro WHERE ficha_id = $1", [f.karol])).rows.length === 0, "Caio não lê CPF/CNPJ (cadastro) da ficha da Karolina");
ok((await como("caio", "SELECT documento FROM clientes_cadastro")).rows.length === 1, "Caio lê só o cadastro da própria ficha");
ok(iguais(ids(await como("caio", "SELECT id FROM fin_contratos")), new Set([c.caio])), "Caio vê só o próprio contrato");
ok((await como("caio", "SELECT p.* FROM fin_parcelas p JOIN fin_contratos c ON c.id = p.contrato_id WHERE c.ficha_id = $1", [f.karol])).rows.length === 0, "Caio não lê parcelas da Karolina");
ok((await como("caio", "UPDATE fichas_clientes SET proxima_acao = 'x', proxima_acao_em = now() WHERE id = $1", [f.karol])).afetadas === 0, "Caio não altera ficha da Karolina (0 linhas)");
ok((await como("caio", "INSERT INTO fin_contratos (ficha_id, advogado_id, tipo, descricao, valor_total) VALUES ($1, $2, 'honorarios', 'x', 10)", [f.karol, adv.caio])).erro !== null, "Caio não cria contrato na ficha da Karolina");
ok((await como("caio", "INSERT INTO clientes_cadastro (ficha_id, nome) VALUES ($1, 'x')", [f.kayo])).erro !== null, "Caio não grava cadastro na ficha do Kayo");
ok((await como("caio", "INSERT INTO fichas_documentos (ficha_id, categoria, nome, caminho, tamanho_bytes, tipo_mime, enviado_por) VALUES ($1, 'outro', 'x', $1 || '/3f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.pdf', 10, 'application/pdf', $2)", [f.karol, adv.caio])).erro !== null, "Caio não registra documento na ficha da Karolina");
ok((await como("caio", "SELECT name FROM storage.objects WHERE name LIKE $1", [f.karol + "/%"])).rows.length === 0, "Caio não enxerga arquivo da Karolina no Storage");
ok((await como("caio", "SELECT name FROM storage.objects")).rows.length === 1, "Caio enxerga só o arquivo da própria ficha");
ok((await como("caio", "SELECT crm_ficha_assumir($1)", [f.sem])).erro !== null, "Caio não assume ficha sem responsável de outra área");
ok((await como("caio", "UPDATE fin_parcelas SET pago_em = current_date, valor_pago = 1, meio = 'pix' WHERE contrato_id = $1", [c.karol])).afetadas === 0, "Caio não registra pagamento em contrato da Karolina");

console.log("\n3. Atribuição em massa em fichas_clientes (colunas do bot/auditoria)");
for (const col of ["resumo_fatos = 'forjado'", "telefone = '5500000000000'", "cpf = '52998224725'", "created_at = now() - interval '1 year'", "temperatura = 'urgente'", "etapa_desde = now()"]) {
  const r = await como("caio", `UPDATE fichas_clientes SET ${col} WHERE id = $1`, [f.caio]);
  ok(r.erro !== null && /permission denied/i.test(r.erro), `Caio não altera ${col.split(" ")[0]} da própria ficha`);
}
const legit = await como("caio", "UPDATE fichas_clientes SET proxima_acao = 'Ligar', proxima_acao_em = now() + interval '1 day', faixa_divida = 'acima_500k' WHERE id = $1 RETURNING id", [f.caio]);
ok(legit.erro === null && legit.rows.length === 1, `Caio edita campos de lead da própria ficha${legit.erro ? " — " + legit.erro : ""}`);

console.log("\n4. Estagiária: financeiro e exclusões");
const pAna = (await db.query(`SELECT id FROM fin_parcelas WHERE contrato_id = '${c.ana}' AND numero = 1`)).rows[0].id;
const pAna2 = (await db.query(`SELECT id FROM fin_parcelas WHERE contrato_id = '${c.ana}' AND numero = 2`)).rows[0].id;
ok((await como("ana", "DELETE FROM fin_parcelas WHERE id = $1", [pAna])).afetadas === 0, "Ana não exclui parcela");
ok((await como("ana", "DELETE FROM fin_contratos WHERE id = $1", [c.ana])).afetadas === 0, "Ana não exclui contrato");
ok((await como("ana", "DELETE FROM fichas_documentos WHERE ficha_id = $1", [f.ana])).afetadas === 0, "Ana não exclui documento");
ok((await como("ana", "DELETE FROM fichas_clientes WHERE id = $1", [f.ana])).afetadas === 0, "Ana não exclui ficha");
ok((await como("ana", "UPDATE fin_parcelas SET valor = 1 WHERE id = $1", [pAna2])).erro !== null, "Ana não altera valor de parcela");
ok((await como("ana", "UPDATE fin_contratos SET cancelado = true WHERE id = $1", [c.ana])).erro !== null, "Ana não cancela contrato");
ok((await como("ana", "UPDATE fin_contratos SET valor_total = 1 WHERE id = $1", [c.ana])).erro !== null, "Ana não altera valor do contrato");
const pag = await como("ana", "UPDATE fin_parcelas SET pago_em = current_date, valor_pago = 1500, meio = 'pix' WHERE id = $1 RETURNING registrado_por", [pAna]);
ok(pag.erro === null && pag.rows[0]?.registrado_por === adv.ana, `Ana registra pagamento (autoria gravada)${pag.erro ? " — " + pag.erro : ""}`);
ok((await como("ana", "UPDATE fin_parcelas SET pago_em = NULL, valor_pago = NULL, meio = NULL WHERE id = $1", [pAna])).erro !== null, "Ana não desfaz pagamento");
ok((await como("fernanda", "UPDATE fin_parcelas SET pago_em = NULL, valor_pago = NULL, meio = NULL WHERE id = $1 RETURNING id", [pAna])).rows.length === 1, "Fernanda (sócia, supervisora) desfaz pagamento");
ok((await como("ana", "UPDATE fin_parcelas SET contrato_id = $2 WHERE id = $1", [pAna2, c.caio])).erro !== null, "Ninguém move parcela para outro contrato");

console.log("\n5. Conta de desenvolvedor isolada (nos dois sentidos)");
const advDev = await como("dev", "SELECT id FROM advogados");
ok(advDev.rows.length === 1 && advDev.rows[0].id === adv.dev, "Dev vê só a própria linha em advogados");
ok(!ids(await como("fernanda", "SELECT id FROM advogados")).has(adv.dev), "Sócia não vê a conta de desenvolvedor");
ok((await como("dev", "SELECT id FROM fin_contratos")).rows.length === 0, "Dev não vê contratos reais");
ok((await como("dev", "SELECT id FROM clientes_cadastro")).rows.length === 0, "Dev não vê cadastros reais");
ok((await como("dev", "SELECT name FROM storage.objects")).rows.length === 0, "Dev não vê arquivos reais");
ok(!ids(await como("fernanda", "SELECT id FROM fichas_clientes")).has(f.dev), "Sócia não vê ficha de teste do dev");

console.log("\n6. Transferência de ficha leva o financeiro junto (falha F1 corrigida)");
await db.exec(`UPDATE fichas_clientes SET advogado_id = '${adv.karolina}' WHERE id = '${f.caio}'`);
ok((await como("caio", "SELECT id FROM fin_contratos")).rows.length === 0, "Caio perde acesso ao contrato depois da transferência");
ok(ids(await como("karolina", "SELECT id FROM fin_contratos")).has(c.caio), "Karolina passa a ver o contrato transferido");
ok((await db.query(`SELECT advogado_id FROM fin_contratos WHERE id = '${c.caio}'`)).rows[0].advogado_id === adv.karolina, "advogado_id do contrato acompanhou a ficha");
ok((await como("caio", "SELECT * FROM clientes_cadastro")).rows.length === 0, "Caio perde acesso ao cadastro (CPF) transferido");
await db.exec(`UPDATE fichas_clientes SET advogado_id = '${adv.caio}' WHERE id = '${f.caio}'`);

console.log("\n7. Storage: nomes anônimos e bucket privado");
const nomeOk = `${f.caio}/4f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.pdf`;
ok((await como("caio", "INSERT INTO storage.objects (bucket_id, name) VALUES ('documentos-clientes', $1)", [nomeOk])).erro === null, "Upload com caminho UUID/UUID.pdf é aceito");
for (const ruim of [`${f.caio}/Joao_Silva_CPF_52998224725.pdf`, `${f.caio}/4f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.html`, `${f.caio}/4f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.svg`, `${f.karol}/5f5c2d8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f.pdf`]) {
  ok((await como("caio", "INSERT INTO storage.objects (bucket_id, name) VALUES ('documentos-clientes', $1)", [ruim])).erro !== null, `Upload recusado: ${ruim.split("/")[1]}${ruim.startsWith(f.karol) ? " (ficha alheia)" : ""}`);
}
const bucket = (await db.query("SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'documentos-clientes'")).rows[0];
ok(bucket.public === false && Number(bucket.file_size_limit) === 20971520, "Bucket privado, limite de 20 MB");
const perigosos = ["text/html", "application/xhtml+xml", "image/svg+xml", "text/javascript", "application/javascript",
  "application/octet-stream", "application/x-msdownload", "text/xml", "application/xml"];
ok(!bucket.allowed_mime_types.some((t) => perigosos.includes(t)) && bucket.allowed_mime_types.length === 6, "Bucket só com os 6 tipos permitidos (sem HTML/SVG/JS/executável)");

console.log("\n8. Chave anon (pública) e RPCs restritas");
ok(/permission denied/i.test((await como("anon", "SELECT * FROM fichas_clientes")).erro ?? ""), "anon: sem acesso a fichas");
ok(/permission denied/i.test((await como("anon", "SELECT * FROM advogados")).erro ?? ""), "anon: sem acesso a advogados");
ok(/permission denied/i.test((await como("anon", "SELECT * FROM clientes_cadastro")).erro ?? ""), "anon: sem acesso a cadastros");
ok(/permission denied/i.test((await como("anon", "SELECT crm_indicadores(now() - interval '1 day', now())")).erro ?? ""), "anon: não executa crm_indicadores");
ok(/permission denied/i.test((await como("caio", "SELECT dfu_receber('5566900000000','x','oi','text','x')")).erro ?? ""), "authenticated: não executa RPC do bot (dfu_receber)");
ok(/permission denied/i.test((await como("caio", "SELECT crm_google_concluir(1, true, null, null, null)")).erro ?? ""), "authenticated: não executa RPC do worker Google");

console.log("\n8b. Gatilhos SECURITY DEFINER sem EXECUTE continuam rodando (v10)");
const reuniao = await como("caio", "INSERT INTO agenda_advogados (advogado_id, titulo_evento, area_juridica, data_hora_inicio, data_hora_fim) VALUES ($1, 'Reunião teste', 'tributario', now() + interval '3 days', now() + interval '3 days 1 hour') RETURNING id", [adv.caio]);
ok(reuniao.erro === null && reuniao.rows.length === 1, `Caio cria reunião (dfu_proteger_agenda e crm_agenda_enfileirar_google disparam)${reuniao.erro ? " — " + reuniao.erro : ""}`);
const cKayo = await id(`INSERT INTO fin_contratos (ficha_id, advogado_id, tipo, descricao, valor_total) VALUES ('${f.kayo}', '${adv.kayo}', 'honorarios', 'Honorários', 1000) RETURNING id`);
const transf = await como("fernanda", "UPDATE fichas_clientes SET advogado_id = $2, proxima_acao = 'Assumir caso', proxima_acao_em = now() + interval '1 day' WHERE id = $1 RETURNING id", [f.kayo, adv.caio]);
ok(transf.erro === null && transf.rows.length === 1, `Sócia transfere ficha pela tela (crm_fin_acompanhar_ficha dispara)${transf.erro ? " — " + transf.erro : ""}`);
ok((await db.query(`SELECT advogado_id FROM fin_contratos WHERE id = '${cKayo}'`)).rows[0].advogado_id === adv.caio, "Contrato acompanha a ficha transferida pela sócia");
await db.exec(`UPDATE fichas_clientes SET advogado_id = '${adv.kayo}' WHERE id = '${f.kayo}'`);
for (const fn of ["crm_agenda_enfileirar_google", "crm_fin_acompanhar_ficha", "crm_fin_avancar_funil", "crm_fin_contrato_guarda", "dfu_proteger_agenda"]) {
  ok(/permission denied/i.test((await como("caio", `SELECT public.${fn}()`)).erro ?? ""), `authenticated não executa ${fn} pela API`);
}

console.log("\n8c. Prospecção de execuções fiscais (v11): só sócio e advogado; escrita só da service_role");
// Dados fictícios: CNPJ de exemplo de documentação e números CNJ inventados.
await db.exec(`
  INSERT INTO prosp_processos (numero_cnj, tribunal, data_distribuicao, polo_ativo, polo_ativo_fazenda, executado_nome, cnpj, situacao)
    VALUES ('50012345520264036182', 'TRF3', '2026-11-10', 'UNIAO FEDERAL - FAZENDA NACIONAL', true, 'EMPRESA EXEMPLO LTDA', '11222333000181', 'qualificado'),
           ('50000010020264047000', 'TRF4', '2026-11-11', 'CONSELHO REGIONAL', false, NULL, '11444777000161', 'fora_do_filtro');
  INSERT INTO prosp_cnpj_cache (cnpj, razao_social, natureza_juridica, uf, telefones, email, fonte)
    VALUES ('11222333000181', 'EMPRESA EXEMPLO LTDA', '2062', 'SP', '{"(11) 3456-7890"}', 'contato@exemplo.com.br', 'minhareceita');
  INSERT INTO prosp_pgfn_devedores (cnpj, nome, uf, valor_ajuizado, valor_nao_ajuizado, qtd_inscricoes, base_referencia) VALUES
    ('11222333000181', 'EMPRESA EXEMPLO LTDA', 'SP', 450000, 0, 3, '2026T3'),
    ('11444777000161', 'OUTRA EMPRESA SA', 'PR', 50000, 20000, 1, '2026T3'),
    ('12345678000195', 'TERCEIRA EMPRESA LTDA', 'RS', 0, 900000, 2, '2026T3'),
    ('34028316000103', 'EMPRESA DE MG LTDA', 'MG', 0, 900000, 2, '2026T3'),
    ('45997418000153', 'FULANO DE TAL 52998224725', 'SP', 0, 300000, 1, '2026T3'),
    ('19131243000197', 'EMPRESA INEXISTENTE LTDA', 'SC', 0, 200000, 1, '2026T3'),
    ('27865757000102', 'EMPRESA INDIVIDUAL SEM NOME', 'BA', 0, 300000, 1, '2026T3');
  INSERT INTO prosp_cnpj_cache (cnpj, encontrado, fonte) VALUES ('19131243000197', false, 'minhareceita');
  INSERT INTO prosp_cnpj_cache (cnpj, natureza_juridica, fonte) VALUES ('27865757000102', '2135', 'brasilapi');
`);
const oportunidades = async (quem) => como(quem, "SELECT origem, cnpj, valor_causa, valor_fonte, tribunal, cadastro_verificado FROM prosp_oportunidades ORDER BY valor_causa DESC");
const opSocia = await oportunidades("fernanda");
ok(opSocia.erro === null && opSocia.rows.length === 2, `Sócia vê 2 oportunidades (Fazenda, CNPJ, > R$ 100 mil, TRF1/3/4, sem MEI/duplicata)${opSocia.erro ? " — " + opSocia.erro : opSocia.rows.length !== 2 ? ` — veio ${opSocia.rows.length}` : ""}`);
ok(opSocia.rows[0]?.valor_causa > opSocia.rows[1]?.valor_causa, "Lista ordenável do maior valor para o menor");
const doProcesso = opSocia.rows.find((r) => r.origem === "processo");
ok(doProcesso?.valor_fonte === "pgfn" && Number(doProcesso?.valor_causa) === 450000, "Processo sem valor publicado usa o total ajuizado na PGFN (valor_fonte = pgfn)");
ok(!opSocia.rows.some((r) => r.cnpj === "11444777000161"), "Fora da lista: polo ativo não é a Fazenda e dívida abaixo de R$ 100 mil");
ok(!opSocia.rows.some((r) => r.cnpj === "34028316000103"), "Fora da lista: UF fora do TRF1/TRF3/TRF4 (MG é TRF6)");
ok(!opSocia.rows.some((r) => r.cnpj === "45997418000153"), "Fora da lista: MEI (CPF na razão social), mesmo antes de consultar a Receita");
ok(!opSocia.rows.some((r) => r.cnpj === "27865757000102"), "Fora da lista: natureza 2135 (empresário individual) vinda da base CNPJ");
ok(!opSocia.rows.some((r) => r.cnpj === "19131243000197"), "Fora da lista: CNPJ que a Receita não encontrou");
ok(opSocia.rows.filter((r) => r.cnpj === "11222333000181").length === 1 && doProcesso?.cnpj === "11222333000181",
  "Sem duplicata: CNPJ com processo não aparece de novo como linha da PGFN");
ok(doProcesso?.cadastro_verificado === true && opSocia.rows.find((r) => r.origem === "pgfn")?.cadastro_verificado === false,
  "cadastro_verificado indica o que já passou pela base da Receita");
ok((await oportunidades("caio")).rows.length === 2, "Advogado titular vê a prospecção");
for (const quem of ["ana", "dev"]) {
  ok((await oportunidades(quem)).rows.length === 0, `${quem === "ana" ? "Estagiária" : "Desenvolvedor"} não vê oportunidades (view com security_invoker)`);
  ok((await como(quem, "SELECT * FROM prosp_cnpj_cache")).rows.length === 0, `${quem === "ana" ? "Estagiária" : "Desenvolvedor"} não lê telefone/e-mail do cache de CNPJ`);
}
ok(/permission denied/i.test((await como("anon", "SELECT * FROM prosp_oportunidades")).erro ?? ""), "anon: sem acesso à view de oportunidades");
ok(/permission denied/i.test((await como("anon", "SELECT * FROM prosp_processos")).erro ?? ""), "anon: sem acesso a prosp_processos");
for (const [sql, desc] of [
  ["INSERT INTO prosp_processos (numero_cnj, tribunal) VALUES ('50099995520264036182', 'TRF3')", "criar processo"],
  ["UPDATE prosp_processos SET cnpj = '12345678000195'", "alterar processo"],
  ["DELETE FROM prosp_processos", "excluir processo"],
  ["UPDATE prosp_cnpj_cache SET email = 'x@y.com'", "alterar contato do cache"],
  ["INSERT INTO prosp_pgfn_devedores (cnpj, nome, base_referencia) VALUES ('12345678000195', 'x', '2026T3')", "gravar na base PGFN"],
  ["UPDATE prosp_auditoria SET qtd_registros = 0", "alterar auditoria"],
  ["DELETE FROM prosp_auditoria", "apagar auditoria"],
]) {
  ok(/permission denied/i.test((await como("fernanda", sql)).erro ?? ""), `Sócia não consegue ${desc} pela API (só a service_role)`);
}
ok(/permission denied/i.test((await como("caio", "SELECT prosp_cnpjs_para_enriquecer(10)")).erro ?? ""), "authenticated não executa a fila interna de enriquecimento");
const seqPriv = (await db.query(`SELECT has_sequence_privilege('anon', 'public.prosp_auditoria_id_seq', 'USAGE,SELECT,UPDATE') AS anon,
  has_sequence_privilege('authenticated', 'public.prosp_auditoria_id_seq', 'USAGE,SELECT,UPDATE') AS auth`)).rows[0];
ok(!seqPriv.anon && !seqPriv.auth, "Sequência da auditoria sem privilégio para anon/authenticated (auditoria 24/11)");
ok(/permission denied/i.test((await como("caio", "SELECT nextval('public.prosp_auditoria_id_seq')")).erro ?? ""), "Advogado não mexe na sequência da auditoria");
const exp = await como("caio", "INSERT INTO prosp_auditoria (acao, parametros, qtd_registros) VALUES ('exportacao', '{\"tribunais\":[\"TRF3\"]}', 3) RETURNING advogado_id");
ok(exp.erro === null && exp.rows[0]?.advogado_id === adv.caio, `Advogado registra a própria exportação (autoria pelo JWT)${exp.erro ? " — " + exp.erro : ""}`);
ok((await como("caio", "INSERT INTO prosp_auditoria (advogado_id, acao, qtd_registros) VALUES ($1, 'exportacao', 1)", [adv.kayo])).erro !== null, "Advogado não forja exportação em nome de outro");
ok((await como("caio", `INSERT INTO prosp_auditoria (acao, parametros, qtd_registros) VALUES ('exportacao', '{"obs":"52998224725"}', 1)`)).erro !== null,
  "Auditoria não aceita chave livre em parametros (sem texto livre/dado pessoal no log)");
const expCompleta = await como("caio", `INSERT INTO prosp_auditoria (acao, parametros, qtd_registros) VALUES ('exportacao',
  '{"tribunais":["TRF1"],"origem":"todas","de":null,"ate":null,"valor_minimo":100000,"com_busca":false}', 2) RETURNING id`);
ok(expCompleta.erro === null, `Exportação com os parâmetros reais do CRM é aceita${expCompleta.erro ? " — " + expCompleta.erro : ""}`);
ok((await como("caio", "INSERT INTO prosp_auditoria (acao, qtd_registros) VALUES ('busca', 1)")).erro !== null, "Advogado não forja registro de busca (só a Edge)");
ok((await como("ana", "INSERT INTO prosp_auditoria (acao, qtd_registros) VALUES ('exportacao', 1)")).erro !== null, "Estagiária não registra exportação");
ok((await como("kayo", "SELECT id FROM prosp_auditoria")).rows.length === 0 && (await como("fernanda", "SELECT id FROM prosp_auditoria")).rows.length === 2,
  "Auditoria: sócia vê todas; outro advogado não vê a exportação do colega");
const svc = await db.transaction(async (tx) => {
  await tx.exec("SET LOCAL ROLE service_role");
  await tx.exec("UPDATE prosp_processos SET situacao = 'qualificado' WHERE numero_cnj = '50000010020264047000'");
  return (await tx.query("SELECT cnpj FROM prosp_cnpjs_para_enriquecer(10)")).rows.map((r) => r.cnpj);
});
ok(svc.includes("12345678000195") && !svc.includes("11222333000181") && !svc.includes("19131243000197"),
  "service_role: fila de enriquecimento traz só CNPJ sem cache (nem o não encontrado, que fica 30 dias em cache)");
ok(!svc.includes("45997418000153"), "service_role: MEI (CPF no nome) nem entra na fila de consulta de contato");
// Reserva da fila (o que a Edge faz pelo PostgREST): só uma chamada fica com cada processo.
const reservar = () => db.transaction(async (tx) => {
  await tx.exec("SET LOCAL ROLE service_role");
  return (await tx.query(`UPDATE prosp_processos SET proxima_tentativa_em = now() + interval '3 minutes'
    WHERE numero_cnj = '50000010020264047000' AND proxima_tentativa_em <= now() RETURNING id`)).rows.length;
});
ok((await reservar()) === 1 && (await reservar()) === 0, "Fila: processo reservado por uma execução não é pego por outra simultânea");
const carimbo = (await db.query("SELECT created_at < updated_at AS ok FROM prosp_processos WHERE numero_cnj = '50000010020264047000'")).rows[0];
ok(carimbo?.ok === true, "service_role grava na fila e o gatilho de carimbo (SECURITY INVOKER) roda");

console.log("\n8d. Compatibilidade com o bot DFU V2 depois da v11");
const RPCS_BOT = ["dfu_receber(text,text,text,text,text)", "dfu_contexto(text)", "dfu_recuperar_pendentes(integer)",
  "dfu_aplicar_ia(text,text,jsonb)", "dfu_retirar_saida(text,integer)", "dfu_marcar_saida(uuid,text,text)",
  "dfu_verificar_saida(uuid)", "dfu_gerar_followups(boolean)", "dfu_ofertar(text)", "dfu_criar_ficha(text)", "dfu_confirmar(text,integer)"];
const privRpc = (await db.query(`SELECT f, has_function_privilege('service_role', ('public.' || f)::regprocedure, 'EXECUTE') AS svc,
    has_function_privilege('authenticated', ('public.' || f)::regprocedure, 'EXECUTE') AS auth,
    has_function_privilege('anon', ('public.' || f)::regprocedure, 'EXECUTE') AS anon
  FROM unnest($1::text[]) f`, [RPCS_BOT])).rows;
ok(privRpc.length === RPCS_BOT.length && privRpc.every((r) => r.svc && !r.auth && !r.anon),
  `RPCs do bot: só a service_role (n8n) executa (${privRpc.filter((r) => !r.svc || r.auth || r.anon).map((r) => r.f).join(", ") || "ok"})`);
const TABELAS_BOT = ["conversas_memoria", "dfu_erros", "dfu_origens", "dfu_revisoes", "agenda_google_fila", "agenda_google_notificacoes"];
const tabBot = (await db.query(`SELECT c.relname, c.relrowsecurity AS rls,
    (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)::int AS politicas,
    has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT') AS publico,
    has_table_privilege('service_role', c.oid, 'SELECT') AS svc
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY($1)`, [TABELAS_BOT])).rows;
ok(tabBot.length === TABELAS_BOT.length && tabBot.every((r) => r.rls && r.politicas === 0 && !r.publico && r.svc),
  "Tabelas internas do bot: RLS sem política (nega tudo), sem privilégio para anon/authenticated, service_role mantém acesso");
const objetosV11NoBot = (await db.query(`SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND (proname LIKE 'dfu\_%' AND prosrc ILIKE '%prosp\_%' OR proname LIKE 'prosp\_%' AND prosrc ILIKE '%dfu\_%')`)).rows;
ok(objetosV11NoBot.length === 0, "Bot e prospecção não dependem um do outro (nenhuma função cruza dfu_* e prosp_*)");
// Fluxo real do n8n como service_role, depois de todas as migrações (v11 inclusa).
const fluxo = await db.transaction(async (tx) => {
  await tx.exec("SET LOCAL ROLE service_role");
  const q = async (sql, params = []) => (await tx.query(sql, params)).rows[0];
  const tel = "5566999990000";
  const r1 = await q("SELECT dfu_receber($1, 'wamid.teste.1', 'Olá', 'texto', 'Cliente Teste') AS r", [tel]);
  const saida = await q("SELECT * FROM dfu_retirar_saida($1, 5)", [tel]);
  const verif = await q("SELECT dfu_verificar_saida($1) AS r", [saida.id]);
  const marcou = await q("SELECT dfu_marcar_saida($1, 'ENVIADO', 'wamid.saida.1') AS r", [saida.id]);
  const memoria = await q("SELECT count(*)::int AS n FROM conversas_memoria WHERE telefone_cliente = $1", [tel]);
  const r2 = await q("SELECT dfu_receber($1, 'wamid.teste.2', 'Recebi uma execução fiscal', 'texto', 'Cliente Teste') AS r", [tel]);
  const ctx = await q("SELECT dfu_contexto($1) AS r", [tel]);
  const ia = await q(`SELECT dfu_aplicar_ia($1, 'wamid.teste.2', '{"acao":"perguntar","area":"tributario","mensagem_ao_cliente":"Pode contar um pouco mais?"}'::jsonb) AS r`, [tel]);
  const pend = await q("SELECT count(*)::int AS n FROM dfu_recuperar_pendentes(5)");
  const fup = await q("SELECT dfu_gerar_followups(false) AS n");
  return { r1: r1.r, saida, verif: verif.r, marcou: marcou.r, memoria: memoria.n, r2: r2.r, ctx: ctx.r, ia: ia.r, pend: pend.n, fup: fup.n };
}).catch((e) => ({ erro: e.message }));
ok(!fluxo.erro, `Fluxo do n8n roda inteiro como service_role${fluxo.erro ? " — " + fluxo.erro : ""}`);
if (!fluxo.erro) {
  ok(fluxo.r1?.motivo === "primeira_mensagem" && fluxo.saida?.tipo === "intro", "dfu_receber grava a 1ª mensagem e enfileira a apresentação");
  ok(fluxo.verif?.permitir === true && fluxo.marcou === true && fluxo.memoria === 1, "dfu_retirar_saida → dfu_verificar_saida → dfu_marcar_saida gravam o envio e conversas_memoria");
  ok(fluxo.r2?.processar_ia === true && fluxo.ctx?.processar_ia === true, "dfu_receber libera a IA e dfu_contexto devolve o histórico");
  ok(fluxo.ia?.ok === true, `dfu_aplicar_ia aplica a resposta da IA${fluxo.ia?.ok === true ? "" : " — " + JSON.stringify(fluxo.ia)}`);
  ok(fluxo.pend === 0 && fluxo.fup === 0, "dfu_recuperar_pendentes e dfu_gerar_followups (desligado) rodam sem efeito colateral");
}

console.log("\n8e. Cadastro manual de atendimento (v12): RPC única, responsável = quem cadastra");
const criar = (quem, nome, tel, area, resumo) => como(quem, "SELECT crm_ficha_criar_manual($1, $2, $3, $4) AS id", [nome, tel, area, resumo]);
const rodizioAntes = (await db.query(`SELECT ultima_atribuicao FROM advogados WHERE id = '${adv.caio}'`)).rows[0].ultima_atribuicao;
const mCaio = await criar("caio", "  Cliente   Balcão  ", "(66) 99999-1234", "tributario", "Recebeu notificação da Receita.");
ok(mCaio.erro === null && mCaio.rows[0]?.id, `Advogado cadastra atendimento manual${mCaio.erro ? " — " + mCaio.erro : ""}`);
const fCaio = (await db.query(`SELECT * FROM fichas_clientes WHERE id = '${mCaio.rows[0]?.id}'`)).rows[0] ?? {};
ok(fCaio.advogado_id === adv.caio && fCaio.nome_cliente === "Cliente Balcão" && fCaio.telefone === "5566999991234",
  "Responsável = quem cadastrou; nome e telefone normalizados (55 + DDD + número)");
ok(fCaio.prioridade === "media" && fCaio.status_atendimento === "novo" && fCaio.etapa_funil === "novo_lead" && fCaio.origem_cadastro === "manual_crm",
  "Prioridade, status e etapa vêm dos padrões e do gatilho do banco (não do navegador)");
ok(fCaio.proxima_acao === "Fazer o primeiro contato" && fCaio.proxima_acao_em !== null, "Regra de ouro: já nasce com próxima ação para hoje");
ok(String((await db.query(`SELECT ultima_atribuicao FROM advogados WHERE id = '${adv.caio}'`)).rows[0].ultima_atribuicao) === String(rodizioAntes),
  "Rodízio do bot intacto (ultima_atribuicao não muda no cadastro manual)");
ok(ids(await como("caio", "SELECT id FROM fichas_clientes")).has(fCaio.id), "Quem cadastrou vê a ficha na fila");
const semTel = await criar("caio", "Cliente Sem Telefone", "", "civil", "");
ok(semTel.erro === null, `Telefone e resumo são opcionais${semTel.erro ? " — " + semTel.erro : ""}`);
const mAna = await criar("ana", "Cliente da Estagiária", "6633334444", "trabalhista", "Indicação.");
ok(mAna.erro === null, `Estagiária cadastra atendimento${mAna.erro ? " — " + mAna.erro : ""}`);
ok(ids(await como("fernanda", "SELECT id FROM fichas_clientes")).has(mAna.rows[0]?.id) && !ids(await como("caio", "SELECT id FROM fichas_clientes")).has(mAna.rows[0]?.id),
  "Ficha da estagiária: a supervisora vê; outro advogado não");
const mDev = await criar("dev", "Cliente Teste Dev", "", "civil", "Teste.");
ok(mDev.erro === null && (await db.query(`SELECT advogado_id FROM fichas_clientes WHERE id = '${mDev.rows[0]?.id}'`)).rows[0]?.advogado_id === adv.dev,
  "Desenvolvedor só cria ficha de teste atribuída a ele");
ok(!ids(await como("fernanda", "SELECT id FROM fichas_clientes")).has(mDev.rows[0]?.id), "Isolamento: a sócia não vê a ficha de teste do desenvolvedor");
ok(/permission denied/i.test((await criar("anon", "X Y", "", "civil", "")).erro ?? ""), "anon não executa a RPC de cadastro");
for (const [args, desc] of [
  [["", "", "civil", ""], "nome vazio"],
  [["A", "", "civil", ""], "nome curto demais"],
  [["Fulano 529.982.247-25", "", "civil", ""], "CPF no nome"],
  [["Fulano", "", "civil", "Empresa 11.222.333/0001-81 deve"], "CNPJ no resumo"],
  [["Fulano", "123", "civil", ""], "telefone inválido"],
  [["Fulano", "", "penal", ""], "área fora das 6 canônicas"],
  [["Fulano", "", "civil", "x".repeat(3001)], "resumo longo demais"],
]) {
  ok((await criar("caio", ...args)).erro !== null, `RPC recusa ${desc}`);
}
// Com a próxima ação preenchida, para o gatilho da regra de ouro não mascarar o teste.
ok(/permission denied/i.test((await como("caio", "INSERT INTO fichas_clientes (nome_cliente, telefone, area_identificada, resumo_fatos, advogado_id, proxima_acao, proxima_acao_em) VALUES ('x', '', 'civil', 'x', $1, 'y', now())", [adv.caio])).erro ?? ""),
  "INSERT direto em fichas_clientes: authenticated sem o privilégio (não só barrado pelo RLS)");
ok(/permission denied/i.test((await como("fernanda", "DELETE FROM fichas_clientes WHERE id = $1", [fCaio.id])).erro ?? ""),
  "DELETE direto em fichas_clientes: nem a sócia tem o privilégio (só service_role)");
ok(/permission denied/i.test((await como("caio", "UPDATE fichas_clientes SET origem_cadastro = NULL WHERE id = $1", [fCaio.id])).erro ?? ""),
  "origem_cadastro não é editável pelo CRM (fora do GRANT de UPDATE da v9)");
// O selo "Bot" x "Cadastro manual" da fila (src/lib/origem-ficha.ts) lê a coluna com o JWT do usuário.
const origemLida = await como("caio", "SELECT id, origem_cadastro FROM fichas_clientes WHERE id = ANY($1::uuid[])", [[f.caio, fCaio.id]]);
const origemPorId = new Map((origemLida.rows ?? []).map((r) => [r.id, r.origem_cadastro]));
ok(origemLida.erro === null && origemPorId.get(f.caio) === null && origemPorId.get(fCaio.id) === "manual_crm",
  `CRM lê a origem gravada pelo servidor: NULL na ficha do bot, manual_crm na da RPC${origemLida.erro ? " — " + origemLida.erro : ""}`);
await db.exec(`UPDATE advogados SET ativo = false WHERE id = '${adv.guilherme}'`);
ok((await criar("guilherme", "Cliente X", "", "civil", "")).erro !== null, "Usuário inativo não cadastra");
await db.exec(`UPDATE advogados SET ativo = true WHERE id = '${adv.guilherme}'`);
const limite = await db.transaction(async (tx) => {
  await tx.exec(`INSERT INTO fichas_clientes (nome_cliente, telefone, area_identificada, resumo_fatos, advogado_id, origem_cadastro)
    SELECT 'Lote ' || g, '', 'civil', 'x', '${adv.karolina}', 'manual_crm' FROM generate_series(1, 30) g`);
  return true;
});
ok(limite && /limite/i.test((await criar("karolina", "Cliente 31", "", "civil", "")).erro ?? ""), "Anti-abuso: 31º cadastro manual na mesma hora é recusado");

console.log("\n8f. Marketing digital (v13): só métricas e metadados de marketing, nada do atendimento jurídico");
const comoServico = (sql, params = []) => db.transaction(async (tx) => {
  await tx.exec("SET LOCAL ROLE service_role");
  return (await tx.query(sql, params)).rows;
});
// Varredura: toda tabela/view do public, como marketing. Só as de marketing (e a própria linha em
// advogados, e os feriados) podem devolver linhas; as demais dão 0 linhas ou permissão negada.
const LIBERADAS_MKT = new Set(["advogados", "dfu_feriados", "crm_atribuicao_leads", "crm_conversoes_ads",
  "crm_integracoes_ads", "crm_marketing_auditoria",
  // v14: o construtor de formulários é do marketing (respostas ficam de fora: só sócio).
  "crm_formularios", "crm_formulario_perguntas", "crm_formulario_regras_qualificacao",
  // v18: jornada dos leads (sem relato nem CPF; seção 8k confere as colunas) e roteiros de qualificação.
  "vw_rastreamento_ponta_a_ponta", "vw_marketing_leads_advogados", "vw_resumo_marketing_advogados", "crm_templates_qualificacao",
  // v20: quadro comercial do Kanban em modo auditoria (sem relato, CPF, próxima ação nem valor; seção 8m confere).
  "vw_kanban_comercial_leitura"]);
const objetosPublic = (await db.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v')`)).rows.map((r) => r.relname);
const vazou = [];
for (const t of objetosPublic.filter((t) => !LIBERADAS_MKT.has(t))) {
  const r = await como("mkt", `SELECT count(*)::int AS n FROM public."${t}"`);
  if (!r.erro && r.rows[0].n > 0) vazou.push(`${t} (${r.rows[0].n})`);
}
ok(vazou.length === 0 && objetosPublic.length > 30,
  `Marketing não lê nada das ${objetosPublic.length - LIBERADAS_MKT.size} tabelas/views do atendimento, bot, financeiro e prospecção${vazou.length ? ": vazou " + vazou.join(", ") : ""}`);
ok((await como("mkt", "SELECT resumo_fatos, telefone FROM fichas_clientes")).rows.length === 0, "Marketing não lê relato nem telefone das fichas");
ok(/permission denied/i.test((await como("mkt", "SELECT * FROM conversas_memoria")).erro ?? ""), "Marketing não lê mensagens do WhatsApp (conversas_memoria)");
ok((await como("mkt", "SELECT name FROM storage.objects")).rows.length === 0, "Marketing não enxerga documentos no Storage");
ok((await como("mkt", "SELECT id FROM advogados")).rows.length === 1, "Marketing lê só a própria linha em advogados (login)");
ok((await como("mkt", "SELECT crm_ficha_criar_manual('Fulano Teste', '', 'civil', '')")).erro !== null, "Marketing não cadastra ficha");
ok((await como("mkt", "SELECT crm_ficha_assumir($1)", [f.sem])).erro !== null, "Marketing não assume ficha sem responsável");
const indMkt = (await como("mkt", "SELECT crm_indicadores(now() - interval '30 days', now() + interval '1 day') AS r")).rows[0]?.r ?? {};
const funMkt = (await como("mkt", "SELECT crm_indicadores_funil(now() - interval '30 days', now() + interval '1 day') AS r")).rows[0]?.r ?? {};
ok(indMkt.escopo === "proprio" && indMkt.fichas === 0 && indMkt.leads === 0 && Object.keys(funMkt.por_etapa ?? {}).length === 0,
  "Indicadores jurídicos: marketing não tem escopo do escritório (tudo zerado)");

const PERIODO = "now() - interval '30 days', now() + interval '1 day'";
const painelMkt = await como("mkt", `SELECT crm_marketing_painel(${PERIODO}) AS r`);
const textoPainel = JSON.stringify(painelMkt.rows[0]?.r ?? {});
ok(painelMkt.erro === null && painelMkt.rows[0]?.r?.leads >= 5, `Marketing abre o painel agregado${painelMkt.erro ? " — " + painelMkt.erro : ""}`);
ok(!/Cliente|Relato|5566900000000|tributario|trabalhista|Lote/.test(textoPainel) && !textoPainel.includes(f.caio),
  "Painel sem nome, telefone, relato, área ou id de ficha");
ok(!textoPainel.includes("Cliente Teste Dev") && painelMkt.rows[0]?.r?.leads === (await db.query(`SELECT count(*)::int AS n FROM fichas_clientes fc
  LEFT JOIN advogados r ON r.id = fc.advogado_id WHERE fc.created_at > now() - interval '30 days' AND (r.id IS NULL OR r.cargo <> 'desenvolvedor')`)).rows[0].n,
  "Painel conta as fichas reais e deixa as de teste (desenvolvedor) de fora");
ok((await como("fernanda", `SELECT crm_marketing_painel(${PERIODO}) AS r`)).erro === null, "Sócia abre o painel de marketing");
for (const quem of ["caio", "ana", "dev"]) {
  ok(/42501|marketing/i.test((await como(quem, `SELECT crm_marketing_painel(${PERIODO})`)).erro ?? ""), `${quem} não abre o painel de marketing`);
}
ok(/permission denied/i.test((await como("anon", `SELECT crm_marketing_painel(${PERIODO})`)).erro ?? ""), "anon não executa o painel de marketing");

// Configuração das integrações: sócio/marketing editam só os ids; autoria pelo JWT.
const cfgMkt = await como("mkt", "UPDATE crm_integracoes_ads SET meta_pixel_id = '123456789012', meta_waba_id = '987654321098', meta_ativo = true RETURNING atualizado_por");
ok(cfgMkt.erro === null && cfgMkt.afetadas === 1 && cfgMkt.rows[0]?.atualizado_por === adv.mkt, `Marketing configura a Meta (autoria = quem está logado)${cfgMkt.erro ? " — " + cfgMkt.erro : ""}`);
ok((await db.query(`SELECT count(*)::int AS n FROM crm_marketing_auditoria WHERE acao = 'configurar' AND quem = '${adv.mkt}'`)).rows[0].n === 1, "Mudança de configuração fica na auditoria");
ok((await como("fernanda", "UPDATE crm_integracoes_ads SET enviar_valor = false")).afetadas === 1, "Sócia também configura");
const cfgCaio = await como("caio", "UPDATE crm_integracoes_ads SET meta_ativo = false");
ok(cfgCaio.erro !== null || cfgCaio.afetadas === 0, "Advogado não altera a configuração de anúncios");
ok((await como("caio", "SELECT * FROM crm_integracoes_ads")).rows.length === 0, "Advogado não lê a configuração de anúncios");
ok(/permission denied/i.test((await como("mkt", "UPDATE crm_integracoes_ads SET atualizado_por = $1", [adv.caio])).erro ?? ""), "Autoria da configuração não é forjável");
ok((await como("mkt", "UPDATE crm_integracoes_ads SET meta_pixel_id = 'https://evil'")).erro !== null, "Configuração recusa id fora do formato");
ok((await como("mkt", "UPDATE crm_integracoes_ads SET google_ativo = true")).erro !== null, "Google não liga sem conta e ação de conversão");
ok(/permission denied/i.test((await como("mkt", "DELETE FROM crm_integracoes_ads")).erro ?? ""), "Configuração não pode ser apagada pelo CRM");

// Tabelas e RPCs só do servidor.
for (const t of ["crm_ponte_cliques", "crm_atribuicao_pendente"]) {
  const negados = [];
  for (const quem of ["mkt", "fernanda", "anon"]) {
    if (/permission denied/i.test((await como(quem, `SELECT * FROM ${t}`)).erro ?? "")) negados.push(quem);
  }
  ok(negados.length === 3, `${t}: só a service_role (marketing, sócia e anon sem privilégio)`);
}
const privAds = (await db.query(`SELECT f, has_function_privilege('service_role', f::regprocedure, 'EXECUTE') AS svc,
    has_function_privilege('authenticated', f::regprocedure, 'EXECUTE') AS auth, has_function_privilege('anon', f::regprocedure, 'EXECUTE') AS anon
  FROM unnest(ARRAY['public.crm_ads_criar_ponte(text,text,text,text,text,text)', 'public.crm_ads_registrar_contato(text,text,text,text,text)',
    'public.crm_conversoes_retirar(integer)', 'public.crm_conversoes_concluir(uuid,text,text)', 'public.crm_conversao_avaliar(uuid,text,text)']) f`)).rows;
ok(privAds.every((r) => !r.auth && !r.anon) && privAds.filter((r) => !r.f.includes("avaliar")).every((r) => r.svc),
  "RPCs da fila e da ponte: só a service_role (o CRM nem executa)");
ok(!(await db.query("SELECT has_sequence_privilege('authenticated', 'crm_marketing_auditoria_id_seq', 'USAGE') AS u")).rows[0].u,
  "Sequência da auditoria de marketing sem privilégio para o CRM");

// Ponte do Google Ads ([Ref: XXXXXX]) e anúncio Click-to-WhatsApp da Meta, como o webhook faz.
const telG = "5566988887777", telM = "5566977776666";
ok((await comoServico("SELECT crm_ads_criar_ponte('AB2CD3', 'EAIaIQobChMI-teste_gclid', 'google', 'cpc', 'execucao-fiscal', 'anuncio-1') AS r"))[0].r === true, "Landing page registra o clique e recebe o código");
ok((await comoServico("SELECT crm_ads_criar_ponte('AB2CD3', 'outro', NULL, NULL, NULL, NULL) AS r"))[0].r === false, "Código repetido é recusado (a Edge sorteia outro)");
ok((await comoServico("SELECT crm_ads_registrar_contato($1, NULL, NULL, NULL, 'ab2cd3') AS r", [telG]))[0].r === "registrado", "[Ref] na 1ª mensagem liga o gclid ao telefone");
ok((await comoServico("SELECT crm_ads_registrar_contato($1, 'ARAkLk-teste_ctwa.1', '120210000000001', 'Dívida com a Receita?', NULL) AS r", [telM]))[0].r === "registrado", "Referral do anúncio CTWA é registrado");
ok((await comoServico("SELECT crm_ads_registrar_contato('5566955554444', NULL, NULL, NULL, 'ZZZZZZ') AS r"))[0].r === "sem_origem", "Código inexistente não cria origem");
ok((await comoServico("SELECT crm_ads_registrar_contato('5566900000000', 'ARAkLk-outro', NULL, NULL, NULL) AS r"))[0].r === "ficha_existente", "Telefone que já tem ficha mantém a origem original");
const novaFichaBot = async (nome, tel, resp, status = "novo") => (await comoServico(`INSERT INTO fichas_clientes (nome_cliente, telefone, area_identificada,
  prioridade, resumo_fatos, advogado_id, status_atendimento) VALUES ($1, $2, 'tributario', 'media', 'Relato fictício.', $3, $4) RETURNING id`, [nome, tel, resp, status]))[0].id;
const fG = await novaFichaBot("Lead Google", telG, adv.caio);
const fM = await novaFichaBot("Lead Meta", telM, adv.karolina, "agendado");
const atr = Object.fromEntries((await db.query("SELECT * FROM crm_atribuicao_leads WHERE ficha_id = ANY($1::uuid[])", [[fG, fM]])).rows.map((r) => [r.ficha_id, r]));
ok(atr[fG]?.canal === "google_ads" && atr[fG]?.gclid === "EAIaIQobChMI-teste_gclid" && atr[fG]?.utm_campaign === "execucao-fiscal" && atr[fG]?.ref_code === "AB2CD3",
  "Ficha criada pelo bot herda gclid e UTMs da ponte");
ok(atr[fM]?.canal === "meta_ads" && atr[fM]?.ctwa_clid === "ARAkLk-teste_ctwa.1" && atr[fM]?.ad_id === "120210000000001", "Ficha criada pelo bot herda o ctwa_clid do anúncio");
ok((await db.query("SELECT count(*)::int AS n FROM crm_atribuicao_pendente WHERE telefone = ANY($1)", [[telG, telM]])).rows[0].n === 0, "Origem pendente é consumida ao criar a ficha");
ok((await db.query(`SELECT canal FROM crm_atribuicao_leads WHERE ficha_id = '${fCaio.id}'`)).rows[0]?.canal === "manual"
  && (await db.query(`SELECT canal FROM crm_atribuicao_leads WHERE ficha_id = '${f.caio}'`)).rows[0]?.canal === "organico",
  "Sem anúncio: cadastro manual vira 'manual' e ficha do bot vira 'organico'");

// Fila idempotente de conversões.
const conv = async (ficha) => (await db.query("SELECT plataforma, evento, valor_conversao, event_id, status_envio FROM crm_conversoes_ads WHERE ficha_id = $1 ORDER BY evento, plataforma", [ficha])).rows;
ok((await conv(fM)).length === 1 && (await conv(fM))[0].evento === "Lead" && (await conv(fM))[0].plataforma === "meta",
  "Ficha que já nasce agendada enfileira o Lead na hora (Meta)");
ok((await conv(fG)).length === 0, "Ficha nova (não qualificada) não gera conversão");
await db.query("UPDATE fichas_clientes SET etapa_funil = 'horario_confirmado' WHERE id = $1", [fG]);
await db.query("UPDATE fichas_clientes SET etapa_funil = 'em_analise' WHERE id = $1", [fG]);
await db.query("UPDATE fichas_clientes SET etapa_funil = 'primeiro_contato' WHERE id = $1", [fG]);
await db.query("UPDATE fichas_clientes SET etapa_funil = 'horario_confirmado' WHERE id = $1", [fG]);
ok((await conv(fG)).length === 1 && (await conv(fG))[0].evento === "Lead" && (await conv(fG))[0].plataforma === "google",
  "Idempotência: ir e voltar de etapa não duplica o Lead (Google)");
await db.query("INSERT INTO fin_contratos (ficha_id, advogado_id, tipo, descricao, valor_total) VALUES ($1, $2, 'honorarios', 'Honorários', 5000)", [fG, adv.caio]);
await db.query("UPDATE fichas_clientes SET etapa_funil = 'cliente_ativo' WHERE id = $1", [fG]);
const convG = await conv(fG);
ok(convG.length === 2 && convG[0].evento === "ContractClosed" && Number(convG[0].valor_conversao) === 5000, "Cliente ativo enfileira ContractClosed com o valor do contrato");
ok(convG.every((c) => /^[a-z]+_[0-9a-f]{32}$/.test(c.event_id) && !c.event_id.includes(fG.slice(0, 8))), "event_id é hash (o id da ficha não sai)");
const colunasFila = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'crm_conversoes_ads' ORDER BY 1")).rows.map((r) => r.column_name).join(",");
ok(colunasFila === "click_id,criado_em,enviado_em,erro_tecnico,event_id,evento,ficha_id,id,plataforma,proxima_tentativa_em,status_envio,tentativas,valor_conversao",
  "Fila sem coluna de dado pessoal ou jurídico");
await db.query(`UPDATE crm_atribuicao_leads SET canal = 'meta_ads', ctwa_clid = 'ARAkLk-dev' WHERE ficha_id = '${f.dev}'`);
await db.query(`UPDATE fichas_clientes SET etapa_funil = 'horario_confirmado' WHERE id = '${f.dev}'`);
ok((await conv(f.dev)).length === 0, "Ficha de teste (desenvolvedor) nunca gera conversão");
let etapaMesmoComFalha = null;
await db.transaction(async (tx) => {
  await tx.exec("ALTER TABLE crm_conversoes_ads ADD CONSTRAINT teste_falha_fila CHECK (false) NOT VALID");
  await tx.exec(`UPDATE crm_atribuicao_leads SET gclid = 'EAI-caio' WHERE ficha_id = '${f.caio}'`);
  await tx.exec(`UPDATE fichas_clientes SET etapa_funil = 'horario_confirmado' WHERE id = '${f.caio}'`);
  etapaMesmoComFalha = (await tx.query(`SELECT etapa_funil FROM fichas_clientes WHERE id = '${f.caio}'`)).rows[0].etapa_funil;
  throw new Error("desfaz");
}).catch(() => {});
ok(etapaMesmoComFalha === "horario_confirmado", "Falha na fila de conversões nunca impede salvar a ficha");

// Quem vê a fila.
const filaDe = async (quem) => (await como(quem, "SELECT ficha_id FROM crm_conversoes_ads")).rows.map((r) => r.ficha_id);
ok((await filaDe("mkt")).length === 3 && (await filaDe("fernanda")).length === 3, "Marketing e sócia veem a fila inteira (sem dado pessoal)");
ok((await filaDe("caio")).every((x) => x === fG) && (await filaDe("caio")).length === 2 && (await filaDe("karolina")).every((x) => x === fM),
  "Advogado vê só os disparos das próprias fichas");
ok((await filaDe("dev")).length === 0 && (await como("mkt", "SELECT * FROM crm_atribuicao_leads WHERE ficha_id = $1", [f.dev])).rows.length === 0,
  "Isolamento: marketing não vê a origem das fichas de teste; desenvolvedor não vê a fila real");
const idErro = (await db.query(`UPDATE crm_conversoes_ads SET status_envio = 'erro', erro_tecnico = 'meta_http_400', tentativas = 3
  WHERE ficha_id = '${fM}' RETURNING id`)).rows[0].id;
ok(/permission denied/i.test((await como("mkt", "UPDATE crm_conversoes_ads SET status_envio = 'pendente'")).erro ?? ""), "Marketing não altera a fila direto (só pela RPC)");
ok(/42501|marketing/i.test((await como("caio", "SELECT crm_conversoes_reprocessar(NULL)")).erro ?? ""), "Advogado não reprocessa disparos");
const repro = await como("mkt", "SELECT crm_conversoes_reprocessar(ARRAY[$1]::uuid[]) AS n", [idErro]);
ok(repro.erro === null && repro.rows[0]?.n === 1, `Marketing reprocessa disparo com erro${repro.erro ? " — " + repro.erro : ""}`);
ok((await db.query(`SELECT status_envio, tentativas, erro_tecnico FROM crm_conversoes_ads WHERE id = '${idErro}'`)).rows
  .every((r) => r.status_envio === "pendente" && r.tentativas === 0 && r.erro_tecnico === null)
  && (await db.query(`SELECT qtd FROM crm_marketing_auditoria WHERE acao = 'reprocessar' AND quem = '${adv.mkt}'`)).rows[0]?.qtd === 1,
  "Reprocessamento devolve à fila e fica auditado");

// Worker (service_role): reserva e conclui; o CRM não consegue.
const lote = await comoServico("SELECT * FROM crm_conversoes_retirar(10)");
ok(lote.length === 3 && lote.every((r) => Object.keys(r).sort().join(",") === "click_id,criado_em,event_id,evento,id,plataforma,valor_conversao"),
  "Worker reserva o lote só com click_id, evento, event_id, horário e valor");
ok((await comoServico("SELECT * FROM crm_conversoes_retirar(10)")).length === 0, "Lote reservado não é pego de novo por outra execução");
await comoServico("SELECT crm_conversoes_concluir($1, 'enviado', NULL)", [lote[0].id]);
await comoServico("SELECT crm_conversoes_concluir($1, 'reagendar', 'meta_http_500')", [lote[1].id]);
await comoServico("SELECT crm_conversoes_concluir($1, 'erro', 'payload com telefone 5566999990000')", [lote[2].id]);
const fim = Object.fromEntries((await db.query("SELECT id, status_envio, erro_tecnico, enviado_em FROM crm_conversoes_ads")).rows.map((r) => [r.id, r]));
ok(fim[lote[0].id].status_envio === "enviado" && fim[lote[0].id].enviado_em && fim[lote[1].id].status_envio === "pendente"
  && fim[lote[2].id].status_envio === "erro" && fim[lote[2].id].erro_tecnico === null,
  "Concluir: enviado, reagendado e erro; texto livre nunca vira erro_tecnico");
ok(/permission denied/i.test((await como("fernanda", "SELECT * FROM crm_conversoes_retirar(10)")).erro ?? ""), "Sócia não executa o worker pela API");

console.log("\n8g. Formulários externos e campanhas (v14): construtor de sócio/marketing; respostas só do sócio");
const svcUm = async (sql, params = []) => (await comoServico(sql, params))[0];
const PERG = (tipo, texto, extra = {}) => ({ tipo, texto_pergunta: texto, obrigatoria: true, opcoes: [], ...extra });
const formBase = {
  slug: "teste-execucao", titulo: "Teste de execução fiscal", subtitulo: "Responda rápido", status: "no_ar",
  area_juridica: "tributario", pontuacao_minima: 2, usar_pixel_global: false, meta_pixel_id: "111111111111",
  meta_test_event_code: "TEST12345", google_sheets_ativo: true,
  google_sheets_webhook_url: "https://script.google.com/macros/s/AKfycbx_teste_1234567890abcdef/exec",
  config_aparencia: { cor: "#0f766e", tema: "claro" },
};
const perguntasBase = [
  { ...PERG("nome", "Seu nome?"), ordem: 1 },
  { ...PERG("multipla_escolha", "Valor da dívida?"), ordem: 2, opcoes: [
    { rotulo: "Até R$ 50 mil", pontos: 0 }, { rotulo: "Acima de R$ 100 mil", pontos: 3 }, { rotulo: "Sou pessoa física", pontos: 0, desqualifica: true }] },
  { ...PERG("texto_longo", "Conte o caso"), ordem: 3, obrigatoria: false },
  { ...PERG("telefone", "Seu WhatsApp?"), ordem: 4 },
];
const salvarForm = (quem, form, perguntas, regras = []) =>
  como(quem, "SELECT crm_formulario_salvar(NULL, $1::jsonb, $2::jsonb, $3::jsonb) AS id",
    [JSON.stringify(form), JSON.stringify(perguntas), JSON.stringify(regras)]);
const fMkt = await salvarForm("mkt", formBase, perguntasBase, [{ pergunta_ordem: 2, operador: "igual", valor: "Até R$ 50 mil", acao: "desqualificar" }]);
const formId = fMkt.rows[0]?.id;
ok(fMkt.erro === null && formId, `Marketing cria formulário com perguntas e regra${fMkt.erro ? " — " + fMkt.erro : ""}`);
ok((await db.query("SELECT criado_por FROM crm_formularios WHERE id = $1", [formId])).rows[0]?.criado_por === adv.mkt, "Autoria do formulário vem do JWT");
ok(/42501|marketing/i.test((await salvarForm("caio", { ...formBase, slug: "caio-form" }, perguntasBase)).erro ?? ""), "Advogado não cria formulário");
ok((await salvarForm("mkt", { ...formBase, slug: "sem-contato" }, [{ ...PERG("texto_curto", "Oi?"), ordem: 1 }])).erro !== null,
  "Formulário só vai ao ar com perguntas de nome e telefone");
ok((await salvarForm("mkt", { ...formBase, slug: "planilha-ssrf", google_sheets_webhook_url: "https://evil.example/exec" }, perguntasBase)).erro !== null,
  "Webhook do Google Sheets só aceita URL do Apps Script (anti-SSRF)");
ok((await salvarForm("mkt", { ...formBase, slug: "campo-extra", criado_por: adv.caio }, perguntasBase)).erro !== null, "Campo fora da lista é recusado");
ok((await como("caio", "SELECT id FROM crm_formularios")).rows.length === 0 && (await como("dev", "SELECT id FROM crm_formularios")).rows.length === 0,
  "Advogado e desenvolvedor não veem formulários");

const pub = (await svcUm("SELECT crm_form_publico('teste-execucao') AS r")).r;
ok(pub?.perguntas?.length === 4 && !JSON.stringify(pub).includes("pontos") && pub.perguntas.every((q) => q.opcoes.every((o) => typeof o === "string"))
  && pub.meta_pixel_id === "111111111111" && !("meta_test_event_code" in pub),
  "Definição pública: sem pontuação, regras nem código de teste");
ok((await svcUm("SELECT crm_form_publico('diagnostico-divida-tributaria') AS r")).r === null, "Rascunho não é público");
for (const fn of ["crm_form_publico('teste-execucao')", "crm_form_enviar('x', '{}')", "crm_segredo_ler('global')"]) {
  ok(/permission denied/i.test((await como("anon", `SELECT ${fn}`)).erro ?? "") && /permission denied/i.test((await como("fernanda", `SELECT ${fn}`)).erro ?? ""),
    `${fn.split("(")[0]}: só a service_role`);
}

const sess = (n) => `sessao_teste_${String(n).padStart(2, "0")}_abcdefghijklmnopqrstuv`;
const idsPerg = Object.fromEntries((await db.query("SELECT ordem, id FROM crm_formulario_perguntas WHERE formulario_id = $1", [formId])).rows.map((r) => [r.ordem, r.id]));
const resp = (valor, extra = {}) => JSON.stringify({ [idsPerg[1]]: "Maria Lead", [idsPerg[2]]: valor, [idsPerg[4]]: "(66) 99876-5432", ...extra });
ok((await svcUm("SELECT crm_form_visita('teste-execucao', $1, $2::jsonb) AS r",
  [sess(1), JSON.stringify({ utm_campaign: "camp-x", utm_source: "google", gclid: "EAIaIQ-form_1", fbclid: "<script>" })])).r === true, "Visita registrada");
await svcUm("SELECT crm_form_visita('teste-execucao', $1, '{}') AS r", [sess(2)]);
await svcUm("SELECT crm_form_visita('teste-execucao', $1, '{}') AS r", [sess(3)]);
await svcUm("SELECT crm_form_visita('teste-execucao', $1, '{}') AS r", [sess(4)]);
ok((await svcUm("SELECT crm_form_visita('nao-existe', $1, '{}') AS r", [sess(9)])).r === false, "Slug inexistente não conta visita");
await svcUm("SELECT crm_form_progresso($1, 2) AS r", [sess(4)]);
const s1 = (await db.query("SELECT fbclid, gclid, status_submissao FROM crm_formulario_submissoes WHERE sessao_token = $1", [sess(1)])).rows[0];
ok(s1?.fbclid === null && s1?.gclid === "EAIaIQ-form_1", "Identificador de clique fora do formato vira NULL");
const s4 = (await db.query("SELECT status_submissao, respostas FROM crm_formulario_submissoes WHERE sessao_token = $1", [sess(4)])).rows[0];
ok(s4?.status_submissao === "incompleto" && JSON.stringify(s4.respostas) === "{}", "Abandono conta como incompleto e não grava resposta (LGPD)");

const desq = (await svcUm("SELECT crm_form_enviar($1, $2::jsonb) AS r", [sess(2), resp("Sou pessoa física")])).r;
ok(desq?.status === "desqualificado" && desq?.redirecionar === false && desq?.capi === null, "Opção que desqualifica: sem WhatsApp e sem CAPI");
const pouco = (await svcUm("SELECT crm_form_enviar($1, $2::jsonb) AS r", [sess(3), resp("Até R$ 50 mil")])).r;
ok(pouco?.status === "desqualificado", "Regra 'igual → desqualificar' funciona");
const fichasAntes = (await db.query("SELECT count(*)::int AS n FROM fichas_clientes")).rows[0].n;
const qual = (await svcUm("SELECT crm_form_enviar($1, $2::jsonb) AS r", [sess(1),
  resp("Acima de R$ 100 mil", { [idsPerg[3]]: "Fui citado. Meu CPF é 529.982.247-25." })])).r;
ok(qual?.status === "qualificado" && qual?.redirecionar === true && /^[A-Z0-9]{6}$/.test(qual?.ref ?? "") && qual?.telefone === "5566998765432",
  `Pontuação suficiente qualifica${qual?.motivo ? " — " + qual.motivo : ""}`);
ok(qual?.capi?.test_event_code === "TEST12345" && qual?.capi?.pixel_id === "111111111111" && qual?.sheets_url?.startsWith("https://script.google.com/"),
  "Envio devolve pixel, test_event_code e planilha para a Edge");
const fForm = (await db.query("SELECT f.*, a.canal, a.gclid, a.utm_campaign FROM fichas_clientes f JOIN crm_atribuicao_leads a ON a.ficha_id = f.id WHERE f.telefone = '5566998765432'")).rows[0] ?? {};
ok(fForm.advogado_id === null && fForm.origem_cadastro === "formulario" && fForm.area_identificada === "tributario"
  && fForm.canal === "google_ads" && fForm.gclid === "EAIaIQ-form_1" && fForm.utm_campaign === "camp-x",
  "Lead qualificado vira ficha sem responsável da área, com origem e gclid/UTM");
ok(fForm.resumo_fatos?.includes("[documento removido]") && !fForm.resumo_fatos.includes("529.982.247-25"), "CPF digitado no texto livre não é gravado");
const repetido = (await svcUm("SELECT crm_form_enviar($1, $2::jsonb) AS r", [sess(1), resp("Acima de R$ 100 mil")])).r;
ok(repetido?.repetido === true && (await db.query("SELECT count(*)::int AS n FROM fichas_clientes")).rows[0].n === fichasAntes + 1,
  "Reenvio da mesma sessão não cria outra ficha");
ok(ids(await como("caio", "SELECT id FROM fichas_clientes")).has(fForm.id) && !ids(await como("mkt", "SELECT id FROM fichas_clientes")).has(fForm.id),
  "Titular da área vê o lead do formulário; marketing não");

const met = ((await como("mkt", "SELECT crm_formularios_metricas() AS r")).rows[0]?.r ?? []).find((m) => m.formulario_id === formId);
ok(met?.visitas === 4 && met?.incompletos === 1 && met?.leads === 3 && met?.qualificados === 1 && Object.keys(met).length === 6,
  `Métricas agregadas: visitas, incompletos, leads e qualificados${met ? " — " + JSON.stringify(met) : ""}`);
ok(/42501|marketing/i.test((await como("caio", "SELECT crm_formularios_metricas()")).erro ?? ""), "Advogado não vê métricas de formulários");
ok((await como("mkt", "SELECT * FROM crm_formulario_submissoes")).rows.length === 0, "Marketing não lê respostas individuais");
ok((await como("fernanda", "SELECT nome_lead, respostas FROM crm_formulario_submissoes WHERE status_submissao = 'qualificado'")).rows[0]?.nome_lead === "Maria Lead",
  "Sócia lê as respostas");
ok((await como("caio", "SELECT * FROM crm_formulario_submissoes")).rows.length === 0, "Advogado não lê respostas de formulário");
ok(/permission denied/i.test((await como("mkt", "DELETE FROM crm_formulario_submissoes")).erro ?? ""), "Ninguém do CRM apaga respostas");
ok((await como("mkt", "DELETE FROM crm_formularios WHERE id = $1", [formId])).erro !== null, "Formulário com respostas não pode ser excluído (pausar)");

const tok = "EAABtokenFicticioDeTesteCAPI1234";
const defMkt = await como("mkt", "SELECT crm_segredo_definir(NULL, $1) AS r", [tok]);
ok(defMkt.erro === null && defMkt.rows[0]?.r?.token_configurado === true && defMkt.rows[0]?.r?.final === "••••1234" && !JSON.stringify(defMkt.rows[0]?.r).includes(tok),
  "Token da CAPI gravado: o CRM recebe só 'configurado' e os 4 últimos caracteres");
ok((await como("fernanda", "SELECT crm_segredo_status(NULL) AS r")).rows[0]?.r?.token_configurado === true, "Sócia vê que o token está configurado");
ok(/permission denied/i.test((await como("mkt", "SELECT * FROM crm_integracoes_segredos")).erro ?? "")
  && /permission denied/i.test((await como("fernanda", "SELECT valor FROM crm_integracoes_segredos")).erro ?? ""), "Ninguém do CRM lê o token (nem a sócia)");
ok(/42501|marketing/i.test((await como("caio", "SELECT crm_segredo_definir(NULL, $1)", [tok])).erro ?? ""), "Advogado não grava token");
ok((await como("mkt", "SELECT crm_segredo_definir(NULL, 'curto')")).erro !== null, "Token fora do formato é recusado");
ok((await svcUm("SELECT crm_segredo_ler('global') AS r")).r === tok, "A Edge (service_role) lê o token");

// Continuidade no bot: o lead chama no WhatsApp e o atendimento cai na ficha do formulário.
await svcUm("SELECT dfu_receber('5566998765432', 'wamid.form.1', 'Olá! [Ref: ABC123]', 'texto', 'Maria') AS r");
ok((await db.query("SELECT ficha_id FROM dfu_atendimentos WHERE telefone = '5566998765432'")).rows[0]?.ficha_id === fForm.id,
  "Atendimento do bot é ligado à ficha do formulário (sem ficha duplicada)");

const painelMk = (await como("mkt", "SELECT crm_marketing_painel(now() - interval '30 days', now() + interval '1 day') AS r")).rows[0]?.r ?? {};
const painelSo = (await como("fernanda", "SELECT crm_marketing_painel(now() - interval '30 days', now() + interval '1 day') AS r")).rows[0]?.r ?? {};
ok(painelMk.mostra_valor === false && painelMk.por_campanha.every((c) => c.valor_fechado === null) && painelMk.por_canal.every((c) => c.valor_fechado === null),
  "Painel: marketing não recebe o valor contratado");
ok(painelSo.mostra_valor === true && painelSo.por_campanha.some((c) => Number(c.valor_fechado) === 5000), "Painel: sócia recebe o valor contratado");

console.log("\n8h. Disponibilidade, bloqueio estrito, 2 alternativas e aviso no WhatsApp (v15)");
const tz = "America/Sao_Paulo";
const seg = (await db.query(`SELECT (date_trunc('week', now() AT TIME ZONE '${tz}') + interval '14 days')::date::text AS d`)).rows[0].d;
const ter = (await db.query(`SELECT ($1::date + 1)::text AS d`, [seg])).rows[0].d;
const dom = (await db.query(`SELECT ($1::date - 1)::text AS d`, [seg])).rows[0].d;
const em = async (dia, hhmm) => (await db.query(`SELECT (($1::date + $2::time) AT TIME ZONE '${tz}') AS t`, [dia, hhmm])).rows[0].t;
const dia = (d, extra = {}) => ({ dia_semana: d, ativo: d >= 1 && d <= 5, hora_inicio: "08:00", hora_fim: "18:00", tem_pausa_almoco: false, ...extra });
const gradeCaio = [0, 1, 2, 3, 4, 5, 6].map((d) => dia(d, d === 1 ? { tem_pausa_almoco: true, almoco_inicio: "12:00", almoco_fim: "13:00" } : {}));
const salvarGrade = (quem, advId, dias, dur = 60) => como(quem, "SELECT crm_disponibilidade_salvar($1, $2::jsonb, $3, 6) AS n", [advId, JSON.stringify(dias), dur]);
const g1 = await salvarGrade("caio", adv.caio, gradeCaio);
ok(g1.erro === null && g1.rows[0]?.n === 7, `Advogado salva a própria grade (seg com almoço, ter contínua)${g1.erro ? " — " + g1.erro : ""}`);
const view = (await como("caio", "SELECT dia_semana, tem_pausa_almoco FROM advogado_disponibilidade_semanal WHERE advogado_id = $1 ORDER BY dia_semana", [adv.caio])).rows;
ok(view.length === 7 && view[1].tem_pausa_almoco === true && view[2].tem_pausa_almoco === false, "View advogado_disponibilidade_semanal: uma linha por dia");
ok((await salvarGrade("caio", adv.caio, [dia(1, { tem_pausa_almoco: true, almoco_inicio: "07:00", almoco_fim: "08:30" })])).erro !== null,
  "Almoço precisa estar dentro do expediente");
for (const [quem, alvo, desc] of [["ana", adv.ana, "Estagiária não edita a própria grade"], ["mkt", adv.mkt, "Marketing não edita grade"],
  ["caio", adv.fernanda, "Advogado não edita a grade de outro"], ["fernanda", adv.dev, "Sócia não edita a grade da conta de desenvolvedor"]]) {
  ok(/42501|permiss/i.test((await salvarGrade(quem, alvo, [dia(1)])).erro ?? ""), desc);
}
ok((await como("ana", "INSERT INTO disponibilidade_advogados (advogado_id, dia_semana, hora_inicio, hora_fim) VALUES ($1, 2, '08:00', '18:00')", [adv.ana])).erro !== null,
  "Estagiária também não grava a grade direto na tabela");
ok((await salvarGrade("fernanda", adv.karolina, [dia(1), dia(2)])).erro === null, "Sócia edita a grade de outro advogado");
ok((await salvarGrade("dev", adv.dev, [dia(1)])).erro === null, "Desenvolvedor edita a própria grade (teste)");

const livre = async (quem, dia_, hhmm) => (await como(quem, "SELECT verificar_advogado_disponivel($1, $2) AS r", [adv.caio, await em(dia_, hhmm)])).rows[0]?.r;
ok(await livre("caio", seg, "12:30") === false && await livre("caio", ter, "12:30") === true, "Almoço bloqueia na segunda; terça é atendimento contínuo");
ok(await livre("caio", seg, "07:59") === false && await livre("caio", seg, "08:00") === true && await livre("caio", seg, "17:59") === true
  && await livre("caio", seg, "18:00") === false, "Expediente estrito [entrada, saída)");
ok(await livre("caio", dom, "10:00") === false, "Dia sem atendimento bloqueia");
ok(/42501|acesso/i.test((await como("mkt", "SELECT verificar_advogado_disponivel($1)", [adv.caio])).erro ?? "")
  && /42501|acesso/i.test((await como("karolina", "SELECT verificar_advogado_disponivel($1)", [adv.caio])).erro ?? ""),
  "Marketing e outro advogado não consultam a disponibilidade do Caio");
const aus = await como("caio", "INSERT INTO advogado_ausencias (advogado_id, titulo, data_inicio, data_fim) VALUES ($1, 'Audiência', $2, $3) RETURNING criado_por",
  [adv.caio, await em(ter, "14:00"), await em(ter, "16:00")]);
ok(aus.erro === null && aus.rows[0]?.criado_por === adv.caio && await livre("caio", ter, "15:00") === false, "Ausência pontual bloqueia o período");
ok((await como("caio", "INSERT INTO advogado_ausencias (advogado_id, titulo, data_inicio, data_fim) VALUES ($1, 'x y', now(), now() + interval '1 hour')", [adv.karolina])).erro !== null
  && (await como("fernanda", "INSERT INTO advogado_ausencias (advogado_id, titulo, data_inicio, data_fim) VALUES ($1, 'Férias', $2, $3)",
    [adv.karolina, await em(ter, "08:00"), await em(ter, "09:00")])).erro === null, "Ausência: advogado só a própria; sócia de qualquer um");
ok((await como("ana", "INSERT INTO advogado_ausencias (advogado_id, titulo, data_inicio, data_fim) VALUES ($1, 'Prova', now(), now() + interval '1 hour')", [adv.ana])).erro !== null,
  "Estagiária não cria ausência");
const st = (await como("caio", "SELECT crm_status_disponibilidade($1) AS r", [adv.caio])).rows[0]?.r;
ok(["disponivel", "almoco", "em_reuniao", "ausente", "fora_expediente"].includes(st?.status), `Status ao vivo do advogado (${st?.status})`);

const alt = async (quem, dia_, hhmm) => (await como(quem, "SELECT opcao, to_char(inicio AT TIME ZONE 'America/Sao_Paulo', 'HH24:MI') AS h, exibicao FROM crm_sugerir_horarios_alternativos($1, $2)",
  [adv.caio, await em(dia_, hhmm)])).rows;
const a1 = await alt("caio", seg, "10:00");
ok(a1.length === 2 && a1[0].opcao === 1 && a1[0].h === "11:00" && a1[1].h === "13:00", `Exatamente 2 opções, pulando o almoço (${a1.map((x) => x.h).join(", ")})`);
const a2 = await alt("caio", ter, "13:00");
ok(a2.length === 2 && a2[0].h === "16:00" && a2[1].h === "17:00", `2 opções pulando a ausência (${a2.map((x) => x.h).join(", ")})`);
const a3 = await alt("caio", seg, "17:00");
ok(a3.length === 2 && a3[0].exibicao.startsWith(ter.split("-").reverse().join("/")) && a3[0].h === "08:00", "Fim do expediente: as opções passam para o próximo dia útil");

const agendar = (quem, advId, ficha, dia_, hhmm, h2) => em(dia_, hhmm).then(async (ini) => como(quem,
  "INSERT INTO agenda_advogados (advogado_id, ficha_id, titulo_evento, area_juridica, data_hora_inicio, data_hora_fim) VALUES ($1, $2, 'Reunião', 'tributario', $3, $4) RETURNING id",
  [advId, ficha, ini, await em(dia_, h2)]));
ok(/indispon/i.test((await agendar("caio", adv.caio, f.caio, seg, "12:00", "13:00")).erro ?? ""), "Bloqueio estrito: reunião com cliente no almoço é recusada");
ok(/indispon/i.test((await agendar("caio", adv.caio, f.caio, seg, "18:00", "19:00")).erro ?? ""), "Bloqueio estrito: fora do expediente é recusada");
ok(/indispon/i.test((await agendar("caio", adv.caio, f.caio, ter, "14:00", "15:00")).erro ?? ""), "Bloqueio estrito: durante ausência é recusada");
ok((await agendar("caio", adv.caio, null, seg, "12:00", "13:00")).erro === null, "Compromisso sem cliente (interno) não é bloqueado");
ok((await agendar("kayo", adv.kayo, f.kayo, seg, "21:00", "22:00")).erro === null, "Advogado sem grade configurada: comportamento antigo (sem bloqueio)");
const r11 = await agendar("caio", adv.caio, f.caio, seg, "11:00", "12:00");
ok(r11.erro === null, `Reunião dentro da grade é aceita${r11.erro ? " — " + r11.erro : ""}`);
const a4 = await alt("caio", seg, "10:00");
ok(a4.length === 2 && a4[0].h === "13:00" && a4[1].h === "14:00", `Alternativas pulam reunião já marcada (${a4.map((x) => x.h).join(", ")})`);

// n8n: 2 alternativas gravadas no formato do dfu_ofertar e confirmadas pelo dfu_confirmar atual.
const telAlt = "5566991112222";
await svcUm("SELECT dfu_receber($1, 'wamid.alt.1', 'Oi', 'texto', 'Cliente Alt') AS r", [telAlt]);
await db.query(`UPDATE dfu_atendimentos SET area = 'tributario', advogado_id = $2::uuid, status = 'aguardando_horario',
  slots_oferecidos = jsonb_build_array(jsonb_build_object('opcao', 1, 'inicio', $3::timestamptz)) WHERE telefone = $1`, [telAlt, adv.caio, await em(seg, "10:00")]);
const oferta = (await svcUm("SELECT crm_ofertar_alternativas($1) AS r", [telAlt])).r;
ok(oferta?.ok === true && oferta.slots.length === 2 && oferta.slots.every((s) => s.advogado_id === adv.caio && s.opcao && s.inicio && s.fim && s.exibicao),
  `crm_ofertar_alternativas grava 2 opções no formato do dfu_ofertar${oferta?.motivo ? " — " + oferta.motivo : ""}`);
const conf = (await svcUm("SELECT dfu_confirmar($1, 2) AS r", [telAlt])).r;
ok(conf?.ok === true, `dfu_confirmar(telefone, 2) atual fecha a alternativa${conf?.motivo ? " — " + conf.motivo : ""}`);
ok(/permission denied/i.test((await como("fernanda", "SELECT crm_ofertar_alternativas($1)", [telAlt])).erro ?? ""), "crm_ofertar_alternativas: só a service_role");
const telAlm = "5566993334444";
await svcUm("SELECT dfu_receber($1, 'wamid.alm.1', 'Oi', 'texto', 'Cliente Almoço') AS r", [telAlm]);
await db.query(`UPDATE dfu_atendimentos SET area = 'tributario', advogado_id = $2::uuid, status = 'aguardando_horario', slots_expiram_em = now() + interval '30 minutes',
  slots_oferecidos = jsonb_build_array(jsonb_build_object('opcao', 1, 'advogado_id', $2::uuid::text, 'inicio', $3::timestamptz, 'fim', $4::timestamptz)) WHERE telefone = $1`,
  [telAlm, adv.caio, await em(seg, "12:00"), await em(seg, "13:00")]);
const confAlm = (await svcUm("SELECT dfu_confirmar($1, 1) AS r", [telAlm])).r;
ok(confAlm?.ok === false && confAlm?.motivo === "ocupado", "Bot tentando confirmar no almoço recebe {ok:false, motivo:'ocupado'} (contrato do n8n mantido)");

// Preferências e aviso de reunião no WhatsApp pessoal.
const pref = (quem, advId, w, canal = "google_meet", local = "https://meet.google.com/abc-defg-hij") =>
  como(quem, `INSERT INTO advogado_preferencias (advogado_id, whatsapp_notificacao, canal_reuniao_padrao, local_ou_link_padrao) VALUES ($1, $2, $3, $4)
    ON CONFLICT (advogado_id) DO UPDATE SET whatsapp_notificacao = EXCLUDED.whatsapp_notificacao, canal_reuniao_padrao = EXCLUDED.canal_reuniao_padrao,
    local_ou_link_padrao = EXCLUDED.local_ou_link_padrao`, [advId, w, canal, local]);
ok((await pref("caio", adv.caio, "5566999001122")).erro === null && (await pref("ana", adv.ana, "5566999003344", "presencial", "Rua A, 10")).erro === null,
  "Advogado e estagiária cadastram o próprio WhatsApp de aviso");
ok((await pref("mkt", adv.mkt, "5566999005566")).erro !== null && (await pref("caio", adv.karolina, "5566999007788")).erro !== null,
  "Marketing não cadastra; advogado não altera o de outro");
ok((await pref("caio", adv.caio, "123")).erro !== null && (await pref("caio", adv.caio, "5566999001122", "whatsapp", "javascript:alert(1)")).erro !== null
  && (await pref("caio", adv.caio, "5566999001122", "whatsapp", "http://inseguro.example")).erro !== null, "WhatsApp e link validados (sem javascript: nem http)");
const reuniao2 = await agendar("caio", adv.caio, f.caio, ter, "17:00", "18:00");
const notifs = async (agenda) => (await db.query("SELECT status_envio, inicio FROM crm_notificacoes_reuniao WHERE agenda_id = $1 ORDER BY criado_em", [agenda])).rows;
ok((await notifs(reuniao2.rows[0]?.id)).length === 1 && (await notifs(reuniao2.rows[0]?.id))[0].status_envio === "pendente", "Reunião marcada gera aviso pendente");
await como("caio", "UPDATE agenda_advogados SET status = 'confirmado' WHERE id = $1", [reuniao2.rows[0]?.id]);
ok((await notifs(reuniao2.rows[0]?.id)).length === 1, "Confirmar o mesmo horário não duplica o aviso");
await como("caio", "UPDATE agenda_advogados SET data_hora_inicio = $2, data_hora_fim = $3 WHERE id = $1", [reuniao2.rows[0]?.id, await em(ter, "16:00"), await em(ter, "17:00")]);
ok((await notifs(reuniao2.rows[0]?.id)).length === 2, "Remarcar gera novo aviso");
const rKarol = await agendar("karolina", adv.karolina, f.karol, ter, "10:00", "11:00");
ok((await notifs(rKarol.rows[0]?.id))[0]?.status_envio === "sem_whatsapp_configurado", "Sem WhatsApp cadastrado: 'sem_whatsapp_configurado'");
const rDev = await como("dev", "INSERT INTO agenda_advogados (advogado_id, ficha_id, titulo_evento, area_juridica, data_hora_inicio) VALUES ($1, $2, 'Teste', 'civil', now() + interval '3 days') RETURNING id", [adv.dev, f.dev]);
ok(rDev.erro === null && (await notifs(rDev.rows[0]?.id)).length === 0, "Conta de desenvolvedor não gera aviso real");
const notifCaio = (await db.query("SELECT id FROM crm_notificacoes_reuniao WHERE advogado_id = $1", [adv.caio])).rows.map((r) => r.id);
ok((await como("caio", "SELECT id FROM crm_notificacoes_reuniao")).rows.length >= notifCaio.length && (await como("fernanda", "SELECT id FROM crm_notificacoes_reuniao WHERE advogado_id = $1", [adv.caio])).rows.length === notifCaio.length
  && (await como("karolina", "SELECT id FROM crm_notificacoes_reuniao WHERE advogado_id = $1", [adv.caio])).rows.length === 0
  && (await como("mkt", "SELECT id FROM crm_notificacoes_reuniao")).rows.length === 0, "Avisos: o advogado e a sócia veem; outro advogado e marketing não");
const fila = await comoServico("SELECT * FROM crm_notificacoes_retirar(50)");
const ativo = fila.find((n) => n.agenda_ativa && n.whatsapp === "5566999001122");
ok(ativo && ativo.cliente_nome === "Cliente Caio" && ativo.cliente_telefone === "5566900000000" && ativo.area === "tributario"
  && ativo.canal === "google_meet" && ativo.local_ou_link === "https://meet.google.com/abc-defg-hij" && ativo.advogado_nome.startsWith("Caio")
  && ativo.agendado_pela_ia === false,
  "Worker recebe quando, cliente, telefone, área, canal e link para montar a mensagem (reunião comum mantém a preferência do advogado)");
ok(fila.some((n) => !n.agenda_ativa), "Aviso do horário antigo (remarcado) vem marcado como inativo");
await comoServico("SELECT crm_notificacoes_concluir($1, 'enviado', NULL)", [ativo.id]);
const reenvio = await como("caio", "SELECT crm_notificacao_reenviar($1) AS s", [ativo.id]);
ok(reenvio.erro === null && reenvio.rows[0]?.s === "pendente", `Reenvio manual devolve o aviso à fila${reenvio.erro ? " — " + reenvio.erro : ""}`);
ok(/42501|encontrado/i.test((await como("karolina", "SELECT crm_notificacao_reenviar($1)", [ativo.id])).erro ?? ""), "Outro advogado não reenvia aviso do Caio");
ok(/permission denied/i.test((await como("fernanda", "SELECT * FROM crm_notificacoes_retirar(5)")).erro ?? ""), "Worker de avisos: só a service_role");

// dfu_ofertar não oferece almoço: grade de 12h às 14h com almoço das 12h às 13h em todos os dias.
await salvarGrade("caio", adv.caio, [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dia_semana: d, ativo: true, hora_inicio: "12:00", hora_fim: "14:00",
  tem_pausa_almoco: true, almoco_inicio: "12:00", almoco_fim: "13:00" })), 60);
const telOf = "5566995556666";
await svcUm("SELECT dfu_receber($1, 'wamid.of.1', 'Oi', 'texto', 'Cliente Oferta') AS r", [telOf]);
await db.query("UPDATE dfu_atendimentos SET area = 'tributario' WHERE telefone = $1", [telOf]);
const of = (await svcUm("SELECT dfu_ofertar($1) AS r", [telOf])).r;
const horas = (of?.slots ?? []).map((s) => new Date(s.inicio).toLocaleTimeString("pt-BR", { timeZone: tz, hour: "2-digit", minute: "2-digit" }));
ok(of?.ok === true && horas.length > 0 && horas.every((h) => h === "13:00"), `dfu_ofertar não oferece o almoço (${horas.join(", ")})`);

console.log("\n8i. Leads por advogado (v16): cadastro, views, link individual, bot e limpeza do banco");
const slugDe = Object.fromEntries((await db.query("SELECT id, slug FROM advogados")).rows.map((r) => [r.id, r.slug]));
ok(slugDe[adv.caio] === "caio-pereira-melo" && slugDe[adv.karolina] === "karolina-kedma-araujo" && slugDe[adv.fernanda]?.startsWith("fernanda-")
  && slugDe[adv.ana] === null && slugDe[adv.dev] === null && slugDe[adv.mkt] === null,
  "Slug gerado só para advogados e sócios (estagiária, desenvolvedor e marketing ficam sem link)");
ok((await db.query("UPDATE advogados SET slug = 'Caio Inválido' WHERE id = $1", [adv.guilherme]).catch((e) => ({ erro: e.message }))).erro !== undefined,
  "Slug fora do formato é recusado pelo CHECK");

const addLead = (quem, a) => como(quem, "SELECT crm_adicionar_lead_advogado($1, $2, $3, $4, $5, $6, $7, $8) AS id", a);
const leadDe = async (id) => (await db.query(`SELECT f.advogado_id, f.origem_cadastro, f.telefone, f.etapa_funil, f.proxima_acao, a.canal, a.utm_campaign, a.utm_source,
  a.advogado_id AS adv_campanha FROM fichas_clientes f LEFT JOIN crm_atribuicao_leads a ON a.ficha_id = f.id WHERE f.id = $1`, [id])).rows[0] ?? {};
const dfuAntes = (await db.query("SELECT count(*)::int AS n FROM dfu_atendimentos")).rows[0].n;
const l1 = await addLead("caio", ["Lead Indicação", "(66) 98111-2233", "tributario", "Execução fiscal", "indicacao", "boca-a-boca", null, adv.karolina]);
const fl1 = await leadDe(l1.rows[0]?.id);
ok(l1.erro === null && fl1.advogado_id === adv.caio && fl1.adv_campanha === adv.caio && fl1.origem_cadastro === "manual_crm" && fl1.telefone === "5566981112233"
  && fl1.canal === "indicacao" && fl1.utm_campaign === "boca-a-boca" && fl1.proxima_acao === "Fazer o primeiro contato",
  `Advogado cadastra lead: responsável é ele (p_advogado_id ignorado), com canal e campanha${l1.erro ? " — " + l1.erro : ""}`);
ok((await db.query("SELECT count(*)::int AS n FROM dfu_atendimentos")).rows[0].n === dfuAntes, "Cadastro de lead não escreve em dfu_atendimentos (estado do bot intacto)");
const l2 = await addLead("fernanda", ["Lead da Sócia", "66981114455", "trabalhista", null, "meta_ads", "camp-trab", "facebook", adv.karolina]);
const fl2 = await leadDe(l2.rows[0]?.id);
ok(l2.erro === null && fl2.advogado_id === adv.karolina && fl2.adv_campanha === adv.karolina && fl2.canal === "meta_ads" && fl2.utm_source === "facebook",
  "Sócia cadastra lead para outro advogado");
ok(/respons/i.test((await addLead("fernanda", ["Lead Teste", "66981116677", "civil", null, "manual", null, null, adv.dev])).erro ?? ""),
  "Sócia não atribui lead à conta de desenvolvedor");
const l3 = await addLead("dev", ["Lead do Dev", "66981118899", "civil", null, "manual", null, null, adv.caio]);
ok(l3.erro === null && (await leadDe(l3.rows[0]?.id)).advogado_id === adv.dev && !ids(await como("fernanda", "SELECT id FROM fichas_clientes")).has(l3.rows[0]?.id),
  "Desenvolvedor só cadastra lead de teste para si (isolado da equipe real)");
ok(/42501|permiss/i.test((await addLead("mkt", ["Lead Mkt", "66981110011", "civil", null, "manual", null, null, null])).erro ?? ""), "Marketing não cadastra lead");
ok(/permission denied/i.test((await addLead("anon", ["Lead Anon", "66981110011", "civil", null, "manual", null, null, null])).erro ?? ""), "anon não executa a RPC");
for (const [a, desc] of [
  [["Fulano", "", "civil", null, "manual", null, null, null], "telefone vazio"],
  [["Fulano", "66981110011", "civil", null, "tiktok", null, null, null], "canal fora da lista"],
  [["Fulano 529.982.247-25", "66981110011", "civil", null, "manual", null, null, null], "CPF no nome"],
  [["Fulano", "66981110011", "civil", null, "manual", "campanha <script>", null, null], "campanha com HTML"],
  [["Fulano", "66981110011", "penal", null, "manual", null, null, null], "área fora das 6"],
]) ok((await addLead("caio", a)).erro !== null, `RPC recusa ${desc}`);

const verLeads = async (quem) => (await como(quem, "SELECT ficha_id, advogado_id, convertido, qualificado, canal FROM vw_marketing_leads_advogados")).rows;
const vCaio = await verLeads("caio");
ok(vCaio.some((r) => r.ficha_id === l1.rows[0]?.id) && !vCaio.some((r) => r.ficha_id === l2.rows[0]?.id)
  && vCaio.every((r) => r.advogado_id === adv.caio || r.advogado_id === null), "Advogado vê na view só os próprios leads (e os sem responsável da área)");
const vSocia = await verLeads("fernanda");
ok(vSocia.some((r) => r.ficha_id === l1.rows[0]?.id) && vSocia.some((r) => r.ficha_id === l2.rows[0]?.id) && !vSocia.some((r) => r.ficha_id === l3.rows[0]?.id),
  "Sócia vê os leads de todo o escritório, sem os de teste");
const vDev = await verLeads("dev");
ok(vDev.length > 0 && vDev.every((r) => r.advogado_id === adv.dev), "Desenvolvedor vê só os próprios leads de teste (LGPD)");
// v18: o marketing audita a jornada dos leads reais (antes da v18 não via nada); os de teste ficam fora.
const vMkt = await verLeads("mkt");
ok(vMkt.some((r) => r.ficha_id === l1.rows[0]?.id) && vMkt.some((r) => r.ficha_id === l2.rows[0]?.id) && !vMkt.some((r) => r.ficha_id === l3.rows[0]?.id)
  && (await como("mkt", "SELECT * FROM vw_resumo_marketing_advogados")).rows.length > 0,
  "Marketing lê as views de leads da equipe real (v18), sem os de teste do desenvolvedor");
ok(/permission denied/i.test((await como("anon", "SELECT * FROM vw_marketing_leads_advogados")).erro ?? ""), "anon não lê as views");
const resumo = Object.fromEntries((await como("fernanda", "SELECT * FROM vw_resumo_marketing_advogados")).rows.map((r) => [r.advogado_id, r]));
const totalCaio = (await db.query("SELECT count(*)::int AS n FROM fichas_clientes WHERE advogado_id = $1", [adv.caio])).rows[0].n;
ok(Number(resumo[adv.caio]?.total_leads) === totalCaio && !resumo[adv.dev] && !resumo[adv.ana] && resumo[adv.caio]?.advogado_slug === "caio-pereira-melo",
  "Resumo da sócia: uma linha por advogado/sócio ativo, com o total certo");

const mudarEtapa = (quem, id, etapa, acao = "Ligar para o cliente") =>
  como(quem, "UPDATE fichas_clientes SET etapa_funil = $2, proxima_acao = $3, proxima_acao_em = CASE WHEN $3::text IS NULL THEN NULL ELSE now() + interval '1 day' END WHERE id = $1",
    [id, etapa, acao]);
const linhaView = async (id) => (await como("caio", "SELECT convertido, qualificado, ativo FROM vw_marketing_leads_advogados WHERE ficha_id = $1", [id])).rows[0] ?? {};
ok((await mudarEtapa("caio", l1.rows[0]?.id, "horario_confirmado")).erro === null && (await linhaView(l1.rows[0]?.id)).qualificado === true
  && (await linhaView(l1.rows[0]?.id)).convertido === false, "Horário confirmado = qualificado (não convertido)");
ok((await mudarEtapa("caio", l1.rows[0]?.id, "cliente_ativo")).erro === null && (await linhaView(l1.rows[0]?.id)).convertido === true,
  "Cliente ativo = convertido (fechado), pela mesma regra do Editar lead");
ok(/próxima ação|proxima/i.test((await mudarEtapa("caio", l1.rows[0]?.id, "em_conversa", null)).erro ?? ""), "Lead ativo sem próxima ação é recusado (regra de ouro)");
ok((await mudarEtapa("caio", l2.rows[0]?.id, "cliente_ativo")).afetadas === 0, "Advogado não muda a etapa do lead de outro advogado");

// Link individual do formulário (?adv=slug) e advogado padrão do formulário.
ok(/42501|sócio/i.test((await como("mkt", "UPDATE crm_formularios SET advogado_id = $1 WHERE id = $2", [adv.caio, formId])).erro ?? ""),
  "Marketing não define o advogado padrão do formulário");
ok(/ativo|23514/i.test((await como("fernanda", "UPDATE crm_formularios SET advogado_id = $1 WHERE id = $2", [adv.ana, formId])).erro ?? ""),
  "Advogado padrão do formulário só pode ser advogado ou sócio");
ok((await como("fernanda", "UPDATE crm_formularios SET advogado_id = $1 WHERE id = $2", [adv.caio, formId])).afetadas === 1, "Sócia define o advogado padrão do formulário");
ok((await como("mkt", "UPDATE crm_formularios SET titulo = 'Teste de execução fiscal 2' WHERE id = $1", [formId])).erro === null,
  "Marketing continua editando o formulário (sem mexer no advogado padrão)");
await db.query("UPDATE advogados SET slug = 'ana-estagiaria' WHERE id = $1", [adv.ana]);
const enviarCom = async (n, tel, slug) => {
  await svcUm("SELECT crm_form_visita('teste-execucao', $1, '{}') AS r", [sess(n)]);
  const r = (await svcUm(slug === undefined ? "SELECT crm_form_enviar($1, $2::jsonb) AS r" : "SELECT crm_form_enviar($1, $2::jsonb, $3) AS r",
    slug === undefined ? [sess(n), resp("Acima de R$ 100 mil", { [idsPerg[4]]: tel })] : [sess(n), resp("Acima de R$ 100 mil", { [idsPerg[4]]: tel }), slug])).r;
  return { r, ficha: (await db.query(`SELECT f.advogado_id, a.advogado_id AS adv_campanha FROM fichas_clientes f JOIN crm_atribuicao_leads a ON a.ficha_id = f.id
    WHERE f.telefone = $1 AND f.origem_cadastro = 'formulario'`, [`55${tel.replace(/\D/g, "")}`])).rows[0] ?? {} };
};
const e1 = await enviarCom(30, "(66) 99230-0001", "karolina-kedma-araujo");
ok(e1.r?.status === "qualificado" && e1.ficha.advogado_id === adv.karolina && e1.ficha.adv_campanha === adv.karolina,
  "Link ?adv=slug: a ficha vai direto para o advogado (sem rodízio nem área) e a atribuição registra o advogado");
const e2 = await enviarCom(31, "(66) 99230-0002", "nao-existe");
ok(e2.ficha.advogado_id === adv.caio, "Slug desconhecido: vale o advogado padrão do formulário");
const e3 = await enviarCom(32, "(66) 99230-0003", "ana-estagiaria");
ok(e3.ficha.advogado_id === adv.caio, "Slug de estagiária não vale (só advogado ou sócio ativo)");
const e4 = await enviarCom(33, "(66) 99230-0004");
ok(e4.r?.status === "qualificado" && e4.ficha.advogado_id === adv.caio, "Versão antiga (2 argumentos) continua funcionando");
await como("fernanda", "UPDATE crm_formularios SET advogado_id = NULL WHERE id = $1", [formId]);
const e5 = await enviarCom(34, "(66) 99230-0005", null);
ok(e5.ficha.advogado_id === null, "Sem link e sem padrão: ficha sem responsável da área (comportamento da v14)");

// Bot: o lead com advogado fixo é atendido na agenda dele; sem campanha, rodízio de sempre.
await salvarGrade("fernanda", adv.fernanda, [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dia_semana: d, ativo: true, hora_inicio: "08:00", hora_fim: "18:00",
  tem_pausa_almoco: false, almoco_inicio: null, almoco_fim: null })), 60);
const telFixo = "5566981114455"; // lead da sócia para a Karolina (trabalhista)
await svcUm("SELECT dfu_receber($1, 'wamid.fixo.1', 'Oi', 'texto', 'Cliente Fixo') AS r", [telFixo]);
const atFixo = (await db.query("SELECT ficha_id, advogado_id FROM dfu_atendimentos WHERE telefone = $1", [telFixo])).rows[0] ?? {};
ok(atFixo.ficha_id === l2.rows[0]?.id && atFixo.advogado_id === adv.karolina, "Atendimento do bot cai na ficha cadastrada no CRM e no advogado dela");
await db.query("UPDATE dfu_atendimentos SET area = 'trabalhista' WHERE telefone = $1", [telFixo]);
const ofFixo = (await svcUm("SELECT dfu_ofertar($1) AS r", [telFixo])).r;
ok(ofFixo?.ok === true && ofFixo.advogado_id === adv.karolina && ofFixo.slots.every((s) => s.advogado_id === adv.karolina),
  `dfu_ofertar oferece só a agenda do advogado do lead${ofFixo?.motivo ? " — " + ofFixo.motivo : ""}`);
const telLivre = "5566981117788";
await svcUm("SELECT dfu_receber($1, 'wamid.livre.1', 'Oi', 'texto', 'Cliente Livre') AS r", [telLivre]);
await db.query("UPDATE dfu_atendimentos SET area = 'trabalhista' WHERE telefone = $1", [telLivre]);
ok((await svcUm("SELECT dfu_ofertar($1) AS r", [telLivre])).r?.advogado_id === adv.fernanda, "Lead do bot sem campanha: rodízio normal (quem tem mais horários)");
await svcUm("SELECT dfu_receber('5566981118899', 'wamid.dev.1', 'Oi', 'texto', 'Cliente') AS r");
ok((await db.query("SELECT ficha_id FROM dfu_atendimentos WHERE telefone = '5566981118899'")).rows[0]?.ficha_id === null,
  "Conversa real nunca é ligada a ficha de teste do desenvolvedor");

// Reaplicar a v16 limpa os desvios criados direto no banco real.
await db.exec(`
  CREATE FUNCTION public.eh_socio_ou_dev() RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT public.crm_cargo_atual() IN ('socio', 'desenvolvedor') $f$;
  CREATE POLICY atribuicao_select_policy ON public.crm_atribuicao_leads FOR SELECT USING (public.eh_socio_ou_dev() OR advogado_id = public.advogado_atual_id());
  CREATE POLICY atribuicao_insert_policy ON public.crm_atribuicao_leads FOR INSERT WITH CHECK (public.eh_socio_ou_dev() OR advogado_id = public.advogado_atual_id());
  CREATE POLICY atribuicao_update_policy ON public.crm_atribuicao_leads FOR UPDATE USING (public.eh_socio_ou_dev()) WITH CHECK (public.eh_socio_ou_dev());
  CREATE POLICY "Advogados ativos leem equipe" ON public.advogados FOR SELECT TO authenticated USING (true);
  GRANT INSERT, UPDATE ON public.crm_atribuicao_leads TO authenticated;
  CREATE FUNCTION public.sync_advogado_atribuicao() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN UPDATE public.crm_atribuicao_leads SET advogado_id = NEW.advogado_id WHERE ficha_id = NEW.ficha_id; RETURN NEW; END $f$;
  CREATE TRIGGER trg_sync_advogado_atribuicao AFTER INSERT OR UPDATE OF advogado_id ON public.dfu_atendimentos
    FOR EACH ROW EXECUTE FUNCTION public.sync_advogado_atribuicao();
`);
const devAntes = (await como("dev", "SELECT id FROM advogados")).rows.length;
const devAtribAntes = (await como("dev", "SELECT ficha_id FROM crm_atribuicao_leads")).rows.length;
ok(devAntes > 1 && devAtribAntes > 1, "Simulação do banco real: com os desvios, o desenvolvedor lê a equipe e atribuições reais");
const reaplicar = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261203_v16_leads_por_advogado.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reaplicar === null, `v16 é reaplicável${reaplicar ? " — " + reaplicar : ""}`);
const sobras = (await db.query(`SELECT
  (SELECT count(*)::int FROM pg_policies WHERE policyname IN ('atribuicao_select_policy', 'atribuicao_insert_policy', 'atribuicao_update_policy', 'Advogados ativos leem equipe')) AS pol,
  (SELECT count(*)::int FROM pg_proc WHERE proname IN ('eh_socio_ou_dev', 'sync_advogado_atribuicao')) AS fn,
  (SELECT count(*)::int FROM pg_trigger WHERE tgname = 'trg_sync_advogado_atribuicao') AS trg,
  has_table_privilege('authenticated', 'crm_atribuicao_leads', 'INSERT') OR has_table_privilege('authenticated', 'crm_atribuicao_leads', 'UPDATE') AS escrita`)).rows[0];
ok(sobras.pol === 0 && sobras.fn === 0 && sobras.trg === 0 && sobras.escrita === false,
  "v16 remove as políticas temporárias, eh_socio_ou_dev(), o gatilho de sincronização e a escrita direta na atribuição");
const atribDev = (await como("dev", "SELECT ficha_id FROM crm_atribuicao_leads")).rows.map((r) => r.ficha_id);
const fichasDev = ids(await como("dev", "SELECT id FROM fichas_clientes"));
ok((await como("dev", "SELECT id FROM advogados")).rows.length === 1 && atribDev.length > 0 && atribDev.every((id) => fichasDev.has(id)),
  "Depois da v16, o desenvolvedor volta a ver só a própria linha e as atribuições das próprias fichas");

console.log("\n8j. Novo atendimento (v17): todo advogado ativo cadastra; marketing e anon continuam fora");
const criarV17 = (quem, nome) => como(quem, "SELECT crm_ficha_criar_manual($1, '', 'civil', '') AS id", [nome]);
const respDe = async (id) => (await db.query("SELECT advogado_id FROM fichas_clientes WHERE id = $1", [id])).rows[0]?.advogado_id;
// Karolina fica de fora: a seção 8e lota de propósito o limite de 30 cadastros/hora dela.
for (const quem of ["guilherme", "caio", "kayo"]) {
  const r = await criarV17(quem, `Cliente Novo ${quem}`);
  ok(r.erro === null && (await respDe(r.rows[0]?.id)) === adv[quem], `${quem} cadastra novo atendimento como responsável${r.erro ? " — " + r.erro : ""}`);
}
const mkt17 = await como("mkt", "SELECT crm_ficha_criar_manual('Cliente Mkt', '', 'civil', '')");
ok(/Sem permissão/i.test(mkt17.erro ?? ""), "Marketing digital continua sem cadastrar (cargo sem permissão)");
ok(/permission denied/i.test((await criarV17("anon", "Cliente Anon")).erro ?? ""), "anon continua sem executar a RPC");

// Simula o banco real: ativo NULL (o login deixa entrar, as funções exigiam ativo IS TRUE) e
// funções alteradas direto no Supabase. Reaplicar a v17 precisa resolver as duas coisas.
await db.exec(`
  ALTER TABLE public.advogados ALTER COLUMN ativo DROP NOT NULL;
  UPDATE public.advogados SET ativo = NULL WHERE id = '${adv.guilherme}';
`);
const semPerfil = await criarV17("guilherme", "Cliente Antes");
ok(/login não está ligado/i.test(semPerfil.erro ?? ""), "Com ativo NULL, a RPC explica que o login não tem cadastro ativo (crm_sem_perfil)");
await db.exec(`
  CREATE OR REPLACE FUNCTION public.crm_ficha_criar_manual(p_nome text, p_telefone text, p_area text, p_resumo text)
  RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
  BEGIN
    IF public.crm_cargo_atual() IS DISTINCT FROM 'socio' THEN
      RAISE EXCEPTION 'Sem permissão para cadastrar atendimentos.' USING ERRCODE = '42501', HINT = 'crm_sem_acesso';
    END IF;
    RETURN NULL;
  END $f$;
`);
ok(/Sem permissão/i.test((await criarV17("caio", "Cliente Drift")).erro ?? ""), "Simulação: versão alterada no banco recusa advogado (o erro relatado)");
const reaplicarV17 = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261203_v17_permissao_novo_atendimento_advogados.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reaplicarV17 === null, `v17 é reaplicável${reaplicarV17 ? " — " + reaplicarV17 : ""}`);
const depois = await criarV17("guilherme", "Cliente Depois");
ok(depois.erro === null && (await respDe(depois.rows[0]?.id)) === adv.guilherme, "Depois da v17, o advogado com ativo NULL cadastra (NULL virou ativo)");
ok((await criarV17("caio", "Cliente Depois Drift")).erro === null, "Depois da v17, a RPC alterada no banco volta à versão do repositório");
const nn = (await db.query("SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'advogados' AND column_name = 'ativo'")).rows[0];
ok(nn.is_nullable === "NO" && /true/.test(nn.column_default ?? ""), "advogados.ativo agora é NOT NULL com padrão true");
ok(/Sem permissão/i.test((await como("mkt", "SELECT crm_ficha_criar_manual('Cliente Mkt 2', '', 'civil', '')")).erro ?? "")
  && !ids(await como("fernanda", "SELECT id FROM fichas_clientes")).has((await criarV17("dev", "Cliente Dev 17")).rows[0]?.id),
  "Depois da v17: marketing segue bloqueado e a ficha do desenvolvedor segue isolada da equipe real");
ok(/permission denied/i.test((await como("caio", "INSERT INTO fichas_clientes (nome_cliente, telefone, area_identificada, resumo_fatos, advogado_id, proxima_acao, proxima_acao_em) VALUES ('x', '', 'civil', 'x', $1, 'y', now())", [adv.caio])).erro ?? ""),
  "INSERT direto em fichas_clientes continua sem privilégio (só a RPC cadastra)");

console.log("\n8k. Rastreamento ponta a ponta e qualificação (v18): marketing audita a jornada, sem relato nem CPF");
// A seção 8i reaplicou a v16 (views antigas): reaplicar a v18 aqui confere que ela é reaplicável e restaura.
const reaplicarV18 = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261204_v18_rastreamento_ponta_a_ponta.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reaplicarV18 === null, `v18 é reaplicável (inclusive depois de reaplicar a v16)${reaplicarV18 ? " — " + reaplicarV18 : ""}`);

// Normalização: só chaves conhecidas, rótulos viram códigos, CNJ formatado, CPF/CNPJ mascarado.
const normalizar = async (o) => (await db.query("SELECT crm_qualificacao_normalizar($1::jsonb) AS q, crm_qualificacao_status(crm_qualificacao_normalizar($1::jsonb)) AS s",
  [JSON.stringify(o)])).rows[0];
const n1 = (await normalizar({ eh_responsavel: "Sou o responsável", idade: "45", numero_processo: "00012345620234036100", melhor_horario: "Manhã",
  razao_social: "Empresa Teste 11.222.333/0001-81 Ltda", telefone_responsavel_terceiro: "(66) 99999-1111", tribunal: "TRF3 <script>",
  valor_causa: "R$ 150.000,00", chave_estranha: "x" })).q;
ok(n1.eh_responsavel === "sim" && n1.idade === 45 && n1.numero_processo === "0001234-56.2023.4.03.6100" && n1.melhor_horario === "manha"
  && n1.telefone_responsavel_terceiro === "5566999991111" && n1.valor_causa === "R$ 150.000,00" && !("chave_estranha" in n1)
  && !/11\.222|<|>/.test(JSON.stringify(n1)) && /documento removido/.test(n1.razao_social),
  "Normalização: chaves conhecidas, rótulos em códigos, CNJ formatado, sem HTML e com CNPJ mascarado (LGPD)");
ok(!("idade" in (await normalizar({ idade: "200" })).q) && !("numero_processo" in (await normalizar({ numero_processo: "123" })).q),
  "Idade fora de 14–120 e número de processo fora do padrão CNJ são descartados");
const statusQ = async (o) => (await normalizar(o)).s;
ok(await statusQ({ eh_responsavel: "Não tenho interesse" }) === "sem_interesse" && await statusQ({ eh_responsavel: "Não sou o responsável" }) === "indicacao_terceiro"
  && await statusQ({ conhecimento_previo: "Falar com especialista" }) === "qualificado" && await statusQ({ interesse_analise: "Sim, quero" }) === "qualificado"
  && await statusQ({ interesse_analise: "Agora não" }) === "pendente" && await statusQ({}) === "pendente",
  "Status da qualificação segue a árvore (sem interesse, indicação de terceiro, qualificado, pendente)");

// Construtor: "salvar como" por pergunta.
const PERGS_Q = [
  { ...PERG("nome", "Seu nome?"), ordem: 1 },
  { ...PERG("telefone", "Seu WhatsApp?"), ordem: 2 },
  { ...PERG("texto_curto", "Sua idade?"), ordem: 3, campo: "idade" },
  { ...PERG("multipla_escolha", "Você é o responsável pela empresa?"), ordem: 4, campo: "eh_responsavel", opcoes: [
    { rotulo: "Sou o responsável", pontos: 0 }, { rotulo: "Não sou o responsável", pontos: 0 }, { rotulo: "Não tenho interesse", pontos: 0, desqualifica: true }] },
  { ...PERG("multipla_escolha", "Melhor horário?"), ordem: 5, campo: "melhor_horario", obrigatoria: false, opcoes: [
    { rotulo: "Manhã", pontos: 0 }, { rotulo: "Tarde", pontos: 0 }, { rotulo: "Agora", pontos: 0 }] },
];
const formQBase = { ...formBase, slug: "qualificacao-ef", titulo: "Qualificação execução fiscal", pontuacao_minima: 0,
  google_sheets_ativo: false, google_sheets_webhook_url: null };
const fq = await salvarForm("mkt", formQBase, PERGS_Q);
const formQId = fq.rows[0]?.id;
ok(fq.erro === null && formQId, `Marketing salva formulário com "salvar como" (idade, responsável, horário)${fq.erro ? " — " + fq.erro : ""}`);
ok((await salvarForm("mkt", { ...formQBase, slug: "campo-cpf" }, [...PERGS_Q.slice(0, 2), { ...PERG("texto_curto", "CPF?"), ordem: 3, campo: "cpf" }])).erro !== null
  && (await salvarForm("mkt", { ...formQBase, slug: "campo-nome" }, [{ ...PERGS_Q[0], campo: "razao_social" }, PERGS_Q[1]])).erro !== null
  && (await salvarForm("mkt", { ...formQBase, slug: "campo-dup" }, [...PERGS_Q.slice(0, 3), { ...PERG("texto_curto", "Idade de novo?"), ordem: 4, campo: "idade" }])).erro !== null,
  "Campo fora da lista, campo em nome/telefone e campo repetido são recusados");
const pubQ = (await svcUm("SELECT crm_form_publico('qualificacao-ef') AS r")).r;
ok(pubQ?.perguntas?.find((q) => q.ordem === 3)?.campo === "idade" && !JSON.stringify(pubQ).includes("pontos"), "Definição pública traz o campo (sem pontuação)");

// Envio com qualificação estruturada e aviso ao advogado.
await db.query("DELETE FROM advogado_preferencias WHERE advogado_id = $1", [adv.karolina]);
await db.query("UPDATE advogados SET telefone_whatsapp = '5566991110000' WHERE id = $1", [adv.karolina]);
ok(await db.query("UPDATE advogados SET telefone_whatsapp = '123' WHERE id = $1", [adv.karolina]).then(() => false, () => true),
  "advogados.telefone_whatsapp só aceita 55 + DDD + número");
const idsQ = Object.fromEntries((await db.query("SELECT ordem, id FROM crm_formulario_perguntas WHERE formulario_id = $1", [formQId])).rows.map((r) => [r.ordem, r.id]));
const respQ = (tel, extra = {}) => JSON.stringify({ [idsQ[1]]: "Joana Qualificada", [idsQ[2]]: tel, [idsQ[3]]: "45",
  [idsQ[4]]: "Sou o responsável", [idsQ[5]]: "Manhã", ...extra });
const enviarQ = async (n, tel, slug, qualif = null, extra = {}, tresArgs = false) => {
  await svcUm("SELECT crm_form_visita('qualificacao-ef', $1, '{}') AS r", [sess(n)]);
  return (await svcUm(tresArgs ? "SELECT crm_form_enviar($1, $2::jsonb, $3) AS r" : "SELECT crm_form_enviar($1, $2::jsonb, $3, $4::jsonb) AS r",
    tresArgs ? [sess(n), respQ(tel, extra), slug] : [sess(n), respQ(tel, extra), slug, qualif === null ? null : JSON.stringify(qualif)])).r;
};
const fichaQ = async (tel) => (await db.query(`SELECT id, advogado_id, idade_lead, status_qualificacao, melhor_horario_contato, qualificacao_dados, resumo_fatos
  FROM fichas_clientes WHERE telefone = $1 AND origem_cadastro = 'formulario'`, [`55${tel.replace(/\D/g, "")}`])).rows[0] ?? {};
const q1 = await enviarQ(60, "(66) 99240-0001", "karolina-kedma-araujo",
  { numero_processo: "00012345620234036100", tribunal: "TRF3", razao_social: "Empresa Teste Ltda", idade: "99", relato: "não entra" });
const fq1 = await fichaQ("(66) 99240-0001");
ok(q1?.status === "qualificado" && fq1.advogado_id === adv.karolina && fq1.idade_lead === 45 && fq1.status_qualificacao === "qualificado"
  && fq1.melhor_horario_contato === "manha" && fq1.qualificacao_dados?.razao_social === "Empresa Teste Ltda" && !("relato" in (fq1.qualificacao_dados ?? {})),
  "Formulário grava idade, status, horário e dados do link (resposta do formulário vence o parâmetro; chave estranha descartada)");
ok(/Perfil e qualificação \(qualificado\)/.test(fq1.resumo_fatos ?? "") && /Processo: 0001234-56\.2023\.4\.03\.6100/.test(fq1.resumo_fatos ?? "")
  && !/Sua idade\?/.test(fq1.resumo_fatos ?? ""), "Resumo da ficha ganha o bloco legível de qualificação (sem repetir as perguntas com campo)");
ok(q1?.status_qualificacao === "qualificado" && q1?.notificar?.whatsapp === "5566991110000" && q1?.notificar?.ficha_id === fq1.id
  && q1?.notificar?.qualificacao?.numero_processo === "0001234-56.2023.4.03.6100" && !JSON.stringify(q1.notificar).includes("Relato"),
  "Resposta traz o bloco 'notificar' com o WhatsApp do advogado (advogados.telefone_whatsapp), sem o relato");
await db.query("INSERT INTO advogado_preferencias (advogado_id, whatsapp_notificacao) VALUES ($1, '5566991112222')", [adv.karolina]);
ok((await enviarQ(61, "(66) 99240-0002", "karolina-kedma-araujo"))?.notificar?.whatsapp === "5566991112222",
  "O WhatsApp de 'Disponibilidade & notificações' tem prioridade sobre o do cadastro");
const q3 = await enviarQ(62, "(66) 99240-0003", null);
ok(q3?.status === "qualificado" && q3?.notificar === null, "Ficha sem responsável: sem aviso (ninguém para avisar ainda)");
const q4 = await enviarQ(63, "(66) 99240-0004", "karolina-kedma-araujo", null, { [idsQ[4]]: "Não sou o responsável", [idsQ[5]]: "" });
ok((await fichaQ("(66) 99240-0004")).status_qualificacao === "indicacao_terceiro" && q4?.status_qualificacao === "indicacao_terceiro",
  "'Não sou o responsável' vira indicação de terceiro");
const q5 = await enviarQ(64, "(66) 99240-0005", "karolina-kedma-araujo", null, { [idsQ[4]]: "Não tenho interesse" });
ok(q5?.status === "desqualificado" && !(await fichaQ("(66) 99240-0005")).id, "'Não tenho interesse' desqualifica (sem ficha)");
const q6 = await enviarQ(65, "(66) 99240-0006", "karolina-kedma-araujo", null, {}, true);
ok(q6?.status === "qualificado" && (await fichaQ("(66) 99240-0006")).idade_lead === 45, "Versão de 3 argumentos (Edge antiga) continua e já grava a qualificação");
await enviarQ(66, "(66) 99240-0003", null, { exequente: "Fazenda Nacional" });
ok((await fichaQ("(66) 99240-0003")).qualificacao_dados?.exequente === "Fazenda Nacional", "Novo envio do mesmo telefone em 24 h soma a qualificação na ficha aberta");

// Bot (n8n): grava a qualificação da conversa; só a service_role.
const bot = (await svcUm("SELECT crm_qualificacao_registrar('66992400003', $1::jsonb) AS r",
  [JSON.stringify({ eh_responsavel: "Não sou o responsável", nome_responsavel_terceiro: "Pedro Indicado" })])).r;
const fq3 = await fichaQ("(66) 99240-0003");
ok(bot?.ok === true && fq3.status_qualificacao === "indicacao_terceiro" && fq3.qualificacao_dados?.nome_responsavel_terceiro === "Pedro Indicado"
  && fq3.qualificacao_dados?.exequente === "Fazenda Nacional", "crm_qualificacao_registrar soma os dados e recalcula o status");
ok(/permission denied/i.test((await como("fernanda", "SELECT crm_qualificacao_registrar('66992400003', '{}')")).erro ?? "")
  && /permission denied/i.test((await como("anon", "SELECT crm_qualificacao_registrar('66992400003', '{}')")).erro ?? ""),
  "crm_qualificacao_registrar: só a service_role");
ok(/permission denied/i.test((await como("caio", "UPDATE fichas_clientes SET status_qualificacao = 'qualificado' WHERE id = $1", [f.caio])).erro ?? "")
  && /permission denied/i.test((await como("caio", "UPDATE fichas_clientes SET qualificacao_dados = '{}' WHERE id = $1", [f.caio])).erro ?? ""),
  "Qualificação não é editável pelo CRM (fora do GRANT de UPDATE: só o servidor grava)");

// Quem vê a jornada: exatamente as fichas que já via; marketing, a equipe real (sem relato nem CPF).
const jornada = async (quem) => new Set((await como(quem, "SELECT ficha_id FROM vw_rastreamento_ponta_a_ponta")).rows.map((r) => r.ficha_id));
for (const quem of ["fernanda", "caio", "karolina", "ana", "dev"]) {
  ok(iguais(await jornada(quem), ids(await como(quem, "SELECT id FROM fichas_clientes"))), `${quem}: a jornada mostra exatamente as fichas que já vê`);
}
const realMkt = new Set((await db.query(`SELECT f.id FROM fichas_clientes f LEFT JOIN advogados r ON r.id = f.advogado_id
  WHERE f.advogado_id IS NULL OR r.cargo IN ('advogado', 'socio', 'estagiario')`)).rows.map((r) => r.id));
const jMkt = await jornada("mkt");
ok(iguais(jMkt, realMkt) && !jMkt.has(f.dev) && jMkt.has(fq1.id), "Marketing vê a jornada de todos os leads reais, nunca os de teste do desenvolvedor");
const linhaMkt = (await como("mkt", "SELECT * FROM vw_rastreamento_ponta_a_ponta WHERE ficha_id = $1", [fq1.id])).rows[0] ?? {};
ok(linhaMkt.nome_cliente === "Joana Qualificada" && linhaMkt.canal === "formulario" && linhaMkt.status_qualificacao === "qualificado"
  && linhaMkt.idade_lead === 45 && linhaMkt.razao_social === "Empresa Teste Ltda" && linhaMkt.formulario_titulo === "Qualificação execução fiscal"
  && linhaMkt.advogado_id === adv.karolina, "Linha da jornada: perfil, origem, formulário, qualificação e responsável");
const colunasJornada = (await db.query(`SELECT string_agg(column_name, ',') AS c FROM information_schema.columns
  WHERE table_name IN ('vw_rastreamento_ponta_a_ponta', 'vw_marketing_leads_advogados')`)).rows[0].c;
ok(!/resumo_fatos|cpf|documento|historico/.test(colunasJornada) && (await como("mkt", "SELECT resumo_fatos FROM vw_rastreamento_ponta_a_ponta")).erro !== null,
  "Views da jornada não têm relato, CPF nem conversa (LGPD/sigilo)");
ok((await como("mkt", "SELECT id FROM fichas_clientes")).rows.length === 0
  && (await como("mkt", "UPDATE fichas_clientes SET etapa_funil = 'perdido' WHERE id = $1", [fq1.id])).afetadas === 0,
  "Marketing continua sem ler a tabela de fichas e sem mudar etapa (só leitura da jornada)");
const resumoMkt = Object.fromEntries((await como("mkt", "SELECT * FROM vw_resumo_marketing_advogados")).rows.map((r) => [r.advogado_id, r]));
ok(Number(resumoMkt[adv.karolina]?.total_leads) > 0 && !resumoMkt[adv.dev] && !resumoMkt[adv.mkt] && (await como("dev", "SELECT * FROM vw_resumo_marketing_advogados")).rows.length === 0,
  "Resumo por advogado: marketing vê as abas da equipe; desenvolvedor não vê a equipe real");
ok(/permission denied/i.test((await como("anon", "SELECT * FROM vw_rastreamento_ponta_a_ponta")).erro ?? "")
  && /permission denied/i.test((await como("anon", "SELECT * FROM crm_rastreamento_leads()")).erro ?? ""), "anon não lê a jornada");

// Roteiro de qualificação (execução fiscal).
const tpl = async (quem) => (await como(quem, "SELECT variaveis, fluxo FROM crm_templates_qualificacao WHERE slug = 'execucao_fiscal'")).rows[0];
const tplMkt = await tpl("mkt");
ok(tplMkt?.variaveis?.length === 14 && tplMkt.fluxo?.inicio === "abertura" && (await tpl("caio"))?.fluxo?.etapas?.horario,
  "Template de execução fiscal: 14 variáveis e a árvore completa, legível pela equipe e pelo marketing");
ok(!/R\$|%|garant|com certeza/i.test(JSON.stringify(tplMkt?.fluxo ?? {})), "Template sem valores, percentuais nem promessa de resultado (OAB)");
ok(/permission denied/i.test((await como("anon", "SELECT * FROM crm_templates_qualificacao")).erro ?? "")
  && /permission denied/i.test((await como("caio", "UPDATE crm_templates_qualificacao SET ativo = false")).erro ?? ""),
  "Template: anon não lê; o CRM não altera (só a service_role)");

console.log("\n8l. Diagnóstico de Dívidas Tributárias (v19): formulário oficial e classificação automática do lead");
const formDiag = async () => (await db.query(
  "SELECT id, status, titulo, subtitulo, area_juridica, pontuacao_minima FROM crm_formularios WHERE slug = 'diagnostico-divida-tributaria'")).rows[0];
const pergDiag = async (id) => (await db.query(
  "SELECT id, ordem, texto_pergunta, tipo, campo, obrigatoria, opcoes FROM crm_formulario_perguntas WHERE formulario_id = $1 ORDER BY ordem", [id])).rows;
const aplicarV19 = () => db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261204_v19_formulario_diagnostico_tributario.sql"), "utf8"))
  .then(() => null, (e) => e.message);
const fd0 = await formDiag();
const pd0 = await pergDiag(fd0.id);
await db.query("UPDATE crm_formularios SET status = 'no_ar' WHERE id = $1", [fd0.id]);
// A seção 8k reaplicou a v18 (funções antigas): reaplicar a v19 aqui confere que ela é reaplicável e restaura.
const reaplicarV19 = await aplicarV19();
ok(reaplicarV19 === null, `v19 é reaplicável (inclusive depois de reaplicar a v18)${reaplicarV19 ? " — " + reaplicarV19 : ""}`);
const fd = await formDiag();
const pd = await pergDiag(fd.id);
ok(fd.status === "no_ar" && fd.titulo === "Sua empresa possui dívidas tributárias?" && fd.area_juridica === "tributario" && fd.pontuacao_minima === 0
  && fd.subtitulo === "Identifique possíveis alternativas jurídicas para regularizar os débitos tributários da sua empresa, avaliar descontos e condições de pagamento.",
  "Formulário oficial: título, descrição e área; o status publicado é mantido ao reaplicar");
ok(pd.length === 10 && JSON.stringify(pd.slice(0, 8).map((q) => q.texto_pergunta)) === JSON.stringify([
    "Qual é o tipo de dívida da sua empresa?", "Qual é o valor aproximado da dívida tributária?", "Qual é o regime tributário da empresa?",
    "Qual é a situação atual da dívida?", "Qual é o maior problema causado por essa dívida?", "Qual resultado você busca?",
    "Quem toma as decisões financeiras da empresa?", "Quando pretende resolver essa situação?"])
  && pd.slice(0, 8).every((q) => q.tipo === "multipla_escolha" && q.obrigatoria && q.campo && q.opcoes.every((o) => o.pontos === 0 && !o.desqualifica))
  && JSON.stringify(pd.slice(0, 8).map((q) => q.opcoes.length)) === "[5,6,4,5,5,5,4,4]"
  && pd[8].tipo === "nome" && pd[9].tipo === "telefone" && pd[3].opcoes[4].rotulo === "Contas bloqueadas ou bens penhorados.",
  "As 8 perguntas oficiais na ordem exata, obrigatórias e sem desqualificar (+ nome e WhatsApp no fim)");
ok(pd.every((q, i) => q.id === pd0[i]?.id)
  && (await db.query("SELECT count(*)::int AS n FROM crm_formulario_regras_qualificacao WHERE formulario_id = $1", [fd.id])).rows[0].n === 0,
  "Reaplicar não troca perguntas iguais (ids preservados) e a regra antiga da v14 sumiu");
await db.query("UPDATE crm_formulario_perguntas SET texto_pergunta = 'Texto alterado à mão' WHERE formulario_id = $1 AND ordem = 1", [fd.id]);
await aplicarV19();
const pdR = await pergDiag(fd.id);
ok(pdR[0].texto_pergunta === "Qual é o tipo de dívida da sua empresa?" && (await formDiag()).status === "no_ar",
  "Pergunta diferente da oficial é restaurada; status continua o mesmo");

const idsD = Object.fromEntries(pdR.map((q) => [q.ordem, q.id]));
const rotD = Object.fromEntries(pdR.map((q) => [q.ordem, q.opcoes.map((o) => o.rotulo)]));
const telD = (n) => `(66) 99250-00${String(n).padStart(2, "0")}`;
const enviarD = async (n, escolhas, qualif = null) => {
  const resp = { [idsD[9]]: "Rita Diagnóstico", [idsD[10]]: telD(n) };
  escolhas.forEach((i, k) => { resp[idsD[k + 1]] = rotD[k + 1][i]; });
  await svcUm("SELECT crm_form_visita('diagnostico-divida-tributaria', $1, '{}') AS r", [sess(70 + n)]);
  return (await svcUm("SELECT crm_form_enviar($1, $2::jsonb, NULL, $3::jsonb) AS r",
    [sess(70 + n), JSON.stringify(resp), qualif === null ? null : JSON.stringify(qualif)])).r;
};
const fichaD = async (n) => (await db.query(`SELECT id, prioridade, status_qualificacao, qualificacao_dados, resumo_fatos FROM fichas_clientes
  WHERE telefone = $1 AND origem_cadastro = 'formulario'`, [`55${telD(n).replace(/\D/g, "")}`])).rows[0] ?? {};
// Índices das opções: [tipo, valor, regime, situação, problema, resultado, quem decide, prazo].
// valor: 0 até 50k, 1 50–100k, 2 100–300k, 3 300–500k, 4 500k–1mi, 5 acima de 1mi; situação: 0 atrasados,
// 3 execução/citação, 4 bloqueio/penhora; quem decide: 0 proprietário, 1 sócios, 2 contador, 3 não decide;
// prazo: 0 imediatamente, 1 30 dias, 2 90 dias, 3 pesquisando.
const rA = await enviarD(1, [0, 2, 1, 4, 3, 2, 0, 1]);
const fA = await fichaD(1);
ok(rA?.status === "qualificado" && fA.prioridade === "alta" && fA.status_qualificacao === "qualificado" && rA?.status_qualificacao === "qualificado"
  && fA.qualificacao_dados?.classificacao_diagnostico === "Alta Prioridade • Decisor • Dívida R$ 100k–300k"
  && fA.qualificacao_dados?.prioridade_diagnostico === "alta" && fA.qualificacao_dados?.situacao_divida === "bloqueio_penhora",
  "Contas bloqueadas/bens penhorados → prioridade alta, qualificado e selo 'Alta Prioridade • Decisor • Dívida R$ 100k–300k'");
const DIAG_CAMPOS = ["tipo_divida", "valor_divida", "regime_tributario", "situacao_divida", "maior_problema", "resultado_buscado", "decisor_financeiro", "prazo_resolucao"];
ok(DIAG_CAMPOS.every((c) => typeof fA.qualificacao_dados?.[c] === "string")
  && /Diagnóstico de dívida tributária \(qualificado\): Alta Prioridade/.test(fA.resumo_fatos ?? "")
  && ["Tipo de dívida: Impostos federais — Receita Federal ou PGFN", "Valor aproximado: De R$ 100 mil a R$ 300 mil", "Regime tributário: Lucro Presumido",
      "Situação atual: Contas bloqueadas ou bens penhorados", "Maior problema: Dificuldade para emitir certidão negativa",
      "Resultado buscado: Regularizar a situação fiscal da empresa", "Quem decide: É o proprietário e responsável pela decisão",
      "Quando pretende resolver: Nos próximos 30 dias"].every((t) => (fA.resumo_fatos ?? "").includes(t)),
  "As 8 respostas ficam em qualificacao_dados (códigos) e o diagnóstico organizado entra no resumo da ficha");
await enviarD(2, [0, 0, 1, 3, 3, 2, 1, 2]);
ok((await fichaD(2)).prioridade === "alta", "Execução fiscal ou citação judicial → prioridade alta (mesmo com dívida até R$ 50 mil)");
await enviarD(3, [0, 2, 1, 0, 3, 2, 0, 0]);
await enviarD(4, [0, 1, 1, 0, 3, 2, 0, 0]);
const fC = await fichaD(3);
ok(fC.prioridade === "alta" && fC.status_qualificacao === "qualificado" && (await fichaD(4)).prioridade === "media",
  "Decisor que quer resolver imediatamente: alta a partir de R$ 100 mil; abaixo disso, média");
const rD = await enviarD(5, [0, 3, 1, 0, 3, 2, 3, 1]);
const fD = await fichaD(5);
ok(rD?.status === "qualificado" && fD.id && fD.status_qualificacao === "indicacao_terceiro" && fD.prioridade === "baixa"
  && fD.qualificacao_dados?.classificacao_diagnostico === "Baixa Prioridade • Não decisor • Dívida R$ 300k–500k",
  "'Não sou responsável pela decisão' → indicacao_terceiro e prioridade baixa (a ficha é criada)");
await enviarD(6, [0, 4, 1, 1, 3, 2, 0, 3]);
const fE = await fichaD(6);
ok(fE.status_qualificacao === "pendente" && fE.prioridade === "baixa", "'Estou apenas pesquisando' → pendente e prioridade baixa");
await enviarD(7, [0, 3, 1, 2, 3, 2, 1, 1]);
ok((await fichaD(7)).prioridade === "media" && (await fichaD(7)).status_qualificacao === "qualificado", "Demais leads qualificados → prioridade média");
await enviarD(8, [0, 2, 1, 4, 3, 2, 3, 3]);
ok((await fichaD(8)).prioridade === "alta" && (await fichaD(8)).status_qualificacao === "indicacao_terceiro",
  "Alta vence baixa: conta bloqueada é urgente mesmo quando quem respondeu não decide");
await enviarD(9, [0, 3, 1, 2, 3, 2, 1, 1], { prioridade_diagnostico: "alta", classificacao_diagnostico: "Alta Prioridade forjada",
  situacao_divida: "Contas bloqueadas ou bens penhorados." });
const fF = await fichaD(9);
ok(fF.prioridade === "media" && fF.qualificacao_dados?.situacao_divida === "parcelamento_alto"
  && fF.qualificacao_dados?.classificacao_diagnostico === "Média Prioridade • Decide com sócios • Dívida R$ 300k–500k",
  "Prioridade e selo vindos de fora são descartados; a resposta do formulário vence o parâmetro");
ok(Object.keys((await db.query("SELECT crm_qualificacao_normalizar($1::jsonb) AS q", [JSON.stringify({ tipo_divida: "CPF 529.982.247-25",
  valor_divida: "R$ 123.456,00", prazo_resolucao: "<script>" })])).rows[0].q).length === 0,
  "Diagnóstico só aceita as opções conhecidas (texto livre, documento ou HTML são descartados)");

// Bot: novo dado do diagnóstico recalcula; dado que não mexe no diagnóstico preserva a prioridade editada.
const botD = (await svcUm("SELECT crm_qualificacao_registrar($1, $2::jsonb) AS r",
  [telD(3).replace(/\D/g, ""), JSON.stringify({ prazo_resolucao: "Estou apenas pesquisando." })])).r;
const fC2 = await fichaD(3);
ok(botD?.ok === true && fC2.prioridade === "baixa" && fC2.status_qualificacao === "pendente",
  "crm_qualificacao_registrar com nova resposta do diagnóstico recalcula prioridade e status");
await db.query("UPDATE fichas_clientes SET prioridade = 'alta' WHERE id = $1", [fF.id]);
await svcUm("SELECT crm_qualificacao_registrar($1, $2::jsonb) AS r", [telD(9).replace(/\D/g, ""), JSON.stringify({ cidade: "Sinop" })]);
ok((await fichaD(9)).prioridade === "alta", "Prioridade ajustada à mão continua enquanto o diagnóstico não muda");

// Compatibilidade: formulário de Execução Fiscal (v18) e fichas sem diagnóstico não mudam.
await enviarQ(67, "(66) 99240-0007", "karolina-kedma-araujo");
const fq7 = (await db.query("SELECT prioridade, status_qualificacao, qualificacao_dados FROM fichas_clientes WHERE telefone = '5566992400007'")).rows[0] ?? {};
ok(fq7.prioridade === "media" && fq7.status_qualificacao === "qualificado" && !("classificacao_diagnostico" in (fq7.qualificacao_dados ?? {}))
  && !("prioridade_diagnostico" in (fq7.qualificacao_dados ?? {})), "Execução Fiscal continua igual: sem selo, prioridade média e status da v18");
ok((await salvarForm("mkt", { ...formQBase, slug: "diag-mkt" }, [...PERGS_Q.slice(0, 2),
    { ...PERG("multipla_escolha", "Quando pretende resolver?"), ordem: 3, campo: "prazo_resolucao", opcoes: [{ rotulo: "Imediatamente.", pontos: 0 }, { rotulo: "Estou apenas pesquisando.", pontos: 0 }] }])).erro === null
  && (await salvarForm("mkt", { ...formQBase, slug: "diag-forjado" }, [...PERGS_Q.slice(0, 2),
    { ...PERG("multipla_escolha", "Prioridade?"), ordem: 3, campo: "prioridade_diagnostico", opcoes: [{ rotulo: "Alta", pontos: 0 }, { rotulo: "Baixa", pontos: 0 }] }])).erro !== null,
  "Construtor aceita os campos do diagnóstico no 'Salvar como' e recusa a prioridade como campo");
const linhaD = (await como("mkt", "SELECT qualificacao_dados, status_qualificacao FROM vw_rastreamento_ponta_a_ponta WHERE ficha_id = $1", [fA.id])).rows[0] ?? {};
ok(linhaD.qualificacao_dados?.classificacao_diagnostico === "Alta Prioridade • Decisor • Dívida R$ 100k–300k" && linhaD.status_qualificacao === "qualificado"
  && (await como("mkt", "SELECT id FROM fichas_clientes WHERE id = $1", [fA.id])).rows.length === 0,
  "Marketing vê o selo e as respostas na jornada, sem acesso à ficha (relato continua fechado)");
ok(/permission denied/i.test((await como("caio", "UPDATE fichas_clientes SET qualificacao_dados = '{\"situacao_divida\": \"bloqueio_penhora\"}' WHERE id = $1", [f.caio])).erro ?? ""),
  "O CRM não grava o diagnóstico direto na ficha (fora do GRANT de UPDATE)");

console.log("\n8m. Kanban estilo Projuris (v20): mover card, checklist, histórico e isolamento por cargo");
const aplicarV20 = () => db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261205_v20_kanban_projuris.sql"), "utf8"))
  .then(() => null, (e) => e.message);
const reV20 = await aplicarV20();
ok(reV20 === null, "v20 é reaplicável" + (reV20 ? " — " + reV20 : ""));
const fichaK = async (fid) => (await db.query("SELECT etapa_funil, status_atendimento, motivo_perda, proxima_acao, proxima_acao_em FROM fichas_clientes WHERE id = $1", [fid])).rows[0];
const negado = (r) => r.erro !== null && /permission denied/i.test(r.erro);
const um = async (quem, sql, params = []) => { const r = await como(quem, sql, params); return { ...r, v: r.rows[0] ? Object.values(r.rows[0])[0] : null }; };

// Mover ficha: troca a etapa real e grava a movimentação com o nome do autor.
const origemK = (await fichaK(f.caio)).etapa_funil;
const destinoK = origemK === "em_conversa" ? "proposta" : "em_conversa";
const mvK = await como("caio", "SELECT crm_kanban_mover_card('ficha', $1, $2) AS r", [f.caio, destinoK]);
const depoisK = await fichaK(f.caio);
const logK = (await db.query("SELECT autor_id, texto, coluna_origem, coluna_destino FROM crm_kanban_comentarios WHERE entidade_tipo = 'ficha' AND entidade_id = $1 AND tipo = 'movimentacao' ORDER BY created_at DESC LIMIT 1", [f.caio])).rows[0] ?? {};
ok(mvK.erro === null && depoisK.etapa_funil === destinoK && depoisK.status_atendimento === "em_analise" && depoisK.proxima_acao && depoisK.proxima_acao_em,
  "Mover card atualiza fichas_clientes.etapa_funil (o gatilho sincroniza o status; lead ativo mantém próxima ação)" + (mvK.erro ? " — " + mvK.erro : ""));
ok(logK.autor_id === adv.caio && logK.coluna_origem === origemK && logK.coluna_destino === destinoK && /^Caio Pereira Melo moveu de ".+" para ".+"\.$/.test(logK.texto ?? ""),
  "Movimentação registrada automaticamente: autor (JWT), origem, destino e texto com o nome");
ok((await como("caio", "SELECT id FROM crm_kanban_comentarios WHERE entidade_id = $1", [f.caio])).rows.length >= 1
  && (await como("karolina", "SELECT id FROM crm_kanban_comentarios WHERE entidade_id = $1", [f.caio])).rows.length === 0,
  "Histórico da ficha: Caio lê; Karolina (outra carteira) não");
const mvAlheio = await como("caio", "SELECT crm_kanban_mover_card('ficha', $1, 'proposta') AS r", [f.karol]);
ok(mvAlheio.erro !== null && (await fichaK(f.karol)).etapa_funil !== "proposta", "Caio não move a ficha da Karolina (IDOR)");
ok((await como("caio", "SELECT crm_kanban_mover_card('ficha', $1, 'coluna_falsa')", [f.caio])).erro !== null, "Coluna de destino fora da lista é recusada");
ok(/motivo de perda/i.test((await como("caio", "SELECT crm_kanban_mover_card('ficha', $1, 'perdido')", [f.caio])).erro ?? ""), "'Perdido' sem motivo é recusado");
await como("caio", "SELECT crm_kanban_mover_card('ficha', $1, 'perdido', 'preco')", [f.caio]);
const perdidoK = await fichaK(f.caio);
await como("caio", "SELECT crm_kanban_mover_card('ficha', $1, 'em_conversa')", [f.caio]);
const voltouK = await fichaK(f.caio);
ok(perdidoK.etapa_funil === "perdido" && perdidoK.motivo_perda === "preco" && perdidoK.status_atendimento === "finalizado"
  && voltouK.etapa_funil === "em_conversa" && voltouK.motivo_perda === null && voltouK.proxima_acao,
  "'Perdido' com motivo grava o motivo; ao voltar, o motivo é limpo e a próxima ação continua");

// Escrita direta nas tabelas: ninguém (só as RPCs). Histórico não se forja nem se apaga.
ok(negado(await como("caio", "INSERT INTO crm_kanban_comentarios (entidade_tipo, entidade_id, autor_id, tipo, texto) VALUES ('ficha', $1, $2, 'movimentacao', 'forjado')", [f.caio, adv.fernanda]))
  && negado(await como("caio", "DELETE FROM crm_kanban_comentarios WHERE entidade_id = $1", [f.caio]))
  && negado(await como("caio", "INSERT INTO crm_kanban_tarefas (titulo) VALUES ('direto')"))
  && negado(await como("fernanda", "UPDATE crm_kanban_checklists SET concluido = true")),
  "Sem INSERT/UPDATE/DELETE direto nas tabelas do Kanban (movimentação não se forja; autor vem do JWT)");

// Tarefas: visibilidade pela equipe responsável.
const tC = await um("caio", "SELECT crm_kanban_tarefa_criar('Elaborar embargos', 'Garantia já feita', 'tributario', 'triagem', 'alta', now() + interval '2 days', '00012345620234036100', $1) AS id", [f.caio]);
const tCaio = tC.v;
const linhaT = (await db.query("SELECT advogado_id, criado_por, is_teste, numero_processo, coluna FROM crm_kanban_tarefas WHERE id = $1", [tCaio])).rows[0] ?? {};
ok(tC.erro === null && linhaT.advogado_id === adv.caio && linhaT.criado_por === adv.caio && linhaT.is_teste === false
  && linhaT.numero_processo === "0001234-56.2023.4.03.6100" && linhaT.coluna === "triagem",
  "Caio cria tarefa: responsável e autoria pelo JWT, processo no padrão CNJ" + (tC.erro ? " — " + tC.erro : ""));
const veT = async (quem, tid) => (await como(quem, "SELECT id FROM vw_kanban_tarefas WHERE id = $1", [tid])).rows.length === 1;
ok(await veT("caio", tCaio) && await veT("fernanda", tCaio) && !(await veT("karolina", tCaio)) && !(await veT("ana", tCaio))
  && !(await veT("dev", tCaio)) && !(await veT("mkt", tCaio)),
  "Tarefa do Caio: Caio e a sócia veem; Karolina, Ana, desenvolvedor e marketing não");
ok(/atribuir/i.test((await como("caio", "SELECT crm_kanban_tarefa_atualizar($1, $2::jsonb)", [tCaio, JSON.stringify({ advogado_id: adv.karolina })])).erro ?? ""),
  "Titular não repassa tarefa para outro titular (só para os próprios estagiários)");
ok((await como("caio", "SELECT crm_kanban_tarefa_criar('Ficha alheia', NULL, 'trabalhista', 'triagem', 'media', NULL, NULL, $1)", [f.karol])).erro !== null,
  "Não liga tarefa a ficha que não enxerga");
const upT = await como("fernanda", "SELECT crm_kanban_tarefa_atualizar($1, $2::jsonb)", [tCaio, JSON.stringify({ advogado_id: adv.karolina, prioridade: "baixa" })]);
ok(upT.erro === null && await veT("karolina", tCaio)
  && (await db.query("SELECT texto FROM crm_kanban_comentarios WHERE entidade_id = $1 ORDER BY created_at DESC LIMIT 1", [tCaio])).rows[0]?.texto?.includes("responsável"),
  "Sócia delega a tarefa para outra titular (que passa a ver) e a alteração entra no histórico" + (upT.erro ? " — " + upT.erro : ""));
ok((await como("caio", "SELECT crm_kanban_tarefa_atualizar($1, '{\"coluna\": \"concluido\"}'::jsonb)", [tCaio])).erro !== null, "Coluna só muda por crm_kanban_mover_card (campo fora da lista)");
const mvT = await como("karolina", "SELECT crm_kanban_mover_card('tarefa', $1, 'revisao')", [tCaio]);
ok(mvT.erro === null && (await db.query("SELECT coluna FROM crm_kanban_tarefas WHERE id = $1", [tCaio])).rows[0]?.coluna === "revisao",
  "Mover tarefa troca a coluna da esteira");
const tAna = (await um("ana", "SELECT crm_kanban_tarefa_criar('Organizar documentos', NULL, 'trabalhista') AS id")).v;
ok(tAna && await veT("ana", tAna) && await veT("fernanda", tAna) && !(await veT("caio", tAna))
  && (await como("ana", "SELECT crm_kanban_tarefa_criar('Para o Caio', NULL, 'trabalhista', 'triagem', 'media', NULL, NULL, NULL, $1)", [adv.caio])).erro !== null,
  "Estagiária cria tarefa só para si; a supervisora vê; outro titular não");

// Checklist e comentários.
const itemK = (await um("caio", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'Pedir procuração') AS id", [f.caio])).v;
await como("caio", "SELECT crm_kanban_checklist_salvar('ficha', $1, $2, NULL, true)", [f.caio, itemK]);
const itemRow = (await db.query("SELECT concluido, concluido_por, concluido_em, criado_por FROM crm_kanban_checklists WHERE id = $1", [itemK])).rows[0] ?? {};
ok(itemK && itemRow.concluido === true && itemRow.concluido_por === adv.caio && itemRow.concluido_em && itemRow.criado_por === adv.caio,
  "Checklist: adicionar e marcar (quem concluiu e quando, pelo JWT)");
ok((await como("karolina", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'Invasão')", [f.caio])).erro !== null
  && (await como("karolina", "SELECT id FROM crm_kanban_checklists WHERE entidade_id = $1", [f.caio])).rows.length === 0,
  "Karolina não lê nem altera o checklist da ficha do Caio");
const linhaCom = (await como("caio", "SELECT checklist_total, checklist_feitos FROM vw_kanban_comercial_leitura WHERE ficha_id = $1", [f.caio])).rows[0] ?? {};
ok(Number(linhaCom.checklist_total) === 1 && Number(linhaCom.checklist_feitos) === 1, "Quadro comercial traz o contador do checklist (concluídos/total)");
await como("caio", "SELECT crm_kanban_checklist_salvar('ficha', $1, $2, NULL, NULL, true)", [f.caio, itemK]);
ok((await db.query("SELECT count(*)::int AS n FROM crm_kanban_checklists WHERE id = $1", [itemK])).rows[0].n === 0, "Checklist: excluir item");
const comK = await como("caio", "SELECT crm_kanban_comentario_criar('ficha', $1, 'Cliente pediu retorno amanhã') AS id", [f.caio]);
ok(comK.erro === null && (await db.query("SELECT autor_id, tipo FROM crm_kanban_comentarios WHERE id = $1", [comK.rows[0]?.id])).rows[0]?.autor_id === adv.caio,
  "Comentário interno com autor pelo JWT");
ok(/CPF\/CNPJ/.test((await como("caio", "SELECT crm_kanban_comentario_criar('ficha', $1, 'CPF 529.982.247-25')", [f.caio])).erro ?? "")
  && /CPF\/CNPJ/.test((await como("caio", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'CNPJ 11.222.333/0001-81')", [f.caio])).erro ?? ""),
  "CPF/CNPJ em comentário ou checklist é recusado (LGPD)");

// Marketing digital: só a view comercial, só leitura.
const FORA_JANELA = "etapa_funil NOT IN ('encerrado', 'perdido', 'sem_resposta') OR coalesce(etapa_desde, created_at) > now() - interval '90 days'";
const mktErros = await Promise.all([
  como("mkt", "SELECT crm_kanban_mover_card('ficha', $1, 'proposta')", [f.caio]),
  como("mkt", "SELECT crm_kanban_tarefa_criar('Tarefa do marketing')"),
  como("mkt", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'Item')", [f.caio]),
  como("mkt", "SELECT crm_kanban_comentario_criar('ficha', $1, 'Oi')", [f.caio]),
]);
ok(mktErros.every((r) => /só leitura/i.test(r.erro ?? "")) && (await fichaK(f.caio)).etapa_funil === "em_conversa",
  "Marketing não move card nem cria tarefa, checklist ou comentário (RPC recusa o cargo)");
ok(negado(await como("mkt", "INSERT INTO crm_kanban_comentarios (entidade_tipo, entidade_id, texto) VALUES ('ficha', $1, 'x')", [f.caio]))
  && (await como("mkt", "SELECT id FROM crm_kanban_tarefas")).rows.length === 0
  && (await como("mkt", "SELECT id FROM crm_kanban_checklists")).rows.length === 0
  && (await como("mkt", "SELECT id FROM crm_kanban_comentarios")).rows.length === 0
  && (await como("mkt", "SELECT id FROM vw_kanban_tarefas")).rows.length === 0,
  "Marketing não lê tarefas, checklists nem comentários (e não escreve direto)");
const realK = new Set((await db.query(`SELECT f.id FROM fichas_clientes f LEFT JOIN advogados r ON r.id = f.advogado_id
  WHERE (f.advogado_id IS NULL OR r.cargo IN ('advogado', 'socio', 'estagiario'))
    AND (f.etapa_funil NOT IN ('encerrado', 'perdido', 'sem_resposta') OR coalesce(f.etapa_desde, f.created_at) > now() - interval '90 days')`)).rows.map((r) => r.id));
const comMkt = await como("mkt", "SELECT * FROM vw_kanban_comercial_leitura");
ok(iguais(ids({ rows: comMkt.rows.map((r) => ({ id: r.ficha_id })) }), realK) && !comMkt.rows.some((r) => r.ficha_id === f.dev)
  && comMkt.rows.every((r) => r.proxima_acao === null && r.valor_contratado === null),
  "Marketing lê o quadro comercial da equipe real (nunca o de teste), sem próxima ação nem valor");
const colsK = (await db.query("SELECT string_agg(column_name, ',') AS c FROM information_schema.columns WHERE table_name = 'vw_kanban_comercial_leitura'")).rows[0].c;
ok(!/resumo_fatos|cpf|documento|historico/.test(colsK), "View comercial sem relato, CPF nem conversa (LGPD)");
for (const quem of ["fernanda", "caio", "karolina", "ana", "dev"]) {
  const viaView = new Set((await como(quem, "SELECT ficha_id AS id FROM vw_kanban_comercial_leitura")).rows.map((r) => r.id));
  ok(iguais(viaView, ids(await como(quem, "SELECT id FROM fichas_clientes WHERE " + FORA_JANELA))), quem + ": o quadro comercial mostra exatamente as fichas que já vê");
}
ok(Number((await como("caio", "SELECT valor_contratado FROM vw_kanban_comercial_leitura WHERE ficha_id = $1", [f.caio])).rows[0]?.valor_contratado) === 3000,
  "Quem vê a ficha vê o valor contratado (honorários/êxito) no card");

// Desenvolvedor: só registros de teste.
const tDev = (await um("dev", "SELECT crm_kanban_tarefa_criar('Teste do dev', NULL, 'civil', 'triagem', 'media', NULL, NULL, $1) AS id", [f.dev])).v;
const linhaDev = (await db.query("SELECT is_teste, advogado_id FROM crm_kanban_tarefas WHERE id = $1", [tDev])).rows[0] ?? {};
ok(tDev && linhaDev.is_teste === true && linhaDev.advogado_id === adv.dev && await veT("dev", tDev) && !(await veT("fernanda", tDev)) && !(await veT("caio", tDev)),
  "Tarefa do desenvolvedor nasce como teste e a equipe real não vê (nem a sócia)");
ok((await como("dev", "SELECT id FROM vw_kanban_tarefas")).rows.every((r) => r.id === tDev), "Desenvolvedor vê só as próprias tarefas de teste");
ok((await como("dev", "SELECT crm_kanban_mover_card('ficha', $1, 'proposta')", [f.caio])).erro !== null
  && (await como("dev", "SELECT crm_kanban_tarefa_criar('x', NULL, 'civil', 'triagem', 'media', NULL, NULL, $1)", [f.caio])).erro !== null
  && (await como("dev", "SELECT crm_kanban_tarefa_criar('x', NULL, 'civil', 'triagem', 'media', NULL, NULL, NULL, $1)", [adv.caio])).erro !== null
  && (await como("dev", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'x')", [f.caio])).erro !== null
  && (await como("dev", "SELECT crm_kanban_tarefa_atualizar($1, '{\"prioridade\": \"alta\"}'::jsonb)", [tCaio])).erro !== null,
  "Desenvolvedor não move, liga, atribui nem altera nada da equipe real (cross-tenant)");
ok((await como("dev", "SELECT crm_kanban_mover_card('ficha', $1, 'em_conversa')", [f.dev])).erro === null
  && (await como("dev", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'Item de teste')", [f.dev])).erro === null,
  "Desenvolvedor opera a própria ficha de teste");

// anon: nada.
for (const alvo of ["crm_kanban_tarefas", "crm_kanban_checklists", "crm_kanban_comentarios", "vw_kanban_comercial_leitura", "vw_kanban_tarefas"]) {
  ok(negado(await como("anon", "SELECT * FROM " + alvo)), "anon não lê " + alvo);
}
ok(negado(await como("anon", "SELECT crm_kanban_mover_card('ficha', $1, 'proposta')", [f.caio]))
  && negado(await como("anon", "SELECT crm_kanban_comentario_criar('ficha', $1, 'x')", [f.caio])), "anon não executa as RPCs do Kanban");

// Checklist e histórico somem junto com a ficha (polimórficos, sem FK).
const fLimpa = await novaFicha("Kanban Limpeza", "tributario", adv.caio);
await como("caio", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'Item')", [fLimpa]);
await como("caio", "SELECT crm_kanban_comentario_criar('ficha', $1, 'Nota')", [fLimpa]);
await db.query("DELETE FROM fichas_clientes WHERE id = $1", [fLimpa]);
ok((await db.query("SELECT (SELECT count(*) FROM crm_kanban_checklists WHERE entidade_id = $1) + (SELECT count(*) FROM crm_kanban_comentarios WHERE entidade_id = $1) AS n", [fLimpa])).rows[0].n == 0,
  "Excluir a ficha (service_role) leva o checklist e o histórico dela");

console.log("\n8n. Hardening v21 (auditoria AppSec v18–v20): escrita no Kanban, CPF/CNPJ e forja de prioridade");
// A seção 8m reaplicou a v20 (funções antigas): reaplicar a v21 confere que é reaplicável e restaura.
const reV21 = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261206_v21_hardening_seguranca.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reV21 === null, "v21 é reaplicável (inclusive depois de reaplicar a v20)" + (reV21 ? " — " + reV21 : ""));

// 1. Ficha sem responsável: o titular da área e a sócia só LEEM (RLS); o Kanban não pode ser atalho de escrita.
const semAntes = await fichaK(f.sem);
const convAntes = (await db.query("SELECT count(*)::int AS n FROM crm_conversoes_ads WHERE ficha_id = $1", [f.sem])).rows[0].n;
const mvSemK = await como("karolina", "SELECT crm_kanban_mover_card('ficha', $1, 'cliente_ativo')", [f.sem]);
const mvSemF = await como("fernanda", "SELECT crm_kanban_mover_card('ficha', $1, 'perdido', 'preco')", [f.sem]);
const semDepois = await fichaK(f.sem);
ok((await como("karolina", "SELECT ficha_id FROM vw_kanban_comercial_leitura WHERE ficha_id = $1", [f.sem])).rows.length === 1
  && /assuma a ficha/i.test(mvSemK.erro ?? "") && /assuma a ficha/i.test(mvSemF.erro ?? "")
  && semDepois.etapa_funil === semAntes.etapa_funil && semDepois.motivo_perda === semAntes.motivo_perda
  && (await db.query("SELECT count(*)::int AS n FROM crm_conversoes_ads WHERE ficha_id = $1", [f.sem])).rows[0].n === convAntes,
  "Titular da área e sócia veem a ficha sem responsável no quadro, mas não a movem (nem disparam conversão de anúncio)");
ok((await como("karolina", "UPDATE fichas_clientes SET etapa_funil = 'cliente_ativo' WHERE id = $1", [f.sem])).afetadas === 0,
  "Paridade com o RLS: UPDATE direto na ficha sem responsável também não afeta nada");
ok(/assuma a ficha/i.test((await como("karolina", "SELECT crm_kanban_checklist_salvar('ficha', $1, NULL, 'Item')", [f.sem])).erro ?? "")
  && (await como("karolina", "SELECT crm_kanban_comentario_criar('ficha', $1, 'Vou assumir depois do almoço')", [f.sem])).erro === null,
  "Ficha sem responsável: checklist só depois de assumir; comentário (append-only, só leitura) continua liberado");

// 2. Tarefa visível só pela ficha ligada: lê e comenta, mas não altera, não move nem mexe no checklist.
const tSem = (await um("fernanda", "SELECT crm_kanban_tarefa_criar('Analisar documentos do lead', NULL, 'trabalhista', 'triagem', 'media', NULL, NULL, $1) AS id", [f.sem])).v;
const colunaTSem = async () => (await db.query("SELECT coluna, titulo FROM crm_kanban_tarefas WHERE id = $1", [tSem])).rows[0] ?? {};
ok(tSem && await veT("karolina", tSem), "Tarefa da sócia ligada à ficha sem responsável: a titular da área a vê (leitura)");
const upSem = await como("karolina", "SELECT crm_kanban_tarefa_atualizar($1, '{\"titulo\": \"Alterada pela Karolina\"}'::jsonb)", [tSem]);
const mvSem = await como("karolina", "SELECT crm_kanban_mover_card('tarefa', $1, 'concluido')", [tSem]);
const ckSem = await como("karolina", "SELECT crm_kanban_checklist_salvar('tarefa', $1, NULL, 'Item')", [tSem]);
const tSemDepois = await colunaTSem();
ok([upSem, mvSem, ckSem].every((r) => /equipe responsável/i.test(r.erro ?? "")) && tSemDepois.coluna === "triagem"
  && tSemDepois.titulo === "Analisar documentos do lead",
  "IDOR horizontal: quem só vê a tarefa pela ficha ligada não altera, não move nem mexe no checklist");
ok((await como("karolina", "SELECT crm_kanban_comentario_criar('tarefa', $1, 'Posso ajudar nesta')", [tSem])).erro === null
  && (await como("fernanda", "SELECT crm_kanban_mover_card('tarefa', $1, 'elaboracao')", [tSem])).erro === null,
  "Comentário continua liberado para quem vê; a responsável move normalmente");
ok((await como("ana", "SELECT crm_kanban_tarefa_atualizar($1, '{\"prioridade\": \"alta\"}'::jsonb)", [tCaio])).erro !== null
  && (await como("dev", "SELECT crm_kanban_mover_card('tarefa', $1, 'concluido')", [tSem])).erro !== null
  && (await como("mkt", "SELECT crm_kanban_mover_card('tarefa', $1, 'concluido')", [tSem])).erro !== null,
  "Estagiária, desenvolvedor e marketing continuam sem alterar tarefas alheias");

// 3. LGPD: CPF/CNPJ válido sem pontuação ou com espaços também é recusado no texto livre do Kanban.
const docsSoltos = ["CPF 52998224725", "CNPJ 11222333000181", "documento 529 982 247 25", "cnpj 11 222 333 0001 81"];
const resDocs = [];
for (const t of docsSoltos) resDocs.push(await como("caio", "SELECT crm_kanban_comentario_criar('ficha', $1, $2)", [f.caio, t]));
ok(resDocs.every((r) => /CPF\/CNPJ/.test(r.erro ?? "")),
  "Kanban recusa CPF/CNPJ sem pontuação ou com espaços (antes passava)");
ok((await como("caio", "SELECT crm_kanban_comentario_criar('ficha', $1, $2)",
  [f.caio, "Processo 0001234-56.2023.4.03.6100; ligar (66) 99999-0000 ou 66 99999 0000 às 10h"])).erro === null,
  "Número CNJ e telefone continuam aceitos no texto livre (sem falso positivo)");

// 4. Qualificação lida pelo marketing: documento escrito de qualquer jeito vira "[documento removido]".
const qDoc = (await db.query("SELECT crm_qualificacao_normalizar($1::jsonb) AS q", [JSON.stringify({
  razao_social: "Empresa 529 982 247 25 Ltda", cidade: "Sinop 11222333000181", exequente: "Fazenda 11.222.333/0001-81",
  nome_responsavel_terceiro: "João 529982247/25" })])).rows[0].q;
ok(["razao_social", "cidade", "exequente", "nome_responsavel_terceiro"].every((k) => (qDoc[k] ?? "").includes("[documento removido]") && !/[0-9]{3}/.test(qDoc[k])),
  "crm_qualificacao_normalizar remove CPF/CNPJ com espaço, barra ou sem pontuação");
const qDocEnv = await enviarQ(95, "(66) 99240-0095", null, { razao_social: "Comercial 529 982 247 25 Ltda", cidade: "Sorriso" });
const jornadaDoc = (await como("mkt", "SELECT qualificacao_dados, razao_social FROM vw_rastreamento_ponta_a_ponta WHERE telefone = '5566992400095'")).rows[0] ?? {};
ok(qDocEnv?.status === "qualificado" && jornadaDoc.razao_social === "Comercial [documento removido] Ltda"
  && !/52998224725|529 982 247 25/.test(JSON.stringify(jornadaDoc)),
  "Marketing lê a jornada sem o CPF digitado com espaços na razão social");

// 5. Forja de prioridade direto no banco (defesa em profundidade: a Edge já recusa esses campos).
const qForja = await enviarQ(96, "(66) 99240-0096", null, { situacao_divida: "bloqueio_penhora", valor_divida: "acima_1mi",
  prazo_resolucao: "imediatamente", decisor_financeiro: "proprietario", prioridade_diagnostico: "alta", classificacao_diagnostico: "Alta forjada" });
const fForja = await fichaQ("(66) 99240-0096");
const prioForja = (await db.query("SELECT prioridade FROM fichas_clientes WHERE id = $1", [fForja.id])).rows[0]?.prioridade;
ok(qForja?.status === "qualificado" && fForja.id && prioForja === "media"
  && !["situacao_divida", "valor_divida", "prazo_resolucao", "decisor_financeiro", "prioridade_diagnostico", "classificacao_diagnostico"]
    .some((k) => k in (fForja.qualificacao_dados ?? {})),
  "crm_form_enviar descarta diagnóstico e prioridade vindos de p_qualificacao (formulário sem essas perguntas fica com prioridade média)");

// 6. Caminho legítimo: assumir a ficha libera mover e checklist.
ok((await como("karolina", "SELECT crm_ficha_assumir($1)", [f.sem])).erro === null
  && (await como("karolina", "SELECT crm_kanban_mover_card('ficha', $1, 'em_conversa')", [f.sem])).erro === null
  && (await fichaK(f.sem)).etapa_funil === "em_conversa",
  "Depois de assumir (crm_ficha_assumir), a titular move a ficha no Kanban");

// 7. LGPD do marketing por embed do PostgREST (subconsulta com o papel do usuário) e pelo catálogo inteiro.
const embedMkt = await como("mkt", `SELECT a.ficha_id,
    (SELECT row_to_json(x) FROM (SELECT f.cpf, f.resumo_fatos, f.proxima_acao FROM fichas_clientes f WHERE f.id = a.ficha_id) x) AS ficha,
    (SELECT json_agg(c.valor_total) FROM fin_contratos c WHERE c.ficha_id = a.ficha_id) AS contratos,
    (SELECT json_agg(d.documento) FROM clientes_cadastro d WHERE d.ficha_id = a.ficha_id) AS cadastro
  FROM crm_atribuicao_leads a`);
ok(embedMkt.erro === null && embedMkt.rows.length > 0 && embedMkt.rows.every((r) => r.ficha === null && r.contratos === null && r.cadastro === null),
  "Marketing: embed de fichas/contratos/cadastro a partir da atribuição volta vazio (RLS vale dentro do join)");
const embedK = await como("mkt", `SELECT k.ficha_id, (SELECT row_to_json(x) FROM (SELECT f.resumo_fatos, f.cpf FROM fichas_clientes f WHERE f.id = k.ficha_id) x) AS ficha
  FROM vw_kanban_comercial_leitura k`);
ok(embedK.rows.length > 0 && embedK.rows.every((r) => r.ficha === null), "Marketing: join do quadro comercial com fichas_clientes não traz relato nem CPF");
await db.query(`UPDATE fichas_clientes SET cpf = '52998224725', proxima_acao = 'ACAO_INTERNA_SIGILOSA' WHERE id = $1`, [f.caio]);
const SIGILO = /52998224725|11222333000181|Relato fictício|ACAO_INTERNA_SIGILOSA/;
const legiveis = (await db.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm') AND has_table_privilege('authenticated', c.oid, 'SELECT')`)).rows.map((r) => r.relname);
const vazaRel = [];
for (const rel of legiveis) {
  const r = await como("mkt", `SELECT * FROM public.${rel}`);
  if (SIGILO.test(JSON.stringify(r.rows)) || r.rows.some((x) => (x.valor_total ?? x.valor_contratado ?? x.valor_pago ?? null) !== null)) vazaRel.push(rel);
}
ok(vazaRel.length === 0, `Marketing: nenhuma tabela/view devolve CPF, CNPJ, relato, próxima ação ou valor (${legiveis.length} conferidas)${vazaRel.length ? ": " + vazaRel.join(", ") : ""}`);
const fnsZero = (await db.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.pronargs = 0 AND p.prorettype <> 'trigger'::regtype AND p.prorettype <> 'void'::regtype
    AND has_function_privilege('authenticated', p.oid, 'EXECUTE')`)).rows.map((r) => r.proname);
const vazaFn = [];
for (const fn of fnsZero) {
  const r = await como("mkt", `SELECT * FROM public.${fn}()`);
  if (SIGILO.test(JSON.stringify(r.rows))) vazaFn.push(fn);
}
ok(vazaFn.length === 0, `Marketing: nenhuma RPC sem argumentos devolve dado sigiloso (${fnsZero.length} conferidas)${vazaFn.length ? ": " + vazaFn.join(", ") : ""}`);

console.log("\n8o. Prospecção Outbound (v22): lead do Motor vira ficha sem responsável; só a chave de servidor grava");
const reV22 = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261208_v22_prospeccao_outbound.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reV22 === null, "v22 é reaplicável" + (reV22 ? " — " + reV22 : ""));
// Regra documentada: reaplicou a v22, reaplique a v23 (as verificações abaixo da v22 rodam na RPC da v23: compatibilidade).
const reV23a = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261210_v23_outbound_historico_ia.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reV23a === null, "v23 reaplicada depois da v22" + (reV23a ? " — " + reV23a : ""));
const telOut = "5565991234567";
const leadOut = (extra = {}) => JSON.stringify({ nome: "Lead Outbound Teste", telefone: telOut, empresa: "Empresa Fictícia",
  segmento: "Comércio", campanha_nome: "Campanha <Teste>", primeira_resposta: "Tenho interesse. Meu CPF é 529.982.247-25", dados_extras: { cpf: "52998224725" }, ...extra });
const recebe = async (lead, area = "tributario") => (await comoServico("SELECT crm_outbound_receber_lead($1::jsonb, $2) AS r", [lead, area]))[0].r;
for (const quem of ["caio", "fernanda", "anon"]) {
  ok((await como(quem, "SELECT crm_outbound_receber_lead($1::jsonb, 'tributario')", [leadOut()])).erro !== null, `${quem} não chama a RPC do webhook outbound`);
}
const r1 = await recebe(leadOut());
ok(r1.ok === true && r1.nova === true && !!r1.ficha_id, "Lead novo vira ficha");
const fOut = (await db.query("SELECT * FROM fichas_clientes WHERE id = $1", [r1.ficha_id])).rows[0];
ok(fOut.origem_cadastro === "outbound" && fOut.advogado_id === null && fOut.area_identificada === "tributario" && fOut.telefone === telOut,
  "Ficha outbound: sem responsável, na área configurada, com o telefone E.164");
ok(fOut.proxima_acao && fOut.proxima_acao_em, "Ficha nasce com próxima ação (regra de ouro)");
ok(!/529\.?982\.?247-?25|52998224725/.test(fOut.resumo_fatos) && /Primeira resposta/.test(fOut.resumo_fatos), "Resumo traz a resposta sem o CPF (LGPD) e sem os dados_extras");
const atrOut = (await db.query("SELECT canal, utm_campaign FROM crm_atribuicao_leads WHERE ficha_id = $1", [r1.ficha_id])).rows[0];
ok(atrOut?.canal === "outbound" && atrOut.utm_campaign === "Campanha Teste", "Atribuição: canal outbound com a campanha (sem < >)");
const r2 = await recebe(leadOut());
ok(r2.ok === true && r2.nova === false && r2.ficha_id === r1.ficha_id, "Reenvio do Motor (reenviar_crm) não duplica a ficha");
const msgsOut = (await db.query("SELECT conteudo FROM crm_outbound_mensagens WHERE ficha_id = $1", [r1.ficha_id])).rows;
ok(msgsOut.length === 1 && !/529\.?982/.test(msgsOut[0].conteudo), "Histórico: 1 mensagem, sem duplicar e sem CPF");
await recebe(leadOut({ primeira_resposta: "Pode me ligar amanhã?" }));
ok((await db.query("SELECT count(*)::int AS n FROM crm_outbound_mensagens WHERE ficha_id = $1", [r1.ficha_id])).rows[0].n === 2, "Nova resposta do mesmo lead soma ao histórico da ficha ativa");
const antesBot = (await db.query("SELECT count(*)::int AS n FROM fichas_clientes")).rows[0].n;
const rBot = await recebe(leadOut({ telefone: "5566900000000" }));
ok(rBot.ok === true && rBot.nova === false && (await db.query("SELECT count(*)::int AS n FROM fichas_clientes")).rows[0].n === antesBot,
  "Telefone com ficha ativa do atendimento receptivo: não cria outra (só registra a mensagem)");
ok((await recebe(leadOut({ telefone: "556533334444" }))).motivo === "telefone_invalido", "Telefone fora do padrão 55 + DDD + 9 dígitos é recusado");
ok((await recebe(leadOut(), "outra")).motivo === "area_invalida", "Área fora das 6 canônicas é recusada");
ok(ids(await como("caio", "SELECT id FROM fichas_clientes WHERE id = $1", [r1.ficha_id])).has(r1.ficha_id), "Titular da área (Caio) vê a ficha outbound na fila");
ok(ids(await como("fernanda", "SELECT id FROM fichas_clientes WHERE id = $1", [r1.ficha_id])).has(r1.ficha_id), "Sócia vê a ficha outbound");
ok((await como("karolina", "SELECT id FROM fichas_clientes WHERE id = $1", [r1.ficha_id])).rows.length === 0, "Titular de outra área não vê");
ok((await como("caio", "SELECT conteudo FROM crm_outbound_mensagens WHERE ficha_id = $1", [r1.ficha_id])).rows.length === 2, "Titular da área lê o histórico");
for (const quem of ["karolina", "mkt", "dev", "anon"]) {
  ok((await como(quem, "SELECT conteudo FROM crm_outbound_mensagens")).rows.length === 0, `${quem} não lê o histórico outbound`);
}
ok((await como("caio", "INSERT INTO crm_outbound_mensagens (ficha_id, conteudo) VALUES ($1, 'forjada')", [r1.ficha_id])).erro !== null, "Ninguém grava histórico direto pela API");
ok((await como("caio", "UPDATE fichas_clientes SET origem_cadastro = 'outbound' WHERE id = $1", [f.caio])).erro !== null, "O CRM não forja a origem outbound");

console.log("\n8p. Prospecção Outbound (v23): conversa completa com a IA (Cláudia) e resumo da qualificação");
const reV23 = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261210_v23_outbound_historico_ia.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reV23 === null, "v23 é reaplicável" + (reV23 ? " — " + reV23 : ""));
const telIa = "5565991230000";
const LEAD_IA = "4f8b2c1a-9d3e-4a5b-8c7d-6e5f4a3b2c1d";
const histIa = [
  { direcao: "saida", autor: "campanha", template_nome: "execucao_fiscal_contato_v8", conteudo: "[Template execucao_fiscal_contato_v8: Primeiro contato ativo.] empresa=Empresa IA", created_at: "2026-12-09T12:00:00.000Z" },
  { direcao: "entrada", autor: "lead", template_nome: null, conteudo: "ok", created_at: "2026-12-09T12:05:00.000Z" },
  { direcao: "saida", autor: "ia", template_nome: null, conteudo: "Olá! Sou a Cláudia. A dívida é com a Receita ou PGFN?", created_at: "2026-12-09T12:05:30.000Z" },
  { direcao: "entrada", autor: "lead", template_nome: null, conteudo: "PGFN, CNPJ 11.222.333/0001-81", created_at: "2026-12-09T12:07:00.000Z" },
  { direcao: "entrada", autor: "lead", template_nome: null, conteudo: "ok", created_at: "2026-12-09T12:08:00.000Z" },
  { direcao: "saida", autor: "hacker", template_nome: "<script>", conteudo: "autor fora do contrato vira saída sem autor", created_at: "não é data" },
  { direcao: "lado", conteudo: "direção inválida e sem autor: ignorada" },
  "não é objeto",
];
const leadIa = (extra = {}) => JSON.stringify({ lead_id: LEAD_IA, nome: "Lead IA Teste", telefone: telIa, empresa: "Empresa IA", segmento: "Indústria",
  campanha_nome: "Campanha IA", primeira_resposta: "ok", dados_extras: {}, origem: "agente_ia",
  resumo_qualificacao: "Dívida na PGFN acima de R$ 100 mil, decisor, quer parcelar. CPF 529.982.247-25", historico: histIa, ...extra });
const rIa = await recebe(leadIa());
ok(rIa.ok === true && rIa.nova === true && rIa.mensagens === 6, `Aviso com histórico vira ficha e grava as 6 mensagens válidas (${rIa.mensagens})`);
const fIa = (await db.query("SELECT resumo_fatos FROM fichas_clientes WHERE id = $1", [rIa.ficha_id])).rows[0];
ok(/Resumo da qualificação \(IA Cláudia\)/.test(fIa.resumo_fatos) && !/529\.?982/.test(fIa.resumo_fatos), "Ficha nova traz o resumo da IA no relato, sem CPF");
const msgsIa = (await db.query("SELECT direcao, autor, template_nome, enviado_em, conteudo FROM crm_outbound_mensagens WHERE ficha_id = $1 ORDER BY enviado_em NULLS LAST", [rIa.ficha_id])).rows;
ok(msgsIa.filter((m) => m.conteudo === "ok").length === 2, "\"ok\" em horários diferentes: as duas mensagens ficam (antes a v22 descartava)");
ok(msgsIa[0].autor === "campanha" && msgsIa[0].template_nome === "execucao_fiscal_contato_v8" && msgsIa[0].enviado_em !== null, "Autor, template e horário do Motor gravados");
ok(msgsIa.some((m) => m.autor === "ia" && m.direcao === "saida") && msgsIa.filter((m) => m.autor === "lead").every((m) => m.direcao === "entrada"), "Direção coerente com o autor (lead = entrada; IA = saída)");
ok(msgsIa.some((m) => m.autor === null && m.direcao === "saida" && m.template_nome === null && m.enviado_em === null), "Autor, template e data fora do contrato viram NULL (o aviso não cai)");
ok(!msgsIa.some((m) => /11\.?222\.?333/.test(m.conteudo)), "CNPJ escrito pelo lead é removido do histórico (LGPD)");
const oIa = (await db.query("SELECT motor_lead_id, origem, resumo_qualificacao, recebimentos FROM crm_outbound_leads WHERE ficha_id = $1", [rIa.ficha_id])).rows;
ok(oIa.length === 1 && oIa[0].motor_lead_id === LEAD_IA && oIa[0].origem === "agente_ia" && !/529\.?982/.test(oIa[0].resumo_qualificacao), "Lead do Motor, origem e resumo (sem CPF) gravados");
const rIa2 = await recebe(leadIa({ origem: "reenvio_manual", resumo_qualificacao: "" }));
const nIa = (await db.query("SELECT count(*)::int AS n FROM crm_outbound_mensagens WHERE ficha_id = $1", [rIa.ficha_id])).rows[0].n;
const oIa2 = (await db.query("SELECT origem, resumo_qualificacao, recebimentos FROM crm_outbound_leads WHERE ficha_id = $1", [rIa.ficha_id])).rows;
ok(rIa2.nova === false && rIa2.mensagens === 0 && nIa === 6, "Reenvio do mesmo histórico (reenviar_crm) não duplica mensagens");
ok(oIa2.length === 1 && oIa2[0].origem === "reenvio_manual" && /PGFN/.test(oIa2[0].resumo_qualificacao) && oIa2[0].recebimentos === 2, "Reenvio atualiza a origem, conta o aviso e não apaga o resumo com vazio");
const rIa3 = await recebe(leadIa({ historico: [...histIa, { direcao: "entrada", autor: "lead", conteudo: "Pode ser amanhã às 10h?", created_at: "2026-12-10T09:00:00Z" }] }));
ok(rIa3.mensagens === 1, "Histórico maior: só a mensagem nova entra");
ok((await recebe(leadIa({ historico: "não é lista" }))).ok === true, "Histórico fora do formato é ignorado sem derrubar o aviso");
// Compatibilidade: linha da v22 (só a primeira resposta, sem horário) é completada pelo histórico, não duplicada.
const telV22 = "5565991239999";
const rV22 = await recebe(JSON.stringify({ nome: "Lead Antigo", telefone: telV22, campanha_nome: "C", primeira_resposta: "Tenho interesse" }));
await recebe(JSON.stringify({ nome: "Lead Antigo", telefone: telV22, campanha_nome: "C", primeira_resposta: "Tenho interesse", lead_id: LEAD_IA,
  historico: [{ direcao: "entrada", autor: "lead", conteudo: "Tenho interesse", created_at: "2026-12-09T10:00:00Z" }] }));
const mV22 = (await db.query("SELECT autor, enviado_em FROM crm_outbound_mensagens WHERE ficha_id = $1", [rV22.ficha_id])).rows;
ok(mV22.length === 1 && mV22[0].autor === "lead" && mV22[0].enviado_em !== null, "Primeira resposta sem horário é completada pelo histórico (sem duplicar)");
const dIa = (await db.query("SELECT count(*)::int AS n FROM crm_outbound_leads WHERE ficha_id = $1", [rV22.ficha_id])).rows[0].n;
ok(dIa === 1, "Aviso antigo sem lead_id/origem/resumo não cria linha vazia em crm_outbound_leads");
// Quem lê: a mesma regra da ficha (v22).
ok((await como("caio", "SELECT resumo_qualificacao FROM crm_outbound_leads WHERE ficha_id = $1", [rIa.ficha_id])).rows.length === 1, "Titular da área lê o resumo da IA");
ok((await como("fernanda", "SELECT conteudo FROM crm_outbound_mensagens WHERE ficha_id = $1", [rIa.ficha_id])).rows.length === 7, "Sócia lê a conversa completa");
for (const quem of ["karolina", "mkt", "dev", "anon"]) {
  ok((await como(quem, "SELECT resumo_qualificacao FROM crm_outbound_leads")).rows.length === 0, `${quem} não lê o resumo da IA`);
}
ok((await como("caio", "INSERT INTO crm_outbound_leads (ficha_id, resumo_qualificacao) VALUES ($1, 'forjado')", [rIa.ficha_id])).erro !== null, "Ninguém grava o resumo direto pela API");
ok((await como("caio", "UPDATE crm_outbound_mensagens SET conteudo = 'alterada' WHERE ficha_id = $1", [rIa.ficha_id])).erro !== null, "Ninguém altera a conversa pela API");
for (const quem of ["caio", "fernanda", "anon"]) {
  ok((await como(quem, "SELECT crm_outbound_gravar_mensagem($1, 'entrada', 'lead', NULL, now(), 'forjada', NULL)", [rIa.ficha_id])).erro !== null, `${quem} não chama a gravação interna`);
}

console.log("\n8q. Prospecção Outbound (v24): tipo de caso da campanha e reunião marcada pela IA (Cláudia)");
const reV24 = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261211_v24_outbound_tipo_caso_agendamento_ia.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reV24 === null, "v24 é reaplicável" + (reV24 ? " — " + reV24 : ""));
const tiposV24 = (await db.query(`SELECT crm_outbound_tipo_caso('Civil') AS a, crm_outbound_tipo_caso('tributario') AS b, crm_outbound_tipo_caso('penal') AS c,
  crm_outbound_tipo_caso_area('outro') AS d, crm_outbound_tipo_caso_area('civel') AS e`)).rows[0];
ok(tiposV24.a === "civel" && tiposV24.b === "tributario_execucao_fiscal" && tiposV24.c === null && tiposV24.d === null && tiposV24.e === "civil",
  "Tipo de caso: códigos, áreas canônicas viram tipo e 'Outro' não tem área");

// Campanha → tipo de caso (gravado pelo CRM com o JWT de quem cria a campanha).
const CAMP = ["6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41", "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42", "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43"];
const insCamp = (quem, idc, tipo) => como(quem, "INSERT INTO crm_outbound_campanhas (motor_campanha_id, tipo_caso) VALUES ($1, $2) RETURNING criado_por", [idc, tipo]);
const camp1 = await insCamp("caio", CAMP[0], "tributario_execucao_fiscal");
ok(camp1.erro === null && camp1.rows[0]?.criado_por === adv.caio, `Titular grava o tipo de caso da campanha, com autoria pelo JWT${camp1.erro ? " — " + camp1.erro : ""}`);
ok((await insCamp("fernanda", CAMP[1], "trabalhista")).erro === null, "Sócia grava o tipo de caso da campanha");
for (const quem of ["ana", "mkt", "dev", "anon"]) ok((await insCamp(quem, CAMP[2], "civel")).erro !== null, `${quem} não grava tipo de caso de campanha`);
ok((await como("caio", "INSERT INTO crm_outbound_campanhas (motor_campanha_id, tipo_caso, criado_por) VALUES ($1, 'civel', $2)", [CAMP[2], adv.fernanda])).erro !== null,
  "Autoria da campanha não é forjável");
ok((await insCamp("caio", CAMP[2], "penal")).erro !== null, "Tipo de caso fora da lista é recusado");
ok((await como("caio", "UPDATE crm_outbound_campanhas SET tipo_caso = 'civel' WHERE motor_campanha_id = $1", [CAMP[0]])).erro !== null
  && (await como("fernanda", "DELETE FROM crm_outbound_campanhas WHERE motor_campanha_id = $1", [CAMP[0]])).erro !== null, "Ninguém altera nem apaga o tipo da campanha pela API");
ok((await como("karolina", "SELECT motor_campanha_id FROM crm_outbound_campanhas")).rows.length === 2, "Titulares leem o tipo das campanhas");
for (const quem of ["ana", "mkt", "dev", "anon"]) ok((await como(quem, "SELECT motor_campanha_id FROM crm_outbound_campanhas")).rows.length === 0, `${quem} não lê as campanhas`);

// Tipo de caso na ficha: só o servidor grava.
ok(/permission denied/i.test((await como("caio", "UPDATE fichas_clientes SET tipo_caso = 'civel' WHERE id = $1", [f.caio])).erro ?? ""), "O CRM não grava tipo_caso na ficha");
const rTipo = await recebe(JSON.stringify({ nome: "Lead Tipo", telefone: "5565981110001", campanha_nome: "C", primeira_resposta: "Oi" }), "trabalhista");
const defTipo = async (tipo) => (await comoServico("SELECT crm_outbound_tipo_caso_definir($1, $2) AS r", [rTipo.ficha_id, tipo]))[0].r;
ok(await defTipo("trabalhista") === true && await defTipo("civel") === false
  && (await db.query("SELECT tipo_caso FROM fichas_clientes WHERE id = $1", [rTipo.ficha_id])).rows[0].tipo_caso === "trabalhista",
  "Webhook grava o tipo de caso da campanha uma vez (não troca o gravado)");
ok((await como("karolina", "SELECT tipo_caso FROM fichas_clientes WHERE id = $1", [rTipo.ficha_id])).rows[0]?.tipo_caso === "trabalhista", "Titular da área lê o tipo de caso na fila");
for (const quem of ["caio", "fernanda", "anon"]) {
  ok((await como(quem, "SELECT crm_outbound_tipo_caso_definir($1, 'civel')", [rTipo.ficha_id])).erro !== null, `${quem} não chama crm_outbound_tipo_caso_definir`);
}

// Horários livres para a IA (grade do Caio da seção 8h: seg–sex, 08h–18h, reuniões de 60 min).
const horarios = async (args) => (await comoServico("SELECT crm_outbound_horarios($1, $2, $3, $4, $5, $6) AS r", args))[0].r;
for (const quem of ["caio", "fernanda", "anon"]) ok((await como(quem, "SELECT crm_outbound_horarios('tributario')")).erro !== null, `${quem} não consulta os horários da IA`);
const infoSlots = async (slots, advId) => (await db.query(`SELECT ((s->>'inicio')::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date::text AS dia,
    extract(epoch FROM ((s->>'fim')::timestamptz - (s->>'inicio')::timestamptz)) / 60 AS dur,
    crm_slot_motivo($2, (s->>'inicio')::timestamptz, (s->>'fim')::timestamptz, true) AS motivo,
    (s->>'inicio')::timestamptz >= now() + interval '2 hours' AS antecede
  FROM jsonb_array_elements($1::jsonb) s`, [JSON.stringify(slots), advId])).rows;
const h1 = await horarios(["tributario_execucao_fiscal", null, null, 3, null, 4]);
const i1 = await infoSlots(h1?.slots ?? [], adv.caio);
const porDia = i1.reduce((m, x) => m.set(x.dia, (m.get(x.dia) ?? 0) + 1), new Map());
ok(h1?.ok === true && h1.advogado_id === adv.caio && h1.area === "tributario" && i1.length > 0
  && i1.every((x) => x.motivo === null && x.antecede && Number(x.dur) === 60) && porDia.size <= 3 && [...porDia.values()].every((n) => n <= 4),
  `Horários: titular da área, livres na grade, 2 h de antecedência, até 4 por dia em até 3 dias (${i1.length} em ${porDia.size} dia(s))`);
const h30 = await horarios(["tributario", null, null, 2, 30, 6]);
ok(h30?.ok === true && (await infoSlots(h30.slots, adv.caio)).every((x) => Number(x.dur) === 30 && x.motivo === null), "Duração pedida (30 min) respeitada");
const hSem = await horarios(["cartorario_reurb", null, null, 5, null, 4]);
ok(hSem?.ok === true && hSem.slots.length === 0 && hSem.advogado_id === null, "Área sem advogado com grade: lista vazia");
ok((await horarios(["penal", null, null, 5, null, 4])).motivo === "area_invalida", "Área inválida é recusada");
ok((await horarios(["tributario", adv.karolina, null, 5, null, 4])).motivo === "advogado_invalido", "Advogado que não atende a área é recusado");
ok((await horarios(["tributario", null, null, 5, 5, 4])).motivo === "duracao_invalida", "Duração fora de 15–240 min é recusada");
// Ficha ativa da estagiária: a agenda é da supervisora (grade da sócia, seção 8k).
const telAna = "5565981110007";
const rAnaO = await recebe(JSON.stringify({ nome: "Lead da Estagiária", telefone: telAna, campanha_nome: "C", primeira_resposta: "Oi" }));
await db.query("UPDATE fichas_clientes SET advogado_id = $2 WHERE id = $1", [rAnaO.ficha_id, adv.ana]);
const hAna = await horarios(["tributario", null, telAna, 2, null, 2]);
ok(hAna?.ok === true && hAna.advogado_id === adv.fernanda && hAna.slots.length > 0, "Ficha da estagiária: horários da supervisora");
const hDif = await horarios(["tributario", adv.caio, telAna, 2, null, 2]);
ok(hDif?.motivo === "advogado_diferente_do_responsavel" && hDif.advogado_id === adv.fernanda, "Pedido de outro advogado para lead com responsável é recusado (indica quem atende)");

// Agendamento pela IA.
const agendarIa = async (corpo, padrao = "tributario") =>
  (await comoServico("SELECT crm_outbound_agendar_reuniao($1::jsonb, $2) AS r", [JSON.stringify(corpo), padrao]))[0].r;
for (const quem of ["caio", "fernanda", "anon"]) {
  ok((await como(quem, "SELECT crm_outbound_agendar_reuniao('{}'::jsonb, 'tributario')")).erro !== null, `${quem} não agenda pela RPC da IA`);
}
const LEAD_AG = "7c8d9e0f-1a2b-4c3d-8e9f-0a1b2c3d4e51";
const iso = (t) => new Date(t).toISOString();
const baseAg = { lead_id: LEAD_AG, telefone: "5565981110002", nome: "Lead Agenda IA", empresa: "Empresa Agenda Ltda", area_caso: "tributario_execucao_fiscal",
  advogado_id: null, data_hora_inicio: iso(h1.slots[0].inicio), duracao_minutos: null, resumo_conversa: "Dívida na PGFN; CPF 529.982.247-25",
  dados_extras: { cidade: "Cuiabá" } };
const ultAntes = (await db.query("SELECT ultima_atribuicao FROM advogados WHERE id = $1", [adv.caio])).rows[0].ultima_atribuicao;
const ag1 = await agendarIa(baseAg);
ok(ag1?.ok === true && ag1.nova_ficha === true && ag1.advogado_id === adv.caio && ag1.tipo_caso === "tributario_execucao_fiscal",
  `Lead novo: ficha criada e reunião com o titular da área${ag1?.motivo ? " — " + ag1.motivo + " " + (ag1.detalhe ?? "") : ""}`);
const fAg = (await db.query(`SELECT advogado_id, status_atendimento, etapa_funil, tipo_caso, origem_cadastro, resumo_fatos, proxima_acao, proxima_acao_em
  FROM fichas_clientes WHERE id = $1`, [ag1?.ficha_id])).rows[0];
ok(fAg?.advogado_id === adv.caio && fAg.status_atendimento === "agendado" && fAg.etapa_funil === "horario_confirmado" && fAg.origem_cadastro === "outbound"
  && fAg.tipo_caso === "tributario_execucao_fiscal" && new Date(fAg.proxima_acao_em).getTime() === new Date(h1.slots[0].inicio).getTime(),
  "Ficha: responsável = advogado da reunião, 'agendado' (horário confirmado), tipo de caso e próxima ação na data da reunião");
ok(!/529\.?982/.test(fAg?.resumo_fatos ?? "") && /Resumo da qualificação/.test(fAg?.resumo_fatos ?? ""), "Resumo da conversa vai para a ficha sem o CPF");
ok((await db.query("SELECT motor_lead_id, origem FROM crm_outbound_leads WHERE ficha_id = $1", [ag1?.ficha_id])).rows[0]?.origem === "agente_ia", "Lead do Motor registrado com origem agente_ia");
const ultDepois = (await db.query("SELECT ultima_atribuicao FROM advogados WHERE id = $1", [adv.caio])).rows[0].ultima_atribuicao;
ok(ultDepois && (!ultAntes || new Date(ultDepois) > new Date(ultAntes)), "Rodízio: ultima_atribuicao do advogado atualizada");
const gAg = (await db.query("SELECT ficha_id, status, area_juridica, titulo_evento FROM agenda_advogados WHERE id = $1", [ag1?.agenda_id])).rows[0];
ok(gAg?.status === "confirmado" && gAg.ficha_id === ag1.ficha_id && gAg.area_juridica === "tributario" && /Empresa Agenda Ltda/.test(gAg.titulo_evento),
  "Reunião gravada na agenda do advogado, como o dfu_confirmar do bot");
ok(ag1?.aviso_whatsapp === "pendente" && (await notifs(ag1.agenda_id)).length === 1, "Gatilho de sempre gera o aviso no WhatsApp do advogado");
ok(ag1?.google_calendar === "desativado", "Sem conta Google ativa: nada na fila do Google Calendar (como no atendimento do bot)");
const ag1b = await agendarIa(baseAg);
ok(ag1b?.ok === true && ag1b.duplicado === true && ag1b.agenda_id === ag1.agenda_id
  && (await db.query("SELECT count(*)::int AS n FROM agenda_advogados WHERE ficha_id = $1", [ag1.ficha_id])).rows[0].n === 1, "Pedido repetido pelo Motor não duplica a reunião");
const agOcup = await agendarIa({ ...baseAg, lead_id: null, telefone: "5565981110003", nome: "Outro Lead", advogado_id: adv.caio });
ok(agOcup?.motivo === "indisponivel" && agOcup.detalhe === "agenda_ocupada"
  && (await db.query("SELECT count(*)::int AS n FROM fichas_clientes WHERE telefone = '5565981110003'")).rows[0].n === 0,
  "Horário já ocupado: recusado sem criar ficha");
ok((await agendarIa({ ...baseAg, lead_id: null, telefone: "5565981110003", nome: "Outro Lead" }))?.detalhe === "sem_advogado_livre", "Sem advogado indicado e ninguém livre na área: recusado");
// Grade do Caio neste ponto (seção 8k): todos os dias, 12h–14h. 20h fica fora do expediente.
const agFora = await agendarIa({ ...baseAg, telefone: "5565981110004", advogado_id: adv.caio, data_hora_inicio: iso(await em(dom, "20:00")) });
ok(agFora?.motivo === "indisponivel" && agFora.detalhe === "fora_expediente", "Fora da grade do advogado: recusado (mesmo motor da v15)");
for (const [extra, motivo, desc] of [
  [{ advogado_id: adv.karolina }, "advogado_fora_da_area", "Advogado que não atende a área"],
  [{ data_hora_inicio: "2030-01-10T10:00:00" }, "horario_invalido", "Horário sem fuso (a Edge converte o de Brasília)"],
  [{ data_hora_inicio: iso(Date.now() - 3_600_000) }, "horario_invalido", "Horário no passado"],
  [{ telefone: "556533334444" }, "telefone_invalido", "Telefone fora do padrão"],
  [{ link_reuniao: "javascript:alert(1)" }, "link_invalido", "Link que não é https"],
  [{ duracao_minutos: 5 }, "duracao_invalida", "Duração fora de 15–240 min"],
]) {
  ok((await agendarIa({ ...baseAg, telefone: "5565981110005", ...extra }))?.motivo === motivo, `${desc}: recusado (${motivo})`);
}
const agDif = await agendarIa({ ...baseAg, advogado_id: adv.fernanda, data_hora_inicio: iso(h1.slots[1].inicio) });
ok(agDif?.motivo === "advogado_diferente_do_responsavel" && agDif.advogado_id === adv.caio, "Lead já com responsável: reunião com outro advogado é recusada");
const agAna = await agendarIa({ ...baseAg, lead_id: null, telefone: telAna, nome: "Lead da Estagiária", data_hora_inicio: iso(hAna.slots[0].inicio) });
const fAna = (await db.query("SELECT advogado_id FROM fichas_clientes WHERE id = $1", [rAnaO.ficha_id])).rows[0];
ok(agAna?.ok === true && agAna.advogado_id === adv.fernanda && agAna.ficha_id === rAnaO.ficha_id && fAna.advogado_id === adv.ana,
  `Ficha da estagiária: reunião com a supervisora e a ficha continua da estagiária${agAna?.motivo ? " — " + agAna.motivo : ""}`);
// Google Calendar ligado para o advogado: a reunião entra na fila do worker (gatilho da v3).
await db.query("INSERT INTO agenda_google_contas (advogado_id, google_calendar_id, ativo) VALUES ($1, 'caio@agenda.teste', true) ON CONFLICT (advogado_id) DO UPDATE SET ativo = true", [adv.caio]);
const agG = await agendarIa({ ...baseAg, lead_id: null, telefone: "5565981110006", nome: "Lead Google", empresa: null, area_caso: "outro",
  data_hora_inicio: iso(h1.slots[1].inicio), duracao_minutos: 30, link_reuniao: "https://meet.google.com/abc-defg-hij" });
const gG = (await db.query("SELECT data_hora_fim - data_hora_inicio AS dur, link_reuniao FROM agenda_advogados WHERE id = $1", [agG?.agenda_id])).rows[0];
ok(agG?.ok === true && agG.google_calendar === "na_fila" && agG.tipo_caso === "outro" && agG.area === "tributario" && gG?.link_reuniao === "https://meet.google.com/abc-defg-hij",
  `Conta Google ativa: reunião na fila do Google Calendar; "Outro" usa a área padrão${agG?.motivo ? " — " + agG.motivo + " " + (agG.detalhe ?? "") : ""}`);
ok(gG && (gG.dur.minutes === 30 || /00:30:00/.test(String(gG.dur))), "Duração pedida pela IA (30 min) gravada");
await db.query("DELETE FROM agenda_google_contas WHERE advogado_id = $1", [adv.caio]);
// Aviso no WhatsApp: o worker recebe empresa e tipo de caso.
const idAviso = (await db.query("SELECT id FROM crm_notificacoes_reuniao WHERE agenda_id = $1", [ag1?.agenda_id])).rows[0]?.id;
const avisoAg = (await comoServico("SELECT * FROM crm_notificacoes_retirar(100)")).find((n) => n.id === idAviso);
ok(avisoAg?.empresa === "Empresa Agenda Ltda" && avisoAg.tipo_caso === "tributario_execucao_fiscal" && avisoAg.cliente_nome === "Lead Agenda IA"
  && avisoAg.cliente_telefone === "5565981110002" && avisoAg.agenda_ativa === true, "Worker do aviso recebe cliente, empresa e tipo de caso");
// v25 por cima da v24 reaplicada acima (seção 8q): reaplicar também confere que é idempotente.
const reV25 = await db.exec(fs.readFileSync(path.join(raizRepo, "04-banco-dados/migrations/20261211_v25_aviso_reuniao_ia_whatsapp.sql"), "utf8"))
  .then(() => null, (e) => e.message);
ok(reV25 === null, "v25 é reaplicável" + (reV25 ? " — " + reV25 : ""));
// v25: reunião da Cláudia = WhatsApp sem link, mesmo com o Caio preferindo Google Meet com link (seção 8k);
// o instante e o link gravados na agenda não mudam (a reunião do Google, com link, continua com ele).
const agIa = (await db.query("SELECT data_hora_inicio FROM agenda_advogados WHERE id = $1", [ag1?.agenda_id])).rows[0];
await db.query("UPDATE crm_notificacoes_reuniao SET proxima_tentativa_em = now() - interval '1 minute' WHERE id = $1", [idAviso]);
const avisoIa = (await comoServico("SELECT * FROM crm_notificacoes_retirar(100)")).find((n) => n.id === idAviso);
ok(avisoIa?.agendado_pela_ia === true && avisoIa.canal === "whatsapp" && avisoIa.local_ou_link === null && avisoIa.cliente_telefone === "5565981110002"
  && new Date(avisoIa.inicio).getTime() === new Date(agIa?.data_hora_inicio).getTime(),
  "v25: aviso da reunião da IA vem marcado, com telefone do cliente, canal WhatsApp e sem link, no mesmo instante da agenda");
const idAvisoG = (await db.query("SELECT id FROM crm_notificacoes_reuniao WHERE agenda_id = $1", [agG?.agenda_id])).rows[0]?.id;
await db.query("UPDATE crm_notificacoes_reuniao SET status_envio = 'pendente', proxima_tentativa_em = now() - interval '1 minute' WHERE id = $1", [idAvisoG]);
const avisoG = (await comoServico("SELECT * FROM crm_notificacoes_retirar(100)")).find((n) => n.id === idAvisoG);
const linkG = (await db.query("SELECT link_reuniao FROM agenda_advogados WHERE id = $1", [agG?.agenda_id])).rows[0]?.link_reuniao;
ok(avisoG?.agendado_pela_ia === true && avisoG.canal === "whatsapp" && avisoG.local_ou_link === null && linkG === "https://meet.google.com/abc-defg-hij",
  "v25: reunião da IA com link gravado (fila do Google) avisa WhatsApp sem link, e a agenda mantém o link");
ok(/permission denied/i.test((await como("caio", "SELECT * FROM crm_notificacoes_retirar(5)")).erro ?? ""), "v25: worker de avisos continua só da service_role");
// Quem lê os agendamentos da IA: a regra da ficha.
ok((await como("caio", "SELECT empresa FROM crm_outbound_agendamentos WHERE ficha_id = $1", [ag1?.ficha_id])).rows.length === 1
  && (await como("fernanda", "SELECT empresa FROM crm_outbound_agendamentos WHERE ficha_id = $1", [ag1?.ficha_id])).rows.length === 1, "Responsável e sócia leem o agendamento");
for (const quem of ["karolina", "mkt", "dev", "anon"]) {
  ok((await como(quem, "SELECT empresa FROM crm_outbound_agendamentos WHERE ficha_id = $1", [ag1?.ficha_id])).rows.length === 0, `${quem} não lê o agendamento da IA`);
}
ok((await como("caio", "INSERT INTO crm_outbound_agendamentos (agenda_id, ficha_id) VALUES ($1, $2)", [ag1?.agenda_id, ag1?.ficha_id])).erro !== null, "Ninguém grava agendamento da IA pela API");

console.log("\n9. Catálogo do banco");
const semRls = (await db.query("SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity")).rows;
ok(semRls.length === 0, `Todas as tabelas do public com RLS${semRls.length ? ": faltam " + semRls.map((r) => r.relname).join(", ") : ""}`);
const abertas = (await db.query("SELECT tablename, policyname FROM pg_policies WHERE schemaname IN ('public','storage') AND permissive = 'PERMISSIVE' AND (btrim(coalesce(qual,'')) = 'true' OR btrim(coalesce(with_check,'')) = 'true')")).rows;
ok(abertas.length === 0, `Nenhuma política USING (true)${abertas.length ? ": " + abertas.map((r) => r.tablename + "." + r.policyname).join(", ") : ""}`);
const semPath = (await db.query("SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) x WHERE x LIKE 'search_path=%')")).rows;
ok(semPath.length === 0, `Toda função SECURITY DEFINER fixa search_path${semPath.length ? ": faltam " + semPath.map((r) => r.proname).join(", ") : ""}`);
const anonExec = (await db.query("SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('anon', p.oid, 'EXECUTE')")).rows;
ok(anonExec.length === 0, `Nenhuma função SECURITY DEFINER executável pela anon (Advisor 0028)${anonExec.length ? ": " + anonExec.map((r) => r.proname).join(", ") : ""}`);
const gatilhoAuth = (await db.query("SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef AND p.prorettype = 'trigger'::regtype AND has_function_privilege('authenticated', p.oid, 'EXECUTE')")).rows;
ok(gatilhoAuth.length === 0, `Nenhuma função de gatilho SECURITY DEFINER exposta a authenticated (Advisor 0029)${gatilhoAuth.length ? ": " + gatilhoAuth.map((r) => r.proname).join(", ") : ""}`);
// Advisor 0029 restante = só a lista conhecida de RPCs e funções de autorização usadas pelo RLS.
const PERMITIDAS = new Set(["pode_acessar_ficha", "advogado_atual_id", "crm_cargo_atual", "crm_pode_acessar_ficha_id", "crm_pode_excluir",
  "crm_pode_acessar_objeto", "crm_titular_da_area", "crm_pode_acessar_atendimento", "crm_atendimento_assumir", "crm_atendimento_responder",
  "crm_atendimento_transferir", "crm_atendimento_devolver_bot", "crm_atendimento_encerrar", "crm_atendimento_etiquetas", "crm_indicadores",
  "crm_indicadores_funil", "crm_ficha_assumir", "dfu_assumir_atendimento", "crm_ficha_criar_manual",
  // v13: autorização de marketing (RLS) e as duas RPCs do painel; todas validam o chamador por dentro.
  "crm_marketing_ve_ficha", "crm_marketing_painel", "crm_conversoes_reprocessar",
  // v14/v15: métricas e segredos (sócio/marketing) e disponibilidade/avisos (validam o chamador por dentro).
  "crm_formularios_metricas", "crm_segredo_definir", "crm_segredo_status", "verificar_advogado_disponivel",
  "crm_status_disponibilidade", "crm_sugerir_horarios_alternativos", "crm_notificacao_reenviar",
  // v16: cadastro de lead pelo CRM (valida o chamador por dentro).
  "crm_adicionar_lead_advogado",
  // v18: jornada dos leads (filtra pelo cargo do JWT; sem relato nem CPF).
  "crm_rastreamento_leads", "crm_resumo_leads_advogados",
  // v20: Kanban (quadro comercial filtrado pelo cargo do JWT e RPCs que validam o chamador por dentro).
  "crm_kanban_comercial", "crm_kanban_mover_card", "crm_kanban_tarefa_criar", "crm_kanban_tarefa_atualizar",
  "crm_kanban_checklist_salvar", "crm_kanban_comentario_criar"]);
const authExec = (await db.query("SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('authenticated', p.oid, 'EXECUTE')")).rows.map((r) => r.proname);
const inesperadas = authExec.filter((n) => !PERMITIDAS.has(n));
ok(inesperadas.length === 0, `Funções SECURITY DEFINER para authenticated = só a lista aprovada (${authExec.length})${inesperadas.length ? ": inesperadas " + inesperadas.join(", ") : ""}`);

console.log(`\n${total - falhas}/${total} verificações de RLS passaram.`);
process.exit(falhas ? 1 : 0);
