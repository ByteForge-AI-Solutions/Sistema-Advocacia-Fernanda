import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import {
  CORES_DESTAQUE,
  TIPOS_PERGUNTA,
  novaChave,
  paraRpc,
  type DefinicaoPublica,
  type FormularioEdicao,
  type OperadorRegra,
  type StatusFormulario,
  type TipoPergunta,
} from "@/lib/formularios-regras";

/**
 * Formulários externos (v14). Construtor: sócio e marketing (RLS crm_pode_marketing). Métricas:
 * RPC agregada. Respostas: só sócio (RLS). Página pública: Edge submeter-formulario-campanha.
 * O token da CAPI só é gravado (crm_segredo_definir) — o CRM nunca o lê de volta.
 */

export interface ResumoFormulario {
  id: string;
  slug: string;
  titulo: string;
  status: StatusFormulario;
  area_juridica: string;
  qtd_perguntas: number;
  modo_teste: boolean;
  atualizado_em: string;
  metricas: { visitas: number; incompletos: number; leads: number; qualificados: number };
}

const ZERO = { visitas: 0, incompletos: 0, leads: 0, qualificados: 0 };

export async function listarFormularios(): Promise<ResumoFormulario[]> {
  const [f, m] = await Promise.all([
    supabase.from("crm_formularios")
      .select("id,slug,titulo,status,area_juridica,meta_test_event_code,atualizado_em,crm_formulario_perguntas(count)")
      .order("atualizado_em", { ascending: false }),
    supabase.rpc("crm_formularios_metricas"),
  ]);
  if (f.error) throw new Error(f.error.code === "42P01" || f.error.code === "PGRST205" ? "Aplique a migração v14 para usar os formulários." : "Não foi possível carregar os formulários.");
  const metricas = new Map(((m.data ?? []) as Record<string, unknown>[]).map((x) => [String(x.formulario_id), {
    visitas: Number(x.visitas) || 0, incompletos: Number(x.incompletos) || 0, leads: Number(x.leads) || 0, qualificados: Number(x.qualificados) || 0,
  }]));
  return ((f.data ?? []) as Record<string, unknown>[]).map((x) => ({
    id: String(x.id), slug: String(x.slug), titulo: String(x.titulo), status: x.status as StatusFormulario, area_juridica: String(x.area_juridica),
    qtd_perguntas: Number((x.crm_formulario_perguntas as { count: number }[] | undefined)?.[0]?.count ?? 0),
    modo_teste: typeof x.meta_test_event_code === "string" && x.meta_test_event_code.length > 0,
    atualizado_em: String(x.atualizado_em), metricas: metricas.get(String(x.id)) ?? ZERO,
  }));
}

/** Perguntas com o "Salvar como" (v18); banco ainda sem a v18 (42703): lê sem a coluna. */
async function lerPerguntas(id: string) {
  const base = "id,ordem,texto_pergunta,tipo,opcoes,obrigatoria";
  const p = await supabase.from("crm_formulario_perguntas").select(`${base},campo`).eq("formulario_id", id).order("ordem");
  return p.error?.code === "42703" ? supabase.from("crm_formulario_perguntas").select(base).eq("formulario_id", id).order("ordem") : p;
}

