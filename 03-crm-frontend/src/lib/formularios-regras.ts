/**
 * Formulários externos (v14): regras puras do construtor (testáveis no node --test).
 * A validação espelha a da RPC crm_formulario_salvar; o banco continua sendo quem decide.
 */

export const TIPOS_PERGUNTA = ["nome", "telefone", "multipla_escolha", "texto_curto", "texto_longo"] as const;
export type TipoPergunta = (typeof TIPOS_PERGUNTA)[number];
export const TIPO_LABEL: Record<TipoPergunta, string> = {
  nome: "Nome",
  telefone: "Telefone (WhatsApp)",
  multipla_escolha: "Múltipla escolha",
  texto_curto: "Texto curto",
  texto_longo: "Texto longo",
};

export type StatusFormulario = "no_ar" | "rascunho" | "pausado";
export const STATUS_FORMULARIO_INFO: Record<StatusFormulario, { label: string; estilo: string }> = {
  no_ar: { label: "No ar", estilo: "bg-emerald-50 text-emerald-800 ring-emerald-600/20" },
  rascunho: { label: "Rascunho", estilo: "bg-slate-100 text-slate-700 ring-slate-500/20" },
  pausado: { label: "Pausado", estilo: "bg-amber-50 text-amber-900 ring-amber-600/25" },
};

export interface OpcaoEdicao {
  rotulo: string;
  pontos: number;
  desqualifica: boolean;
}
export interface PerguntaEdicao {
  chave: string; // só para o React (não vai ao banco)
  texto_pergunta: string;
  tipo: TipoPergunta;
  obrigatoria: boolean;
  opcoes: OpcaoEdicao[];
  /** v18: "Salvar como" (perfil/qualificação: idade, razao_social...). Lista em qualificacao-regras.ts. */
  campo?: string | null;
}
export type OperadorRegra = "igual" | "diferente" | "contem";
export interface RegraEdicao {
  chave: string;
  pergunta_ordem: number;
  operador: OperadorRegra;
  valor: string;
  acao: "qualificar" | "desqualificar";
}
export interface FormularioEdicao {
  id: string | null;
  slug: string;
  titulo: string;
  subtitulo: string;
  texto_botao: string;
  status: StatusFormulario;
  area_juridica: string;
  redirecionar_whatsapp_apenas_qualificados: boolean;
  whatsapp_destino: string;
  mensagem_whatsapp_template: string;
  mensagem_sucesso: string;
  mensagem_desqualificado: string;
  pontuacao_minima: number;
  usar_pixel_global: boolean;
  meta_pixel_id: string;
  meta_test_event_code: string;
  google_sheets_ativo: boolean;
  google_sheets_webhook_url: string;
  cor: string;
  tema: "claro" | "escuro";
  /** v16: advogado padrão do formulário (só o sócio define; não vai na RPC crm_formulario_salvar). */
  advogado_id: string | null;
  perguntas: PerguntaEdicao[];
  regras: RegraEdicao[];
}

/** Paleta da marca (cores de destaque com contraste AA sobre branco). */
export const CORES_DESTAQUE = ["#1e3a8a", "#0f766e", "#7c2d12", "#6d28d9", "#be123c", "#334155"] as const;

let seq = 0;
export const novaChave = () => `k${Date.now().toString(36)}${(seq++).toString(36)}`;

export function slugDe(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

export function formularioVazio(): FormularioEdicao {
  return {
    id: null, slug: "", titulo: "", subtitulo: "", texto_botao: "Começar", status: "rascunho", area_juridica: "tributario",
    redirecionar_whatsapp_apenas_qualificados: true, whatsapp_destino: "",
    mensagem_whatsapp_template: "Olá! Acabei de preencher o formulário do site. Meu nome é {nome}. [Ref: {ref}]",
    mensagem_sucesso: "Obrigado! Vamos continuar pelo WhatsApp com um advogado da área.",
    mensagem_desqualificado: "Obrigado pelas respostas! Pelo que você contou, este atendimento não é o mais indicado para o seu caso agora. Se a situação mudar, estamos à disposição.",
    pontuacao_minima: 0, usar_pixel_global: true, meta_pixel_id: "", meta_test_event_code: "", google_sheets_ativo: false,
    google_sheets_webhook_url: "", cor: CORES_DESTAQUE[0], tema: "claro", advogado_id: null,
    perguntas: [
      { chave: novaChave(), texto_pergunta: "Qual é o seu nome?", tipo: "nome", obrigatoria: true, opcoes: [] },
      { chave: novaChave(), texto_pergunta: "Qual é o seu WhatsApp?", tipo: "telefone", obrigatoria: true, opcoes: [] },
    ],
    regras: [],
  };
}

const PLANILHA = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,200}\/exec$/;

