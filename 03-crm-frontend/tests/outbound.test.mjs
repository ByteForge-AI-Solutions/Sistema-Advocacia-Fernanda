// Prospecção Outbound (v22 + catálogo, envio individual e histórico v23): regras puras e leitor de .xlsx. Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/outbound.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  acoesPermitidas,
  chaveExtra,
  comJanelaPadrao,
  decodificarTexto,
  descreverDias,
  descreverJanela,
  detectarColunas,
  dividirEmLotes,
  formatarTaxa,
  FUSO_OUTBOUND,
  JANELA_PADRAO_OUTBOUND,
  lerCsv,
  mensagemErro,
  montarMapeamento,
  normalizarTelefoneE164,
  podeUsarOutbound,
  prepararLeads,
  somarResultados,
  validarNovaCampanha,
  TIPOS_CASO_OUTBOUND,
  TIPO_CASO_INFO,
  aplicarTiposCaso,
  injetarTipoCaso,
} from "../src/lib/outbound-regras.ts";
import { queryHorarios } from "../src/lib/outbound-agenda-servidor.ts";
import { ErroPlanilha, indiceColuna, lerXlsx } from "../src/lib/xlsx-leitor.ts";
import {
  detectarColunasVariaveis,
  exigenciasDaCampanha,
  lerMapeamentoCampanha,
  normalizarCatalogo,
  previaTemplate,
  primeiroNomeDe,
  resumirHistoricoMotor,
  tituloTemplate,
  validarEnvioTemplate,
  variaveisPadraoDoTemplate,
} from "../src/lib/outbound-regras.ts";
import { contemDocumentoPessoal } from "../src/lib/documento-regras.ts";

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
  const base = { nome: "Teste", template_nome: "prospeccao_v1", template_idioma: "pt_BR", variaveis_mapeamento: [], limite_diario: 250, lote_por_minuto: 15, tipo_caso: "tributario_execucao_fiscal", ...JANELA_PADRAO_OUTBOUND };
  assert.deepEqual(validarNovaCampanha(base), {});
  const e = validarNovaCampanha({ ...base, nome: "", template_nome: "Prospecção V1", template_idioma: "pt-br", limite_diario: 0, lote_por_minuto: 121 });
  assert.deepEqual(Object.keys(e).sort(), ["limite_diario", "lote_por_minuto", "nome", "template_idioma", "template_nome"]);
});

test("v24 tipo de caso: obrigatório na campanha, vai em cada lead (dados_extras) e vira selo", () => {
  const base = { nome: "T", template_nome: "prospeccao_v1", template_idioma: "pt_BR", variaveis_mapeamento: [], limite_diario: 250, lote_por_minuto: 15, tipo_caso: "trabalhista", ...JANELA_PADRAO_OUTBOUND };
  assert.deepEqual(validarNovaCampanha(base), {});
  assert.ok(validarNovaCampanha({ ...base, tipo_caso: "" }).tipo_caso);
  assert.ok(validarNovaCampanha({ ...base, tipo_caso: "penal" }).tipo_caso);
  // Mesma lista do CHECK da v24 e da Edge receber-lead-outbound; área sempre canônica (ou null em "outro").
  assert.deepEqual([...TIPOS_CASO_OUTBOUND], ["tributario_execucao_fiscal", "trabalhista", "civel", "previdenciario", "empresarial", "cartorario_reurb", "outro"]);
  const AREAS = ["trabalhista", "empresarial", "civil", "cartorario_reurb", "previdenciario", "tributario"];
  for (const t of TIPOS_CASO_OUTBOUND) assert.ok(TIPO_CASO_INFO[t].area === null ? t === "outro" : AREAS.includes(TIPO_CASO_INFO[t].area), t);
  assert.equal(TIPO_CASO_INFO.civel.area, "civil");

  const leads = [
    { nome: "A", telefone: "5565999990001", dados_extras: { cidade: "Cuiabá", tipo_caso: "forjado", area_juridica: "civil" } },
    { nome: "B", telefone: "5565999990002" },
    "lixo",
  ];
  const r = injetarTipoCaso(leads, "tributario_execucao_fiscal");
  assert.deepEqual(r[0].dados_extras, { cidade: "Cuiabá", tipo_caso: "tributario_execucao_fiscal", area_juridica: "tributario" }, "o da campanha vence o da planilha");
  assert.deepEqual(r[1].dados_extras, { tipo_caso: "tributario_execucao_fiscal", area_juridica: "tributario" });
  assert.equal(r[2], "lixo", "item inválido segue como veio (o Motor conta em invalidos)");
  assert.equal(leads[1].dados_extras, undefined, "não altera o original");
  assert.deepEqual(injetarTipoCaso([{ dados_extras: { area_juridica: "civil" } }], "outro")[0].dados_extras, { tipo_caso: "outro" }, "outro: área padrão do webhook");
  assert.equal(injetarTipoCaso(leads, null), leads, "campanha sem tipo (anterior à v24): nada muda");

  const camp = aplicarTiposCaso([{ id: "c1" }, { id: "c2" }, { id: "c3" }], new Map([["c1", "civel"], ["c2", "invalido"]]));
  assert.deepEqual(camp.map((c) => c.tipo_caso), ["civel", null, null]);
});

