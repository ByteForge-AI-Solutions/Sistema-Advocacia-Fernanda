/**
 * Leitor mínimo de .xlsx (Office Open XML), sem dependências: só a 1ª aba, como texto.
 *
 * Por que não uma biblioteca: o pacote `xlsx` do npm está sem correções de segurança e as alternativas
 * trazem várias dependências transitivas para um uso pequeno (importar nome/telefone). O arquivo é um
 * ZIP; o navegador já descompacta (DecompressionStream "deflate-raw") e o XML da planilha é regular.
 *
 * Proteções: tamanho descompactado limitado (zip bomb), número de linhas limitado, sem ZIP64,
 * sem fórmulas avaliadas (usa o valor em cache), sem acesso a nada fora do arquivo.
 * Funções puras (rodam no Node 18+ e no navegador); testes em tests/outbound.test.mjs.
 */
export class ErroPlanilha extends Error {}

const LIMITE_DESCOMPACTADO = 80 * 1024 * 1024;
const MAX_COLUNAS = 200;

interface EntradaZip {
  metodo: number;
  inicio: number;
  tamanho: number;
}

function lerZip(b: Uint8Array<ArrayBuffer>): Map<string, EntradaZip> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ErroPlanilha("Arquivo .xlsx inválido ou corrompido.");
  const total = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entradas = new Map<string, EntradaZip>();
  const nomes = new TextDecoder();
  for (let n = 0; n < total; n++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) throw new ErroPlanilha("Arquivo .xlsx inválido ou corrompido.");
    const metodo = dv.getUint16(p + 10, true);
    const tamanho = dv.getUint32(p + 20, true);
    const lenNome = dv.getUint16(p + 28, true);
    const lenExtra = dv.getUint16(p + 30, true);
    const lenComentario = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    if (tamanho === 0xffffffff || local === 0xffffffff) throw new ErroPlanilha("Planilha grande demais (ZIP64). Salve como .csv.");
    const nome = nomes.decode(b.subarray(p + 46, p + 46 + lenNome));
    if (local + 30 > b.length || dv.getUint32(local, true) !== 0x04034b50) throw new ErroPlanilha("Arquivo .xlsx inválido ou corrompido.");
    const inicio = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    if (inicio + tamanho > b.length) throw new ErroPlanilha("Arquivo .xlsx incompleto.");
    entradas.set(nome, { metodo, inicio, tamanho });
    p += 46 + lenNome + lenExtra + lenComentario;
  }
  return entradas;
}

async function extrair(b: Uint8Array<ArrayBuffer>, e: EntradaZip, orcamento: { restante: number }): Promise<string> {
  const dados = b.subarray(e.inicio, e.inicio + e.tamanho);
  if (e.metodo === 0) return new TextDecoder().decode(dados);
  if (e.metodo !== 8) throw new ErroPlanilha("Compressão do .xlsx não suportada. Salve de novo pelo Excel ou como .csv.");
  const leitor = new Blob([dados]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.length;
    orcamento.restante -= value.length;
    if (orcamento.restante < 0) {
      await leitor.cancel().catch(() => {});
      throw new ErroPlanilha("Planilha grande demais depois de descompactada. Divida o arquivo.");
    }
    partes.push(value);
  }
  const junto = new Uint8Array(total);
  let pos = 0;
  for (const parte of partes) {
    junto.set(parte, pos);
    pos += parte.length;
  }
  return new TextDecoder().decode(junto);
}

const ENTIDADES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodificarXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, ent: string) => {
    if (ent[0] === "#") {
      const cp = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENTIDADES[ent] ?? m;
  });
}

function atributos(s: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) r[m[1]] = decodificarXml(m[2]);
  return r;
}

/** Texto de um <si> ou <is>: junta os <t> (rich text) e ignora a leitura fonética (<rPh>). */
function textos(fragmento: string): string {
  const semFonetica = fragmento.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "");
  let r = "";
  for (const m of semFonetica.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)) r += decodificarXml(m[1] ?? "");
  return r;
}

