// Prospecção Outbound (v22): regras puras da tela e leitor de .xlsx. Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/outbound.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  acoesPermitidas,
  chaveExtra,
  decodificarTexto,
  detectarColunas,
  dividirEmLotes,
  formatarTaxa,
  lerCsv,
  mensagemErro,
  montarMapeamento,
  normalizarTelefoneE164,
  podeUsarOutbound,
  prepararLeads,
  somarResultados,
  validarNovaCampanha,
} from "../src/lib/outbound-regras.ts";
import { ErroPlanilha, indiceColuna, lerXlsx } from "../src/lib/xlsx-leitor.ts";

test("telefone: mesmas regras do higienizarTelefoneBR do Motor (55 + DDD + 9 dígitos)", () => {
  const ok = (e, esperado) => assert.deepEqual(normalizarTelefoneE164(e), { ok: true, telefone: esperado }, String(e));
  ok("(65) 99999-1234", "5565999991234");
  ok("65 9999-1234", "5565999991234"); // celular antigo sem o nono dígito
  ok("+55 65 99999-1234", "5565999991234");
  ok("0055 65 99999-1234", "5565999991234");
  ok("065 99999-1234", "5565999991234");
  ok("0 21 65 99999-1234", "5565999991234"); // 0 + operadora + DDD
  ok(5565999991234, "5565999991234");
  ok("5565999991234", "5565999991234");
  const falha = (e, motivo) => assert.deepEqual(normalizarTelefoneE164(e), { ok: false, motivo }, String(e));
  falha("", "vazio");
  falha(null, "vazio");
  falha("(65) 3333-4444", "telefone_fixo");
  falha("(20) 99999-1234", "ddd_invalido");
  falha("+1 415 555 2671", "pais_nao_suportado");
  falha("123", "tamanho_invalido");
  falha("(65) 89999-1234", "formato_invalido");
});

