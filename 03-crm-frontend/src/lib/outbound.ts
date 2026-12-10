import { supabase } from "@/lib/supabase/client";
import {
  MAX_BYTES_PLANILHA,
  MAX_LINHAS_PLANILHA,
  decodificarTexto,
  dividirEmLotes,
  lerCsv,
  mensagemErro,
  normalizarCatalogo,
  somarResultados,
  type AcaoCampanha,
  type CampanhaOutbound,
  type CorpoErro,
  type EnvioTemplate,
  type HistoricoMotor,
  type LeadImportacao,
  type NovaCampanha,
  type ResultadoImportacao,
  type ResumoOutbound,
} from "@/lib/outbound-regras";
import { lerXlsx } from "@/lib/xlsx-leitor";

/**
 * Prospecção Outbound (v22), lado do navegador. Fala só com as rotas internas /api/outbound/*, que
 * conferem a sessão e repassam ao Motor Outbound com a chave do escritório (que nunca chega aqui).
 */
export class ErroOutbound extends Error {
  readonly status: number;
  readonly codigo: string | null;
  constructor(status: number, mensagem: string, codigo: string | null = null) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

async function chamar<T>(metodo: "GET" | "POST" | "PATCH", caminho: string, corpo?: unknown): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ErroOutbound(401, mensagemErro(401, { erro: { codigo: "nao_autenticado" } }));
  let r: Response;
  try {
    r = await fetch(`/api/outbound/${caminho}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, ...(corpo === undefined ? {} : { "content-type": "application/json" }) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      cache: "no-store",
    });
  } catch {
    throw new ErroOutbound(0, "Sem conexão com o servidor do CRM.");
  }
  let json: unknown = null;
  try {
    json = await r.json();
  } catch {
    json = null;
  }
  if (!r.ok) {
    const corpo = json as CorpoErro | null;
    throw new ErroOutbound(r.status, mensagemErro(r.status, corpo), corpo?.erro?.codigo ?? null);
  }
  return json as T;
}

export const buscarResumoOutbound = () => chamar<ResumoOutbound>("GET", "resumo");

/** v23: catálogo dos templates aprovados na Meta (GET /templates do Motor), já validado e ordenado. */
export const buscarCatalogoTemplates = () => chamar<unknown>("GET", "templates").then(normalizarCatalogo);

export interface ResultadoEnvioTemplate {
  ok: true;
  wamid: string;
  template: string;
  telefone: string;
  lead_id: string | null;
  variaveis: Record<string, string>;
  historico_registrado: boolean;
}

/** v23: envio individual de um template (a rota confere sessão, cargo, "Não contatar" e o corpo). */
export const enviarTemplateIndividual = (envio: EnvioTemplate) => chamar<ResultadoEnvioTemplate>("POST", "templates/enviar", envio);

/** v23: conversa do telefone no Motor; null se o número não é lead de nenhuma campanha. */
export async function buscarHistoricoMotor(telefone: string): Promise<HistoricoMotor | null> {
  try {
    return await chamar<HistoricoMotor>("GET", `historico?${new URLSearchParams({ telefone })}`);
  } catch (e) {
    if (e instanceof ErroOutbound && e.codigo === "lead_nao_encontrado") return null;
    throw e;
  }
}

export const criarCampanhaOutbound = (dados: NovaCampanha) =>
  chamar<{ campanha: CampanhaOutbound }>("POST", "campanhas", dados).then((r) => r.campanha);

export const alterarCampanhaOutbound = (id: string, acao: AcaoCampanha) =>
  chamar<{ campanha: CampanhaOutbound }>("PATCH", "campanhas", { id, acao }).then((r) => r.campanha);

/**
 * Envia os leads em lotes (até 1.000 e 3 MB cada), um de cada vez. Se um lote falhar, para e devolve o
 * que já foi aceito junto com o erro (os lotes anteriores já estão na fila do Motor; reenviar a
 * planilha não duplica: o Motor ignora telefones já importados na campanha).
 */
export async function importarLeadsOutbound(
  campanhaId: string,
  leads: LeadImportacao[],
  aoProgredir?: (feitos: number, total: number) => void,
): Promise<{ resultado: ResultadoImportacao; erro: string | null }> {
  const lotes = dividirEmLotes(leads);
  const parciais: { inicio: number; r: ResultadoImportacao }[] = [];
  let inicio = 0;
  for (const [i, lote] of lotes.entries()) {
    aoProgredir?.(i, lotes.length);
    try {
      const r = await chamar<ResultadoImportacao>("POST", "importar-lote", { campanha_id: campanhaId, leads: lote });
      parciais.push({ inicio, r });
    } catch (e) {
      return { resultado: somarResultados(parciais), erro: e instanceof Error ? e.message : "Falha ao importar." };
    }
    inicio += lote.length;
  }
  aoProgredir?.(lotes.length, lotes.length);
  return { resultado: somarResultados(parciais), erro: null };
}

/** .csv ou .xlsx → tabela de textos (1ª linha = cabeçalho). Tudo no navegador; nada é enviado aqui. */
export async function lerPlanilha(arquivo: File): Promise<string[][]> {
  if (arquivo.size > MAX_BYTES_PLANILHA) throw new Error("Arquivo maior que 10 MB. Divida a planilha.");
  const nome = arquivo.name.toLowerCase();
  const max = MAX_LINHAS_PLANILHA + 1; // + cabeçalho
  if (nome.endsWith(".xlsx")) return lerXlsx(await arquivo.arrayBuffer(), max);
  if (nome.endsWith(".csv") || nome.endsWith(".txt")) return lerCsv(decodificarTexto(new Uint8Array(await arquivo.arrayBuffer())), max);
  if (nome.endsWith(".xls")) throw new Error("Formato .xls antigo não é aceito. No Excel, use Salvar como → .xlsx ou .csv.");
  throw new Error("Envie uma planilha .csv ou .xlsx.");
}