/** "AB12" → 27 (base 0). */
export function indiceColuna(ref: string): number {
  let n = 0;
  for (const c of ref.toUpperCase()) {
    const v = c.charCodeAt(0);
    if (v < 65 || v > 90) break;
    n = n * 26 + (v - 64);
  }
  return n - 1;
}

/** Número como o Excel grava: 5.565999991234E12 → "5565999991234" (telefone salvo como número). */
function numero(v: string): string {
  const s = v.trim();
  if (/^-?\d+(\.\d+)?[eE][+-]?\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return Number.isInteger(n) && Math.abs(n) < 1e21 ? n.toFixed(0) : String(n);
  }
  return s;
}

function valorCelula(tipo: string | undefined, conteudo: string, compartilhadas: string[]): string {
  const v = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(conteudo)?.[1];
  switch (tipo) {
    case "s":
      return compartilhadas[Number(v)] ?? "";
    case "inlineStr":
      return textos(conteudo);
    case "b":
      return v === "1" ? "VERDADEIRO" : v === "0" ? "FALSO" : "";
    case "str":
    case "e":
    case "d":
      return decodificarXml(v ?? "");
    default:
      return v === undefined ? "" : numero(decodificarXml(v));
  }
}

function caminhoDaPrimeiraAba(arquivos: Map<string, EntradaZip>, workbook: string, rels: string | null): string {
  const aba = /<(?:\w+:)?sheet\b([^>]*)\/?>/.exec(workbook);
  const rid = aba ? Object.entries(atributos(aba[1])).find(([k]) => /(^|:)id$/.test(k) && k !== "sheetId")?.[1] : undefined;
  if (rid && rels) {
    for (const m of rels.matchAll(/<(?:\w+:)?Relationship\b([^>]*)\/?>/g)) {
      const a = atributos(m[1]);
      if (a.Id !== rid || !a.Target) continue;
      const alvo = a.Target.startsWith("/") ? a.Target.slice(1) : `xl/${a.Target.replace(/^\.\//, "")}`;
      if (arquivos.has(alvo)) return alvo;
    }
  }
  const padrao = [...arquivos.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (!padrao.length) throw new ErroPlanilha("Nenhuma aba encontrada no .xlsx.");
  return padrao[0];
}

/** Lê a 1ª aba do .xlsx como tabela de textos (linhas totalmente vazias são descartadas). */
export async function lerXlsx(buffer: ArrayBuffer, maxLinhas: number): Promise<string[][]> {
  const b = new Uint8Array(buffer);
  const arquivos = lerZip(b);
  const orcamento = { restante: LIMITE_DESCOMPACTADO };
  const ler = async (nome: string) => {
    const e = arquivos.get(nome);
    return e ? extrair(b, e, orcamento) : null;
  };
  const workbook = await ler("xl/workbook.xml");
  if (!workbook) throw new ErroPlanilha("Arquivo não é uma planilha .xlsx (salve pelo Excel ou como .csv).");
  const aba = caminhoDaPrimeiraAba(arquivos, workbook, await ler("xl/_rels/workbook.xml.rels"));

  const compartilhadas: string[] = [];
  const sst = await ler("xl/sharedStrings.xml");
  if (sst) for (const m of sst.matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)) compartilhadas.push(textos(m[1] ?? ""));

  const xml = (await ler(aba))!;
  const linhas: string[][] = [];
  for (const r of xml.matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    if (!r[1]) continue;
    const linha: string[] = [];
    let proxima = 0;
    for (const c of r[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const a = atributos(c[1]);
      const col = a.r ? indiceColuna(a.r) : proxima;
      proxima = col + 1;
      if (col < 0 || col >= MAX_COLUNAS) continue;
      linha[col] = valorCelula(a.t, c[2] ?? "", compartilhadas);
    }
    const cheia = Array.from(linha, (v) => v ?? "");
    if (!cheia.some((v) => v.trim() !== "")) continue;
    linhas.push(cheia);
    if (linhas.length > maxLinhas) throw new ErroPlanilha(`A planilha passa de ${maxLinhas - 1} linhas. Divida o arquivo.`);
  }
  return linhas;
}
