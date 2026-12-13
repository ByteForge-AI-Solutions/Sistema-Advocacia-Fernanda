/**
 * Prospecção Outbound (v22): helpers das rotas /api/outbound/* (SÓ SERVIDOR — não importe em componente).
 *
 * Fluxo: navegador → /api/outbound/... (Authorization: Bearer <JWT da sessão do CRM>) → Motor Outbound
 * (x-org-api-key: OUTBOUND_API_KEY). A chave do Motor nunca chega ao navegador.
 *
 * Autenticação: o CRM guarda a sessão no navegador (supabase-js, localStorage), então não há cookie para
 * o servidor ler. A rota recebe o JWT e chama a RPC crm_cargo_atual() com ele, pela chave anon: o
 * PostgREST confere assinatura e validade do JWT (401 se inválido/expirado) e a função devolve o cargo
 * ativo do usuário (NULL sem cadastro ativo em advogados). Só sócio e advogado titular passam.
 *
 * Variáveis (sem NEXT_PUBLIC_, só no servidor): MOTOR_OUTBOUND_URL (ex.:
 * https://<ref-do-motor>.supabase.co/functions/v1/api-crm-bridge) e OUTBOUND_API_KEY (mob_<org>_<segredo>).
 */
import { createClient } from "@supabase/supabase-js";
import { ehTipoCasoOutbound, normalizarTelefoneE164, podeUsarOutbound, type TipoCasoOutbound } from "@/lib/outbound-regras";
import { bloqueioProspeccao, modoAbaProspeccao, type TipoOperacaoProspeccao } from "@/lib/prospeccao-controle";

const PRAZO_MOTOR_MS = 30_000;
// Lote de 1.000 leads com colunas extras (o navegador divide em até 3 MB; ver dividirEmLotes).
export const MAX_CORPO_BYTES = 4 * 1024 * 1024;