test("v24 agenda da IA: a rota só repassa os parâmetros conhecidos", () => {
  const q = new URLSearchParams("area_caso=trabalhista&telefone=5565999991234&dias=3&apikey=roubada&select=*&duracao_minutos=30");
  assert.equal(queryHorarios(q), "area_caso=trabalhista&telefone=5565999991234&dias=3&duracao_minutos=30");
  assert.equal(queryHorarios(new URLSearchParams(`area_caso=${"x".repeat(65)}`)), "", "valor gigante não segue");
});

test("janela de disparo: 07:00–22:00 no horário de Brasília (America/Sao_Paulo), 7 dias no padrão ISO do Motor (1 = segunda, 7 = domingo)", () => {
  assert.equal(FUSO_OUTBOUND, "America/Sao_Paulo");
  assert.deepEqual({ ...JANELA_PADRAO_OUTBOUND }, { horario_inicio: "07:00", horario_fim: "22:00", dias_semana: [1, 2, 3, 4, 5, 6, 7] });
  // Fallback da rota: o que faltar recebe o padrão do escritório; o que veio fica.
  assert.deepEqual(comJanelaPadrao({ nome: "X" }), { nome: "X", horario_inicio: "07:00", horario_fim: "22:00", dias_semana: [1, 2, 3, 4, 5, 6, 7] });
  assert.deepEqual(comJanelaPadrao({ horario_inicio: "09:00", dias_semana: [6, 7] }), { horario_inicio: "09:00", horario_fim: "22:00", dias_semana: [6, 7] });
  const base = { nome: "T", template_nome: "prospeccao_v1", template_idioma: "pt_BR", variaveis_mapeamento: [], limite_diario: 250, lote_por_minuto: 15, tipo_caso: "tributario_execucao_fiscal", ...JANELA_PADRAO_OUTBOUND };
  assert.deepEqual(validarNovaCampanha(base), {});
  assert.ok(validarNovaCampanha({ ...base, dias_semana: [0, 1] }).dias_semana, "0 (domingo do Date#getDay) não é aceito pelo Motor");
  assert.ok(validarNovaCampanha({ ...base, dias_semana: [] }).dias_semana);
  assert.ok(validarNovaCampanha({ ...base, dias_semana: [1, 1] }).dias_semana);
  assert.ok(validarNovaCampanha({ ...base, horario_inicio: "22:00", horario_fim: "07:00" }).horario_fim, "início antes do término");
  assert.ok(validarNovaCampanha({ ...base, horario_fim: "24:00" }).horario_fim);
  assert.equal(descreverDias([7, 6, 5, 4, 3, 2, 1]), "todos os dias");
  assert.equal(descreverDias([1, 2, 3, 4, 5]), "segunda a sexta");
  assert.equal(descreverDias([1, 3, 6]), "Seg, Qua e Sáb");
  assert.equal(descreverJanela({ horario_inicio: "07:00:00", horario_fim: "22:00:00", dias_semana: [1, 2, 3, 4, 5, 6, 7] }), "Todos os dias · 07:00–22:00");
  assert.equal(descreverJanela({ horario_inicio: "08:30:00", horario_fim: "18:00:00", dias_semana: [1, 2, 3, 4, 5] }), "Segunda a sexta · 08:30–18:00");
  assert.equal(descreverJanela({}), "");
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

// ------------------------------------------------------------------ v23
// Igual ao CATALOGO_TEMPLATES do Motor (_shared/catalogo-templates.ts).
const NOME = { posicao: 1, nome: "nome", descricao: "Primeiro nome do contato", campo_lead: "primeiro_nome" };
const v = (posicao, nome, descricao) => ({ posicao, nome, descricao, campo_lead: null });
const CATALOGO_MOTOR = { templates: [
  { nome: "execucao_fiscal_contato_v8", categoria: "MARKETING", idioma: "pt_BR", uso: "primeiro_contato", descricao: "Primeiro contato ativo.", cadencia: null,
    variaveis: [{ posicao: 1, nome: "empresa", descricao: "Razão social / nome da empresa", campo_lead: "empresa" }] },
  { nome: "tributario_followup_24h_v2", categoria: "MARKETING", idioma: "pt_BR", uso: "cadencia", descricao: "Follow-up 24h sem resposta.", cadencia: { etapa: 1, horas_apos_contato: 24 }, variaveis: [NOME] },
  { nome: "tributario_followup_48h_v2", categoria: "MARKETING", idioma: "pt_BR", uso: "cadencia", descricao: "Follow-up 48h sem resposta.", cadencia: { etapa: 2, horas_apos_contato: 48 }, variaveis: [NOME] },
  { nome: "tributario_followup_72h_v2", categoria: "MARKETING", idioma: "pt_BR", uso: "cadencia", descricao: "Follow-up 72h convidando para reunião.", cadencia: { etapa: 3, horas_apos_contato: 72 }, variaveis: [NOME] },
  { nome: "tributario_encerramento_v2", categoria: "MARKETING", idioma: "pt_BR", uso: "cadencia", descricao: "Encerramento cordial após 96h sem retorno.", cadencia: { etapa: 4, horas_apos_contato: 96 }, variaveis: [NOME] },
  { nome: "tributario_confirmacao_reuniao_v2", categoria: "UTILITY", idioma: "pt_BR", uso: "reuniao", descricao: "Confirmação de reunião agendada.", cadencia: null,
    variaveis: [NOME, v(2, "advogado", "Nome do advogado responsável"), v(3, "data", "Data da reunião (ex.: 12/12/2026)"), v(4, "horario", "Horário da reunião (ex.: 14h30)"), v(5, "link", "Link da videochamada")] },
  { nome: "tributario_lembrete_24h_v2", categoria: "UTILITY", idioma: "pt_BR", uso: "reuniao", descricao: "Lembrete 24h antes da reunião.", cadencia: null,
    variaveis: [NOME, v(2, "advogado", "Nome do advogado responsável"), v(3, "horario", "Horário da reunião")] },
  { nome: "tributario_lembrete_1h_v2", categoria: "UTILITY", idioma: "pt_BR", uso: "reuniao", descricao: "Lembrete 1h antes da reunião.", cadencia: null,
    variaveis: [NOME, v(2, "advogado", "Nome do advogado responsável"), v(3, "horario", "Horário da reunião"), v(4, "link", "Link da videochamada")] },
  { nome: "tributario_reagendamento_v2", categoria: "MARKETING", idioma: "pt_BR", uso: "reuniao", descricao: "Reagendamento após ausência na reunião.", cadencia: null, variaveis: [NOME] },
] };
const catalogo = normalizarCatalogo(CATALOGO_MOTOR);
const confirmacao = catalogo.find((x) => x.nome === "tributario_confirmacao_reuniao_v2");

test("v23 catálogo: os 9 templates do Motor, em ordem de uso, com categoria e variáveis {{1}}..{{5}}", () => {
  assert.equal(catalogo.length, 9);
  assert.deepEqual(catalogo.map((x) => x.uso), ["primeiro_contato", "cadencia", "cadencia", "cadencia", "cadencia", "reuniao", "reuniao", "reuniao", "reuniao"]);
  assert.deepEqual(catalogo.slice(1, 5).map((x) => x.cadencia.etapa), [1, 2, 3, 4]);
  assert.deepEqual(confirmacao.variaveis.map((x) => x.posicao), [1, 2, 3, 4, 5]);
  assert.equal(tituloTemplate(confirmacao), "Confirmação de reunião");
  assert.ok(catalogo.every((x) => tituloTemplate(x) !== x.nome), "todo template tem rótulo amigável");
  assert.equal(catalogo.filter((x) => x.categoria === "UTILITY").length, 3);
});

test("v23 catálogo: item fora do formato sai; resposta inesperada vira lista vazia", () => {
  const r = normalizarCatalogo({ templates: [
    { nome: "Nome Errado", categoria: "MARKETING", variaveis: [] },
    { nome: "ok_1", categoria: "PROMO", variaveis: [] },
    { nome: "ok_2", categoria: "UTILITY", variaveis: [{ posicao: 2, nome: "data" }] }, // buraco em {{1}}
    { nome: "ok_3", categoria: "UTILITY", uso: "xyz", variaveis: [{ posicao: 1, nome: "data" }] },
    { nome: "ok_3", categoria: "UTILITY", variaveis: [] },
  ] });
  assert.deepEqual(r.map((x) => x.nome), ["ok_3"]);
  assert.equal(r[0].uso, "reuniao");
  assert.deepEqual(normalizarCatalogo(null), []);
  assert.deepEqual(normalizarCatalogo({ templates: "x" }), []);
});

test("v23 campanha: variáveis sugeridas seguem o template e batem com a quantidade exigida pelo Motor", () => {
  const vars = variaveisPadraoDoTemplate(confirmacao);
  assert.deepEqual(vars.map((x) => x.tipo), ["primeiro_nome", "fixo", "extra", "extra", "fixo"]);
  const m = montarMapeamento([vars[0], { tipo: "fixo", valor: "Dra. Fernanda" }, vars[2], vars[3], { tipo: "fixo", valor: "https://meet.exemplo.com/x" }]);
  assert.ok(m.ok);
  assert.deepEqual(m.mapeamento, ["primeiro_nome", "fixo:Dra. Fernanda", "extras.data", "extras.horario", "fixo:https://meet.exemplo.com/x"]);
  const base = { nome: "Reuniões", template_nome: confirmacao.nome, template_idioma: "pt_BR", variaveis_mapeamento: m.mapeamento, limite_diario: 10, lote_por_minuto: 5, tipo_caso: "civel", ...JANELA_PADRAO_OUTBOUND };
  assert.deepEqual(validarNovaCampanha(base, confirmacao), {});
  assert.ok(validarNovaCampanha({ ...base, variaveis_mapeamento: ["primeiro_nome"] }, confirmacao).variaveis_mapeamento);
  assert.ok(validarNovaCampanha({ ...base, template_nome: "" }, null).template_nome, "sem template do catálogo não cria");
});

test("v23 importação: colunas exigidas exatamente pelas variáveis do template; linha sem valor fica de fora", () => {
  const campanha = { template_nome: confirmacao.nome, variaveis_mapeamento: ["primeiro_nome", "fixo:Dra. Fernanda", "extras.data", { campo: "extras.horario", padrao: "a combinar" }, "empresa"] };
  assert.deepEqual(lerMapeamentoCampanha(campanha.variaveis_mapeamento).map((x) => x.fonte), ["primeiro_nome", "fixo", "extra", "extra", "empresa"]);
  const exig = exigenciasDaCampanha(campanha, catalogo);
  assert.deepEqual(exig.campos, [{ campo: "nome", variaveis: [1], obrigatorio: true }, { campo: "empresa", variaveis: [5], obrigatorio: true }]);
  assert.deepEqual(exig.extras.map((x) => [x.chave, x.rotulo, x.obrigatorio]), [["data", "Data da reunião", true], ["horario", "Horário", false]]);
  const tabela = [
    ["Nome", "Celular", "Empresa", "Data reunião", "Horário", "CPF"],
    ["Maria Souza", "(65) 99999-1234", "Empresa A", "12/12/2026", "14h", "52998224725"],
    ["João Lima", "(65) 98888-1234", "Empresa B", "", "", ""],
    ["Ana Reis", "(65) 97777-1234", "", "13/12/2026", "", ""],
  ];
  const colunas = detectarColunasVariaveis(tabela[0], exig);
  assert.deepEqual(colunas, { data: 3, horario: 4 });
  const p = prepararLeads(tabela, detectarColunas(tabela[0]), false, { exigencias: exig, colunasVariaveis: colunas });
  assert.equal(p.leads.length, 1);
  assert.deepEqual(p.leads[0].dados_extras, { data: "12/12/2026", horario: "14h" }, "a coluna vai com a chave exata do template");
  assert.match(p.linhas[1].problema, /sem data da reunião \(\{\{3\}\}\)/);
  assert.match(p.linhas[2].problema, /sem empresa \(\{\{5\}\}\)/);
  const semColuna = prepararLeads(tabela, detectarColunas(tabela[0]), false, { exigencias: exig, colunasVariaveis: { data: null } });
  assert.match(semColuna.linhas[0].problema, /coluna de \{\{3\}\} não escolhida/);
  const cpfComoVariavel = prepararLeads(tabela, detectarColunas(tabela[0]), false, { exigencias: exig, colunasVariaveis: { data: 5 } });
  assert.equal(cpfComoVariavel.leads.length, 0, "coluna de documento nunca vira variável (LGPD)");
  // Sem exigências (campanha antiga), o comportamento da v22 continua.
  assert.equal(prepararLeads(tabela, detectarColunas(tabela[0]), false).leads.length, 3);
});

test("v23 envio individual: corpo estrito, telefone E.164, variáveis do template, sem CPF/CNPJ", () => {
  const ok = validarEnvioTemplate(
    { template: confirmacao.nome, telefone: "(65) 99999-1234", variaveis: { advogado: " Dra.  Fernanda ", data: "12/12/2026", horario: "14h30", link: "https://meet.exemplo.com/abc", nome: "" } },
    { template: confirmacao, contemDocumento: contemDocumentoPessoal, leadEncontrado: true },
  );
  assert.ok(ok.ok);
  assert.deepEqual(ok.envio, { template: confirmacao.nome, telefone: "5565999991234",
    variaveis: { advogado: "Dra. Fernanda", data: "12/12/2026", horario: "14h30", link: "https://meet.exemplo.com/abc" } });
  const semLead = validarEnvioTemplate({ template: confirmacao.nome, telefone: "65999991234", variaveis: { advogado: "x", data: "x", horario: "x", link: "https://a.b" } }, { template: confirmacao });
  assert.ok(!semLead.ok && semLead.erros.var_nome, "número fora de campanha: o nome é obrigatório");
  const ruins = [
    [{ template: confirmacao.nome, telefone: "65999991234", lead_id: "x" }, "template"],
    [{ template: "Nome Ruim", telefone: "65999991234" }, "template"],
    [{ template: confirmacao.nome, telefone: "6533334444" }, "telefone"],
    [{ template: confirmacao.nome, telefone: "65999991234", variaveis: { "x-y": "1" } }, "variaveis"],
    [{ template: confirmacao.nome, telefone: "65999991234", variaveis: { data: 5 } }, "var_data"],
    [{ template: confirmacao.nome, telefone: "65999991234", variaveis: { advogado: "CPF 529.982.247-25" } }, "var_advogado"],
    [{ template: confirmacao.nome, telefone: "65999991234", variaveis: { link: "javascript:alert(1)" } }, "var_link"],
    [{ template: confirmacao.nome, telefone: "65999991234", variaveis: { data: "x".repeat(1025) } }, "var_data"],
  ];
  for (const [corpo, campo] of ruins) {
    const r = validarEnvioTemplate(corpo, { contemDocumento: contemDocumentoPessoal });
    assert.ok(!r.ok && r.erros[campo], `${JSON.stringify(corpo).slice(0, 80)} → ${campo}`);
  }
  const outro = validarEnvioTemplate({ template: confirmacao.nome, telefone: "65999991234", variaveis: { empresa: "X" } }, { template: confirmacao });
  assert.ok(!outro.ok && /não tem a variável/.test(outro.erros.variaveis), "variável de outro template é recusada");
});

test("v23 prévia: valores, campos do lead e pendências; com o corpo aprovado troca {{n}}", () => {
  const p = previaTemplate(confirmacao, { advogado: "Dra. Fernanda", data: "12/12" }, { nome: primeiroNomeDe("Maria Souza") });
  assert.equal(p.exata, false);
  assert.deepEqual(p.linhas.map((l) => [l.valor, l.pendente]), [["Maria", false], ["Dra. Fernanda", false], ["12/12", false], ["(preencher)", true], ["(preencher)", true]]);
  const comCorpo = { ...confirmacao, corpo: "Olá {{1}}, sua reunião com {{2}} é em {{3}} às {{4}}: {{5}}" };
  assert.equal(previaTemplate(comCorpo, { advogado: "Dra. F", data: "12/12", horario: "14h", link: "https://m" }, { nome: "Maria" }).texto,
    "Olá Maria, sua reunião com Dra. F é em 12/12 às 14h: https://m");
});

test("v23 histórico do Motor: só o que a tela usa (sem dados_extras, wamid nem ids internos)", () => {
  const h = resumirHistoricoMotor({
    lead: { id: "4f8b2c1a-9d3e-4a5b-8c7d-6e5f4a3b2c1d", organizacao_id: "org", nome: "Maria Souza", telefone_e164: "5565999991234", empresa: "Empresa A",
      segmento: null, status: "respondido", dados_extras: { cpf: "52998224725" }, wamid: "wamid.X", campanha_nome: "C", campanha_template_nome: "execucao_fiscal_contato_v8" },
    atendimento: { ia_pausada: true, ia_pausada_motivo: "encaminhado_crm", resumo_qualificacao: "Dívida PGFN", enviado_crm: true },
    cadencia: { etapa: 1, ultimo_envio_em: null, encerrada_motivo: "resposta", proximo_template: null },
    mensagens: [
      { id: "m1", direcao: "saida", autor: "campanha", template_nome: "execucao_fiscal_contato_v8", conteudo: "[Template]", wamid: "wamid.Y", lida: true, created_at: "2026-12-09T12:00:00Z" },
      { id: "m2", direcao: "entrada", autor: "lead", template_nome: null, conteudo: "Olá", wamid: null, lida: true, created_at: "2026-12-09T12:05:00Z" },
      { id: "m3", direcao: "x", conteudo: "inválida" },
    ],
  });
  const s = JSON.stringify(h);
  assert.ok(!/52998224725|wamid|organizacao|dados_extras|telefone_e164/.test(s), s);
  assert.equal(h.mensagens.length, 2);
  assert.equal(h.atendimento.resumo_qualificacao, "Dívida PGFN");
  assert.equal(resumirHistoricoMotor({ erro: {} }), null);
});

test("v23 erros: variáveis ausentes, opt-out, Não contatar e Motor sem as rotas novas", () => {
  assert.equal(mensagemErro(422, { erro: { codigo: "variaveis_ausentes", faltando: ["data", "horario"] } }), "Preencha: Data da reunião, Horário.");
  assert.match(mensagemErro(409, { erro: { codigo: "lead_optout" } }), /opt-out/);
  assert.match(mensagemErro(409, { erro: { codigo: "nao_contatar" } }), /Não contatar/);
  assert.match(mensagemErro(404, { erro: { codigo: "rota_nao_encontrada" } }), /Atualize o Motor/);
});