export async function carregarFormulario(id: string): Promise<FormularioEdicao> {
  const [f, p, r] = await Promise.all([
    supabase.from("crm_formularios").select("*").eq("id", id).single(),
    lerPerguntas(id),
    supabase.from("crm_formulario_regras_qualificacao").select("pergunta_id,operador,valor,acao,ordem").eq("formulario_id", id).order("ordem"),
  ]);
  if (f.error || p.error || r.error) throw new Error("Não foi possível abrir o formulário.");
  const d = f.data as Record<string, unknown>;
  const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  const ap = (d.config_aparencia ?? {}) as { cor?: string; tema?: string };
  const perguntas = (p.data ?? []) as { id: string; ordem: number; texto_pergunta: string; tipo: string; opcoes: unknown; obrigatoria: boolean; campo?: string | null }[];
  const ordemDe = new Map(perguntas.map((q) => [q.id, q.ordem]));
  return {
    id, slug: s("slug"), titulo: s("titulo"), subtitulo: s("subtitulo"), texto_botao: s("texto_botao") || "Começar",
    status: d.status as StatusFormulario, area_juridica: s("area_juridica"),
    redirecionar_whatsapp_apenas_qualificados: d.redirecionar_whatsapp_apenas_qualificados !== false,
    whatsapp_destino: s("whatsapp_destino"), mensagem_whatsapp_template: s("mensagem_whatsapp_template"),
    mensagem_sucesso: s("mensagem_sucesso"), mensagem_desqualificado: s("mensagem_desqualificado"),
    pontuacao_minima: Number(d.pontuacao_minima) || 0, usar_pixel_global: d.usar_pixel_global !== false,
    meta_pixel_id: s("meta_pixel_id"), meta_test_event_code: s("meta_test_event_code"),
    google_sheets_ativo: d.google_sheets_ativo === true, google_sheets_webhook_url: s("google_sheets_webhook_url"),
    cor: /^#[0-9a-fA-F]{6}$/.test(ap.cor ?? "") ? (ap.cor as string) : CORES_DESTAQUE[0], tema: ap.tema === "escuro" ? "escuro" : "claro",
    advogado_id: typeof d.advogado_id === "string" ? d.advogado_id : null,
    perguntas: perguntas.map((q) => ({
      chave: novaChave(), texto_pergunta: q.texto_pergunta,
      tipo: (TIPOS_PERGUNTA as readonly string[]).includes(q.tipo) ? (q.tipo as TipoPergunta) : "texto_curto",
      obrigatoria: q.obrigatoria,
      opcoes: Array.isArray(q.opcoes) ? (q.opcoes as { rotulo?: string; pontos?: number; desqualifica?: boolean }[]).map((o) => ({
        rotulo: o.rotulo ?? "", pontos: Number(o.pontos) || 0, desqualifica: o.desqualifica === true })) : [],
      campo: q.campo ?? null,
    })),
    regras: ((r.data ?? []) as { pergunta_id: string; operador: string; valor: string; acao: string }[]).map((x) => ({
      chave: novaChave(), pergunta_ordem: ordemDe.get(x.pergunta_id) ?? 1, operador: x.operador as OperadorRegra, valor: x.valor,
      acao: x.acao === "qualificar" ? "qualificar" : "desqualificar",
    })),
  };
}

/**
 * Salva pela RPC atômica. `definirAdvogado` (só o sócio): grava em seguida o advogado padrão do
 * formulário (o gatilho crm_formularios_valida_advogado confere cargo de quem grava e do escolhido).
 */
export async function salvarFormulario(f: FormularioEdicao, definirAdvogado = false): Promise<string> {
  const { data, error } = await supabase.rpc("crm_formulario_salvar", paraRpc(f));
  if (error) {
    if (error.code === "23505") throw new Error("Já existe um formulário com este endereço (slug).");
    if (error.code === "42501") throw new Error("Seu cargo não pode editar formulários.");
    if (error.code === "23514" || error.code === "22023") throw new Error(error.message.slice(0, 200));
    throw new Error("Não foi possível salvar o formulário.");
  }
  const id = String(data);
  if (definirAdvogado) {
    const r = await supabase.from("crm_formularios").update({ advogado_id: f.advogado_id }).eq("id", id);
    if (r.error) throw new Error(r.error.code === "42501" ? "Só um sócio define o advogado padrão." : "Formulário salvo, mas o advogado padrão não foi gravado (escolha um advogado ou sócio ativo).");
  }
  return id;
}

export async function excluirFormulario(id: string): Promise<void> {
  const { error } = await supabase.from("crm_formularios").delete().eq("id", id);
  if (error) throw new Error(error.code === "23503" ? "Este formulário já tem respostas: pause-o em vez de excluir." : "Não foi possível excluir.");
}

export interface StatusToken {
  token_configurado: boolean;
  final: string | null;
}
export async function statusTokenCapi(formularioId: string | null): Promise<StatusToken> {
  const { data, error } = await supabase.rpc("crm_segredo_status", { p_formulario: formularioId });
  if (error) throw new Error("Não foi possível verificar o token.");
  return data as StatusToken;
}
/** Valor vazio remove o token. A resposta nunca traz o token, só os 4 últimos caracteres. */
export async function definirTokenCapi(formularioId: string | null, valor: string): Promise<StatusToken> {
  const { data, error } = await supabase.rpc("crm_segredo_definir", { p_formulario: formularioId, p_valor: valor });
  if (error) throw new Error(error.hint === "crm_token_invalido" ? "Token em formato inválido (copie o token de acesso da Conversions API)." : "Não foi possível salvar o token.");
  return data as StatusToken;
}