export class ErroRota extends Error {
  readonly status: number;
  readonly codigo: string;
  constructor(status: number, codigo: string, mensagem: string) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

export function respostaJson(corpo: unknown, status = 200): Response {
  return Response.json(corpo, { status, headers: { "cache-control": "no-store" } });
}

export function respostaErro(e: unknown): Response {
  if (e instanceof ErroRota) return respostaJson({ erro: { codigo: e.codigo, mensagem: e.message } }, e.status);
  return respostaJson({ erro: { codigo: "erro_interno", mensagem: "Erro interno." } }, 500);
}

/**
 * Suspensão da aba "Prospecção" (src/lib/prospeccao-controle.ts). Primeira linha de toda rota da
 * prospecção: com a aba suspensa (ou em somente leitura, para escrita), devolve 423 antes de autenticar,
 * ler o corpo ou chamar o Motor, para qualquer cargo e para a aba que já estava aberta no navegador.
 */
export function exigirProspeccao(tipo: TipoOperacaoProspeccao): void {
  const b = bloqueioProspeccao(modoAbaProspeccao(), tipo);
  if (b) throw new ErroRota(b.status, b.codigo, b.mensagem);
}

/** Confere a sessão do CRM e o cargo. Devolve o cargo (sócio ou advogado). */
export async function autenticar(req: Request): Promise<string> {
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(auth);
  if (!m) throw new ErroRota(401, "nao_autenticado", "Sessão ausente.");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) throw new ErroRota(500, "erro_interno", "Supabase não configurado.");
  const sb = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${m[1]}` } },
  });
  const { data, error } = await sb.rpc("crm_cargo_atual");
  if (error) throw new ErroRota(401, "nao_autenticado", "Sessão inválida ou expirada.");
  const cargo = typeof data === "string" ? data : null;
  if (!podeUsarOutbound(cargo)) throw new ErroRota(403, "sem_permissao", "Sem permissão para a prospecção outbound.");
  return cargo!;
}

function configuracaoMotor(): { base: string; chave: string } {
  const bruto = (process.env.MOTOR_OUTBOUND_URL ?? "").trim().replace(/\/+$/, "");
  const chave = (process.env.OUTBOUND_API_KEY ?? "").trim();
  let base: URL | null = null;
  try {
    base = new URL(bruto);
  } catch {
    base = null;
  }
  // HTTPS obrigatório; http só para um Motor local em desenvolvimento.
  const local = base && base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname);
  if (!base || (base.protocol !== "https:" && !local) || base.username || base.password || !chave) {
    throw new ErroRota(503, "motor_nao_configurado", "Integração com o Motor Outbound não configurada.");
  }
  return { base: bruto, chave };
}

/** Repassa ao Motor e devolve a resposta dele (status e JSON). 401 do Motor = chave do escritório recusada. */
export async function chamarMotor(metodo: "GET" | "POST" | "PATCH", caminho: string, corpo?: unknown): Promise<Response> {
  const { status, json } = await chamarMotorJson(metodo, caminho, corpo);
  return respostaJson(json, status);
}

/** Igual a chamarMotor, mas devolve o JSON para a rota filtrar antes de responder ao navegador. */
export async function chamarMotorJson(metodo: "GET" | "POST" | "PATCH", caminho: string, corpo?: unknown): Promise<{ status: number; json: object }> {
  const { base, chave } = configuracaoMotor();
  let r: Response;
  try {
    r = await fetch(`${base}${caminho}`, {
      method: metodo,
      headers: { "x-org-api-key": chave, ...(corpo === undefined ? {} : { "content-type": "application/json" }) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(PRAZO_MOTOR_MS),
    });
  } catch {
    throw new ErroRota(504, "motor_indisponivel", "O Motor Outbound não respondeu.");
  }
  let json: unknown = null;
  try {
    json = await r.json();
  } catch {
    json = null;
  }
  if (r.status === 401) throw new ErroRota(502, "motor_chave_invalida", "O Motor Outbound recusou a chave do escritório.");
  if (json === null || typeof json !== "object") throw new ErroRota(502, "motor_indisponivel", `Resposta inesperada do Motor (HTTP ${r.status}).`);
  return { status: r.status, json };
}

/** JWT da sessão (já conferido por autenticar). */
export function tokenDe(req: Request): string {
  const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(req.headers.get("authorization") ?? "");
  if (!m) throw new ErroRota(401, "nao_autenticado", "Sessão ausente.");
  return m[1];
}

/** Cliente do Supabase com o JWT do usuário (RLS de quem está logado; nunca a chave de servidor). */
function clienteDoUsuario(token: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) throw new ErroRota(500, "erro_interno", "Supabase não configurado.");
  return createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * v24: o tipo de caso da campanha fica no CRM (crm_outbound_campanhas), porque o Motor não aceita campo
 * novo na campanha. Grava com o JWT do usuário (RLS: sócio/advogado; autoria pelo banco). Devolve false
 * se não conseguiu (a campanha já existe no Motor: a rota avisa, não desfaz).
 */
export async function gravarTipoCasoCampanha(token: string, campanhaId: string, tipo: TipoCasoOutbound): Promise<boolean> {
  if (!UUID.test(campanhaId)) return false;
  const { error } = await clienteDoUsuario(token).from("crm_outbound_campanhas").insert({ motor_campanha_id: campanhaId, tipo_caso: tipo });
  return !error;
}

/** v24: tipo de caso das campanhas (id do Motor → tipo). Sem a v24 ou com erro, mapa vazio (sem selo). */
export async function tiposCasoDasCampanhas(token: string, ids: string[]): Promise<Map<string, string>> {
  const validos = [...new Set(ids.filter((i) => UUID.test(i)))].slice(0, 500);
  const mapa = new Map<string, string>();
  if (!validos.length) return mapa;
  const { data, error } = await clienteDoUsuario(token).from("crm_outbound_campanhas").select("motor_campanha_id,tipo_caso").in("motor_campanha_id", validos);
  if (error) return mapa;
  for (const l of (data ?? []) as { motor_campanha_id: string; tipo_caso: string }[]) {
    if (ehTipoCasoOutbound(l.tipo_caso)) mapa.set(l.motor_campanha_id, l.tipo_caso);
  }
  return mapa;
}

/**
 * OAB/LGPD (v23): o envio individual respeita o "Não contatar" do CRM. Consulta com o JWT do usuário
 * (RLS): o sócio enxerga o escritório; o titular, a própria carteira e as fichas sem responsável da
 * área. O Motor ainda bloqueia quem pediu opt-out no WhatsApp. Erro inesperado fecha o envio.
 */
export async function contatoBloqueadoNoCrm(token: string, telefone: string): Promise<boolean> {
  const tel = normalizarTelefoneE164(telefone);
  if (!tel.ok) return false;
  const antigo = tel.telefone.slice(0, 4) + tel.telefone.slice(5); // wa_id sem o nono dígito
  const sb = clienteDoUsuario(token);
  const { data, error } = await sb.from("fichas_clientes").select("id").in("telefone", [tel.telefone, antigo]).eq("nao_contatar", true).limit(1);
  if (error) {
    if (error.code === "42703") return false; // sem a v6 não existe "Não contatar"
    throw new ErroRota(503, "crm_indisponivel", "Não foi possível conferir o Não contatar.");
  }
  return (data ?? []).length > 0;
}

// Limite de envios individuais por usuário (memória da instância: defesa contra clique repetido e
// script com sessão roubada; o Motor e a Meta têm limites próprios).
const JANELA_ENVIO_MS = 10 * 60 * 1000;
export const MAX_ENVIOS_JANELA = 30;
const envios = new Map<string, number[]>();

/** Chave do usuário: o `sub` do JWT (a assinatura já foi conferida pelo PostgREST em autenticar). */
function usuarioDoToken(token: string): string {
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { sub?: unknown };
    if (typeof p.sub === "string" && p.sub) return p.sub;
  } catch {
    // cai no token inteiro
  }
  return token.slice(-32);
}

export function registrarEnvio(token: string, agora = Date.now()): void {
  const chave = usuarioDoToken(token);
  const recentes = (envios.get(chave) ?? []).filter((t) => agora - t < JANELA_ENVIO_MS);
  if (recentes.length >= MAX_ENVIOS_JANELA) throw new ErroRota(429, "limite_envios", "Muitos envios individuais em pouco tempo.");
  recentes.push(agora);
  if (!envios.has(chave) && envios.size >= 5000) envios.delete(envios.keys().next().value!);
  envios.set(chave, recentes);
}

/** Corpo JSON com limite de tamanho. */
export async function lerCorpo(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get("content-length") ?? "0") > MAX_CORPO_BYTES) throw new ErroRota(413, "corpo_muito_grande", "Corpo grande demais.");
  const texto = await req.text();
  if (texto.length > MAX_CORPO_BYTES) throw new ErroRota(413, "corpo_muito_grande", "Corpo grande demais.");
  let v: unknown;
  try {
    v = JSON.parse(texto);
  } catch {
    throw new ErroRota(400, "json_invalido", "JSON inválido.");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ErroRota(400, "json_invalido", "O corpo deve ser um objeto JSON.");
  return v as Record<string, unknown>;
}

/** Só as chaves conhecidas seguem para o Motor (a rota não é um proxy aberto; o Motor valida o resto). */
export function apenas(corpo: Record<string, unknown>, chaves: readonly string[]): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  for (const k of chaves) if (corpo[k] !== undefined) r[k] = corpo[k];
  return r;
}