/** Mesmas regras da RPC e dos CHECKs (mensagem amigável antes de ir ao banco). */
export function validarFormulario(f: FormularioEdicao): string | null {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug) || f.slug.length < 3 || f.slug.length > 60) return "Endereço (slug): 3 a 60 letras minúsculas, números e hífens.";
  if (f.titulo.trim().length < 3 || f.titulo.length > 120 || /[<>]/.test(f.titulo)) return "Título: 3 a 120 caracteres, sem < ou >.";
  if (f.subtitulo.length > 300 || /[<>]/.test(f.subtitulo)) return "Subtítulo: até 300 caracteres, sem < ou >.";
  if (!f.texto_botao.trim() || f.texto_botao.length > 40) return "Texto do botão: até 40 caracteres.";
  if (f.perguntas.length < 1 || f.perguntas.length > 30) return "Use de 1 a 30 perguntas.";
  const nomes = f.perguntas.filter((p) => p.tipo === "nome").length;
  const tels = f.perguntas.filter((p) => p.tipo === "telefone").length;
  if (nomes > 1 || tels > 1) return "Use no máximo uma pergunta de nome e uma de telefone.";
  if (f.status === "no_ar" && (nomes === 0 || tels === 0)) return "Para publicar, inclua as perguntas de nome e de telefone.";
  for (const [i, p] of f.perguntas.entries()) {
    if (p.texto_pergunta.trim().length < 2 || p.texto_pergunta.length > 300 || /[<>]/.test(p.texto_pergunta)) return `Pergunta ${i + 1}: texto de 2 a 300 caracteres.`;
    if (p.tipo === "multipla_escolha") {
      if (p.opcoes.length < 2 || p.opcoes.length > 12) return `Pergunta ${i + 1}: use de 2 a 12 opções.`;
      if (p.opcoes.some((o) => !o.rotulo.trim() || o.rotulo.length > 120 || /[<>]/.test(o.rotulo))) return `Pergunta ${i + 1}: toda opção precisa de rótulo (até 120).`;
      if (p.opcoes.some((o) => !Number.isInteger(o.pontos) || Math.abs(o.pontos) > 999)) return `Pergunta ${i + 1}: pontos de -999 a 999.`;
    }
  }
  for (const r of f.regras) {
    if (r.pergunta_ordem < 1 || r.pergunta_ordem > f.perguntas.length) return "Uma regra aponta para uma pergunta que não existe.";
    if (!r.valor.trim() || r.valor.length > 120) return "Toda regra precisa de um valor (até 120).";
  }
  const zap = f.whatsapp_destino.replace(/\D/g, "");
  if (zap && !/^55[1-9][0-9]9?[0-9]{8}$/.test(zap)) return "WhatsApp de destino: 55 + DDD + número.";
  if (!f.mensagem_whatsapp_template.trim() || f.mensagem_whatsapp_template.length > 500) return "Mensagem do WhatsApp: até 500 caracteres.";
  if (!f.usar_pixel_global && !/^[0-9]{5,20}$/.test(f.meta_pixel_id)) return "Pixel próprio: informe o ID (só números).";
  if (f.meta_test_event_code && !/^TEST[0-9A-Za-z]{1,20}$/.test(f.meta_test_event_code)) return "Código de teste da Meta começa com TEST (ex.: TEST12345).";
  if (f.google_sheets_ativo && !PLANILHA.test(f.google_sheets_webhook_url)) return "Google Sheets: use a URL do Web App do Apps Script (https://script.google.com/macros/s/.../exec).";
  if (!/^#[0-9a-fA-F]{6}$/.test(f.cor)) return "Cor inválida.";
  return null;
}