test("CSV: separador ; (Excel BR), aspas, quebra de linha em aspas, BOM e linhas vazias", () => {
  const t = lerCsv('﻿Nome;Telefone;Obs\r\n"Silva; Maria";(65) 99999-1234;"linha 1\nlinha 2"\r\n;;\r\n"Ana ""Bia""";65988887777;\r\n');
  assert.deepEqual(t, [["Nome", "Telefone", "Obs"], ["Silva; Maria", "(65) 99999-1234", "linha 1\nlinha 2"], ['Ana "Bia"', "65988887777", ""]]);
  assert.deepEqual(lerCsv("a,b\n1,2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(lerCsv("a\tb\n1\t2\n"), [["a", "b"], ["1", "2"]]);
  assert.throws(() => lerCsv("a\n1\n2\n3", 2), /passa de 1 linhas/);
});

test("CSV: decodifica UTF-8 e cai para Windows-1252 (CSV salvo pelo Excel)", () => {
  assert.equal(decodificarTexto(new TextEncoder().encode("﻿João")), "João");
  assert.equal(decodificarTexto(Uint8Array.from([0x4a, 0x6f, 0xe3, 0x6f])), "João"); // "João" em cp1252
});

test("colunas: detecta pelo cabeçalho (com acento e variações) e gera chaves de extras", () => {
  assert.deepEqual(detectarColunas(["Razão Social", "Nome do responsável", "WhatsApp", "Setor", "Cidade"]), { telefone: 2, empresa: 0, segmento: 3, nome: 1 });
  assert.deepEqual(detectarColunas(["Cliente", "Celular"]), { telefone: 1, empresa: null, segmento: null, nome: 0 });
  assert.equal(chaveExtra("Cidade / UF"), "cidade_uf");
  assert.equal(chaveExtra("  Valor da dívida (R$) "), "valor_da_divida_r");
  assert.equal(chaveExtra("###"), "coluna");
});

test("leads: E.164, nome (ou empresa), duplicados e inválidos fora; extras sem CPF/CNPJ", () => {
  const tabela = [
    ["Nome", "Telefone", "Empresa", "Cidade", "CPF", "Cidade"],
    ["Maria", "(65) 99999-1234", "ACME", "Cuiabá", "52998224725", "x"],
    ["", "65 98888-7777", "Só Empresa", "", "", ""],
    ["João", "65 99999-1234", "", "", "", ""], // mesmo telefone da Maria
    ["Fixo", "(65) 3333-4444", "", "", "", ""],
    ["", "65977776666", "", "", "", ""], // sem nome e sem empresa
  ];
  const p = prepararLeads(tabela, { nome: 0, telefone: 1, empresa: 2, segmento: null }, true);
  assert.equal(p.leads.length, 2);
  assert.deepEqual(p.leads[0], { nome: "Maria", telefone: "5565999991234", empresa: "ACME", dados_extras: { cidade: "Cuiabá", cidade_2: "x" } });
  assert.deepEqual(p.leads[1], { nome: "Só Empresa", telefone: "5565988887777", empresa: "Só Empresa" });
  assert.equal(p.duplicados, 1);
  assert.equal(p.invalidos, 2);
  assert.deepEqual(p.colunasSensiveis, ["CPF"]);
  assert.ok(!JSON.stringify(p.leads).includes("52998224725"), "CPF não sai do navegador");
  assert.deepEqual(p.linhas.map((l) => l.problema), [null, null, "duplicado na planilha", "telefone fixo (sem WhatsApp)", "sem nome"]);
  assert.equal(p.linhas[3].linha, 5, "número da linha na planilha (cabeçalho = 1)");
  const sem = prepararLeads(tabela, { nome: 0, telefone: 1, empresa: 2, segmento: null }, false);
  assert.equal(sem.leads[0].dados_extras, undefined);
});

test("lotes: até 1.000 leads e até o limite de bytes; resultados somados com índice absoluto", () => {
  const leads = Array.from({ length: 2500 }, (_, i) => ({ nome: `L${i}`, telefone: "5565999991234" }));
  assert.deepEqual(dividirEmLotes(leads).map((l) => l.length), [1000, 1000, 500]);
  assert.deepEqual(dividirEmLotes(leads.slice(0, 10), 1000, 150).map((l) => l.length), [3, 3, 3, 1]);
  const r = (importados, indice) => ({ recebidos: 10, importados, ignorados: 10 - importados,
    detalhes_ignorados: { duplicados: 10 - importados - 1, optout: 0, invalidos: 1 }, invalidos: [{ indice, motivo: "telefone ddd_invalido" }] });
  const s = somarResultados([{ inicio: 0, r: r(8, 2) }, { inicio: 1000, r: r(9, 5) }]);
  assert.equal(s.importados, 17);
  assert.equal(s.detalhes_ignorados.invalidos, 2);
  assert.deepEqual(s.invalidos.map((x) => x.indice), [2, 1005]);
});

test("variáveis do template → variaveis_mapeamento do Motor", () => {
  assert.deepEqual(montarMapeamento([{ tipo: "primeiro_nome", valor: "" }, { tipo: "extra", valor: "cidade" }, { tipo: "fixo", valor: "Dr. Caio" }]),
    { ok: true, mapeamento: ["primeiro_nome", "extras.cidade", "fixo:Dr. Caio"] });
  assert.equal(montarMapeamento([{ tipo: "extra", valor: "cidade uf" }]).ok, false);
  assert.equal(montarMapeamento([{ tipo: "fixo", valor: " " }]).ok, false);
  assert.deepEqual(montarMapeamento([]), { ok: true, mapeamento: [] });
});

test("campanha: mesmas regras do novaCampanhaSchema do Motor", () => {
  const base = { nome: "Teste", template_nome: "prospeccao_v1", template_idioma: "pt_BR", variaveis_mapeamento: [], limite_diario: 250, lote_por_minuto: 15 };
  assert.deepEqual(validarNovaCampanha(base), {});
  const e = validarNovaCampanha({ ...base, nome: "", template_nome: "Prospecção V1", template_idioma: "pt-br", limite_diario: 0, lote_por_minuto: 121 });
  assert.deepEqual(Object.keys(e).sort(), ["limite_diario", "lote_por_minuto", "nome", "template_idioma", "template_nome"]);
});

test("acesso, status e mensagens de erro", () => {
  assert.ok(podeUsarOutbound("socio") && podeUsarOutbound("advogado"));
  for (const c of ["estagiario", "desenvolvedor", "marketing_digital", null]) assert.equal(podeUsarOutbound(c), false);
  assert.deepEqual(acoesPermitidas("rascunho"), ["iniciar", "concluir"]);
  assert.deepEqual(acoesPermitidas("ativa"), ["pausar", "concluir"]);
  assert.deepEqual(acoesPermitidas("concluida"), []);
  assert.equal(formatarTaxa(0.1234).replace(/\s/g, " "), "12,3%");
  assert.match(mensagemErro(409, { erro: { codigo: "whatsapp_nao_configurado", mensagem: "x" } }), /não está configurado/);
  assert.match(mensagemErro(422, { erro: { codigo: "validacao", mensagem: "Dados inválidos", detalhes: [{ caminho: "template_nome", mensagem: "inválido" }] } }), /template_nome: inválido/);
  assert.match(mensagemErro(500, null), /HTTP 500/);
});

// ---------- .xlsx: monta um ZIP real (deflate) como o Excel grava ----------
function zip(arquivos) {
  const locais = [];
  const central = [];
  let offset = 0;
  for (const [nome, conteudo] of Object.entries(arquivos)) {
    const n = Buffer.from(nome);
    const dados = deflateRawSync(Buffer.from(conteudo));
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(dados.length, 18); h.writeUInt32LE(Buffer.byteLength(conteudo), 22); h.writeUInt16LE(n.length, 26);
    locais.push(h, n, dados);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(dados.length, 20); c.writeUInt32LE(Buffer.byteLength(conteudo), 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += h.length + n.length + dados.length;
  }
  const cd = Buffer.concat(central);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(central.length / 2, 8); fim.writeUInt16LE(central.length / 2, 10);
  fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(offset, 16);
  const b = Buffer.concat([...locais, cd, fim]);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

const WORKBOOK = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Leads" sheetId="1" r:id="rId3"/><sheet name="Outra" sheetId="2" r:id="rId1"/></sheets></workbook>`;
const RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/><Relationship Target="worksheets/sheet2.xml" Id="rId3" Type="x"/></Relationships>`;
const SST = `<sst xmlns="x" count="4"><si><t>Nome</t></si><si><t>Telefone</t></si><si><r><t>Maria </t></r><r><rPr><b/></rPr><t>&amp; Filhos</t></r><rPh><t>マリア</t></rPh></si><si/></sst>`;
const ABA = `<worksheet xmlns="x"><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Cidade</t></is></c></row>
  <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>5.565999991234E12</v></c><c r="D2" t="str"><f>A1</f><v>calc &lt;ok&gt;</v></c></row>
  <row r="3"/>
  <row r="4"><c r="B4" s="1"><v>65988887777</v></c><c r="A4" t="b"><v>1</v></c></row>
</sheetData></worksheet>`;

test("xlsx: 1ª aba pela ordem do workbook, strings compartilhadas, rich text, inline, número E+12, fórmula em cache", async () => {
  const buf = zip({ "[Content_Types].xml": "<Types/>", "xl/workbook.xml": WORKBOOK, "xl/_rels/workbook.xml.rels": RELS,
    "xl/sharedStrings.xml": SST, "xl/worksheets/sheet1.xml": "<worksheet><sheetData><row><c t=\"inlineStr\"><is><t>errada</t></is></c></row></sheetData></worksheet>",
    "xl/worksheets/sheet2.xml": ABA });
  const t = await lerXlsx(buf, 100);
  assert.deepEqual(t, [["Nome", "Telefone", "Cidade"], ["Maria & Filhos", "5565999991234", "", "calc <ok>"], ["VERDADEIRO", "65988887777"]]);
  assert.equal(normalizarTelefoneE164(t[1][1]).ok, true);
});

test("xlsx: arquivo inválido, limite de linhas e zip bomb", async () => {
  await assert.rejects(lerXlsx(new TextEncoder().encode("nome;telefone").buffer, 10), ErroPlanilha);
  const muitas = `<worksheet><sheetData>${Array.from({ length: 5 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join("")}</sheetData></worksheet>`;
  await assert.rejects(lerXlsx(zip({ "xl/workbook.xml": "<workbook><sheets><sheet/></sheets></workbook>", "xl/worksheets/sheet1.xml": muitas }), 3), /passa de 2 linhas/);
  const bomba = zip({ "xl/workbook.xml": "<workbook/>", "xl/worksheets/sheet1.xml": "<worksheet>" + " ".repeat(90 * 1024 * 1024) + "</worksheet>" });
  assert.ok(bomba.byteLength < 1024 * 1024, "comprimido é pequeno");
  await assert.rejects(lerXlsx(bomba, 10), /grande demais/);
  assert.equal(indiceColuna("A1"), 0);
  assert.equal(indiceColuna("AB12"), 27);
});