export interface Resposta {
  id: string;
  status_submissao: string;
  nome_lead: string | null;
  telefone_lead: string | null;
  respostas: Record<string, string>;
  utm_campaign: string | null;
  ficha_id: string | null;
  criado_em: string;
}
/** Só sócio (RLS): para os demais, a lista vem vazia. */
export async function listarRespostas(formularioId: string): Promise<{ respostas: Resposta[]; perguntas: Map<string, string> }> {
  const [s, p] = await Promise.all([
    supabase.from("crm_formulario_submissoes").select("id,status_submissao,nome_lead,telefone_lead,respostas,utm_campaign,ficha_id,criado_em")
      .eq("formulario_id", formularioId).in("status_submissao", ["qualificado", "desqualificado"]).order("criado_em", { ascending: false }).limit(200),
    supabase.from("crm_formulario_perguntas").select("id,texto_pergunta").eq("formulario_id", formularioId),
  ]);
  if (s.error) throw new Error("Não foi possível carregar as respostas.");
  return {
    respostas: (s.data ?? []) as Resposta[],
    perguntas: new Map(((p.data ?? []) as { id: string; texto_pergunta: string }[]).map((x) => [x.id, x.texto_pergunta])),
  };
}

// ---------------------------------------------------------------- página pública (/f/[slug])

export class ErroFormulario extends Error {
  constructor(mensagem: string, readonly pergunta: number | null = null) {
    super(mensagem);
  }
}

async function edge<T>(corpo: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("submeter-formulario-campanha", { body: corpo });
  if (!error) return data as T;
  if (error instanceof FunctionsHttpError) {
    const r = error.context as Response;
    const j = (await r.json().catch(() => null)) as { erro?: unknown; pergunta?: unknown } | null;
    throw new ErroFormulario(typeof j?.erro === "string" ? j.erro.slice(0, 200) : "Não foi possível continuar.",
      typeof j?.pergunta === "number" ? j.pergunta : null);
  }
  throw new ErroFormulario("Sem conexão. Tente de novo.");
}

export const carregarPublico = (slug: string) => edge<DefinicaoPublica>({ acao: "carregar", slug });
export const registrarVisita = (slug: string, sessao: string, origem: Record<string, string>) => edge<{ ok: boolean }>({ acao: "visita", slug, sessao, origem });
export const registrarProgresso = (sessao: string, etapa: number) => edge<{ ok: boolean }>({ acao: "progresso", sessao, etapa });
export const enviarRespostas = (sessao: string, respostas: Record<string, string>, fbp: string | null, adv: string | null = null,
  qualificacao: Record<string, string> | null = null) =>
  edge<{ status: "qualificado" | "desqualificado"; mensagem: string; whatsappUrl: string | null; eventId: string | null }>(
    { acao: "enviar", sessao, respostas, ...(fbp ? { fbp } : {}), ...(adv ? { adv } : {}),
      // v18: dados do link da campanha (razão social, processo...), lidos e tirados da URL ao abrir a página.
      ...(qualificacao && Object.keys(qualificacao).length ? { qualificacao } : {}) });

/** v16: link individual do advogado (?adv=slug). Formato inválido é ignorado. */
export function advogadoDaUrl(busca: string): string | null {
  const v = new URLSearchParams(busca).get("adv");
  return v && v.length <= 80 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) ? v : null;
}

/** Sessão anônima: 32 bytes aleatórios em base64url (43 caracteres). */
export function novaSessao(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** UTMs e identificadores de clique da URL (só os conhecidos; o resto é ignorado). */
export function origemDaUrl(busca: string): Record<string, string> {
  const q = new URLSearchParams(busca);
  const saida: Record<string, string> = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "gclid", "fbclid", "ctwa_clid"]) {
    const v = q.get(k);
    if (v && v.length <= 500) saida[k] = v;
  }
  return saida;
}