/** Corpo da RPC crm_formulario_salvar (campos exatos; a ordem das perguntas é a da lista). */
export function paraRpc(f: FormularioEdicao) {
  return {
    p_id: f.id,
    p_form: {
      slug: f.slug, titulo: f.titulo.trim(), subtitulo: f.subtitulo.trim(), texto_botao: f.texto_botao.trim(), status: f.status,
      area_juridica: f.area_juridica, redirecionar_whatsapp_apenas_qualificados: f.redirecionar_whatsapp_apenas_qualificados,
      whatsapp_destino: f.whatsapp_destino.replace(/\D/g, ""), mensagem_whatsapp_template: f.mensagem_whatsapp_template,
      mensagem_sucesso: f.mensagem_sucesso, mensagem_desqualificado: f.mensagem_desqualificado, pontuacao_minima: f.pontuacao_minima,
      usar_pixel_global: f.usar_pixel_global, meta_pixel_id: f.usar_pixel_global ? "" : f.meta_pixel_id,
      meta_test_event_code: f.meta_test_event_code.trim(), google_sheets_ativo: f.google_sheets_ativo,
      google_sheets_webhook_url: f.google_sheets_ativo ? f.google_sheets_webhook_url.trim() : "",
      config_aparencia: { cor: f.cor, tema: f.tema },
    },
    p_perguntas: f.perguntas.map((p, i) => ({
      ordem: i + 1, texto_pergunta: p.texto_pergunta.trim(), tipo: p.tipo, obrigatoria: p.tipo === "nome" || p.tipo === "telefone" ? true : p.obrigatoria,
      opcoes: p.tipo === "multipla_escolha" ? p.opcoes.map((o) => ({ rotulo: o.rotulo.trim(), pontos: o.pontos, desqualifica: o.desqualifica })) : [],
      campo: p.tipo === "nome" || p.tipo === "telefone" ? null : p.campo || null,
    })),
    p_regras: f.regras.map((r, i) => ({ pergunta_ordem: r.pergunta_ordem, operador: r.operador, valor: r.valor.trim(), acao: r.acao, ordem: i + 1 })),
  };
}

/** Conversão = qualificados ÷ visitas. Sem visita, "—". */
export function conversao(qualificados: number, visitas: number): number | null {
  return visitas > 0 ? qualificados / visitas : null;
}

/** Definição pública (o que /f/[slug] recebe da Edge), montada da edição para a prévia ao vivo. */
export interface DefinicaoPublica {
  slug: string;
  titulo: string;
  subtitulo: string | null;
  texto_botao: string;
  aparencia: { cor: string; tema: "claro" | "escuro" };
  mensagem_sucesso: string;
  mensagem_desqualificado: string;
  meta_pixel_id: string | null;
  perguntas: { id: string; ordem: number; texto: string; tipo: TipoPergunta; obrigatoria: boolean; opcoes: string[]; campo?: string | null }[];
}

export function definicaoDaEdicao(f: FormularioEdicao): DefinicaoPublica {
  return {
    slug: f.slug || "previa", titulo: f.titulo || "Título do formulário", subtitulo: f.subtitulo || null,
    texto_botao: f.texto_botao || "Começar", aparencia: { cor: f.cor, tema: f.tema },
    mensagem_sucesso: f.mensagem_sucesso, mensagem_desqualificado: f.mensagem_desqualificado, meta_pixel_id: null,
    perguntas: f.perguntas.map((p, i) => ({ id: p.chave, ordem: i + 1, texto: p.texto_pergunta || `Pergunta ${i + 1}`, tipo: p.tipo,
      obrigatoria: p.obrigatoria, opcoes: p.opcoes.map((o) => o.rotulo || "Opção"), campo: p.campo ?? null })),
  };
}

/** Telefone do formulário público: aceita com ou sem máscara; precisa ser celular com DDD. */
export function telefoneValido(v: string): boolean {
  const d = v.replace(/\D/g, "");
  return /^(55)?[1-9][0-9]9[0-9]{8}$/.test(d);
}
