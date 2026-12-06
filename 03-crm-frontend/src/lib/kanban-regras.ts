/**
 * Kanban estilo Projuris (v20): regras puras (node --test, sem banco e sem import de valor).
 * Quem decide permissão, visibilidade e gravação é o banco (RLS + RPCs crm_kanban_*); aqui ficam
 * colunas, semáforo de prazo, ordenação, filtros e contadores da tela.
 */

export type Quadro = "comercial" | "juridico";
export type EntidadeKanban = "ficha" | "tarefa";
export type PrioridadeKanban = "alta" | "media" | "baixa";
export type StatusPrazo = "atrasado" | "hoje" | "no_prazo" | "sem_prazo";

/**
 * Colunas do quadro comercial = etapas reais do funil (fichas_clientes.etapa_funil). Rótulos iguais a
 * ETAPA_INFO (src/lib/funil.ts) e a crm_kanban_rotulo_coluna (migração v20); o check_integration confere.
 */
export const COLUNAS_COMERCIAL = [
  { id: "novo_lead", label: "Novo lead" },
  { id: "primeiro_contato", label: "Primeiro contato" },
  { id: "em_conversa", label: "Em conversa" },
  { id: "horario_confirmado", label: "Horário confirmado" },
  { id: "diagnostico_ofertado", label: "Diagnóstico ofertado" },
  { id: "diagnostico_pago", label: "Diagnóstico pago" },
  { id: "em_analise", label: "Em análise" },
  { id: "proposta", label: "Proposta" },
  { id: "cliente_ativo", label: "Cliente ativo" },
  { id: "encerrado", label: "Encerrado" },
  { id: "sem_resposta", label: "Sem resposta" },
  { id: "perdido", label: "Perdido" },
] as const;

/** Colunas da esteira jurídica (CHECK de crm_kanban_tarefas.coluna). */
export const COLUNAS_JURIDICAS = [
  { id: "triagem", label: "Triagem / Backlog" },
  { id: "elaboracao", label: "Em Elaboração" },
  { id: "revisao", label: "Revisão" },
  { id: "protocolado", label: "Protocolado / Aguardando" },
  { id: "audiencia", label: "Audiência / Diligência" },
  { id: "concluido", label: "Concluído" },
] as const;

export type ColunaKanban = { id: string; label: string };
export function colunasDo(quadro: Quadro): readonly ColunaKanban[] {
  return quadro === "comercial" ? COLUNAS_COMERCIAL : COLUNAS_JURIDICAS;
}
export function rotuloColuna(quadro: Quadro, id: string): string {
  return colunasDo(quadro).find((c) => c.id === id)?.label ?? id;
}
/** Colunas em que o card está "fechado": sem alerta de prazo. */
export const COLUNAS_FINAIS: ReadonlySet<string> = new Set(["concluido", "encerrado", "perdido"]);

export const QUADRO_LABEL: Record<Quadro, string> = {
  comercial: "Atendimento & Comercial",
  juridico: "Esteira Jurídica & Prazos",
};

// ---------- cargos ----------
export const CARGOS_OPERAM_KANBAN = ["socio", "advogado", "estagiario", "desenvolvedor"] as const;
/** Quem move cards, edita, marca checklist e comenta (as RPCs conferem de novo). */
export function podeOperarKanban(cargo: string): boolean {
  return (CARGOS_OPERAM_KANBAN as readonly string[]).includes(cargo);
}
/** Quem abre a tela: quem opera + marketing digital (só leitura do quadro comercial). */
export function podeVerKanban(cargo: string): boolean {
  return podeOperarKanban(cargo) || cargo === "marketing_digital";
}
/** Marketing digital vê só o quadro comercial (sem tarefas, checklist nem histórico). */
export function quadrosDo(cargo: string): Quadro[] {
  if (podeOperarKanban(cargo)) return ["comercial", "juridico"];
  return cargo === "marketing_digital" ? ["comercial"] : [];
}

// ---------- prioridade ----------
export const PRIORIDADE_INFO: Record<PrioridadeKanban, { label: string; estilo: string; peso: number }> = {
  alta: { label: "Alta", estilo: "bg-red-50 text-red-800 ring-red-600/25", peso: 0 },
  media: { label: "Média", estilo: "bg-amber-50 text-amber-900 ring-amber-600/25", peso: 1 },
  baixa: { label: "Baixa", estilo: "bg-slate-100 text-slate-700 ring-slate-500/25", peso: 2 },
};
/** Aceita "Alta", "MÉDIA", "media"...; o resto vira média (mapeamento explícito, nunca alfabético). */
export function normalizarPrioridade(v: unknown): PrioridadeKanban {
  const s = typeof v === "string" ? v.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase() : "";
  return s === "alta" || s === "baixa" ? s : "media";
}

// ---------- prazo fatal / SLA ----------
const TZ = "America/Sao_Paulo";
const fmtDia = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
/** Dia (AAAA-MM-DD) no fuso de Brasília: "hoje" não depende do fuso do aparelho. */
export function diaBrasilia(d: Date): string {
  return fmtDia.format(d);
}

/**
 * Semáforo do prazo fatal: passou da hora = atrasado; mesmo dia (Brasília) e ainda não passou = vence
 * hoje; depois = no prazo. Sem prazo ou card numa coluna final: sem alerta.
 */
export function statusPrazo(prazo: string | null | undefined, coluna = "", agora = new Date()): StatusPrazo {
  if (!prazo || COLUNAS_FINAIS.has(coluna)) return "sem_prazo";
  const p = new Date(prazo);
  if (Number.isNaN(p.getTime())) return "sem_prazo";
  if (p.getTime() < agora.getTime()) return "atrasado";
  return diaBrasilia(p) === diaBrasilia(agora) ? "hoje" : "no_prazo";
}

export const STATUS_PRAZO_INFO: Record<StatusPrazo, { label: string; ponto: string; texto: string }> = {
  atrasado: { label: "Atrasado", ponto: "bg-red-500", texto: "text-red-700" },
  hoje: { label: "Vence hoje", ponto: "bg-amber-500", texto: "text-amber-800" },
  no_prazo: { label: "No prazo", ponto: "bg-emerald-500", texto: "text-emerald-700" },
  sem_prazo: { label: "Sem prazo", ponto: "bg-slate-300", texto: "text-slate-500" },
};

// ---------- card unificado ----------
export interface CardKanban {
  tipo: EntidadeKanban;
  id: string;
  coluna: string;
  titulo: string;
  /** Ficha: telefone; tarefa: ficha ligada (nome do cliente). */
  subtitulo: string | null;
  telefone: string | null;
  area: string;
  prioridade: PrioridadeKanban;
  /** Tarefa: prazo fatal. Ficha: data da próxima ação. */
  prazo: string | null;
  numeroProcesso: string | null;
  advogadoId: string | null;
  advogadoNome: string | null;
  checklistTotal: number;
  checklistFeitos: number;
  valor: number | null;
  classificacao: string | null;
  prioridadeDiagnostico: PrioridadeKanban | null;
  posicao: number;
  criadoEm: string;
  /** Ficha: próxima ação (texto); tarefa: descrição. */
  detalhe: string | null;
  fichaId: string | null;
}

export interface LinhaComercial {
  ficha_id: string; nome_cliente: string; telefone: string | null; area: string; etapa: string; prioridade: string | null;
  proxima_acao: string | null; proxima_acao_em: string | null; criado_em: string; advogado_id: string | null;
  advogado_nome: string | null; classificacao_diagnostico: string | null; prioridade_diagnostico: string | null;
  checklist_total: number | string | null; checklist_feitos: number | string | null; valor_contratado: number | string | null;
}
export interface LinhaTarefa {
  id: string; titulo: string; descricao: string | null; area_juridica: string; coluna: string; posicao: number;
  prioridade: string; prazo_fatal: string | null; numero_processo: string | null; ficha_id: string | null;
  ficha_nome: string | null; advogado_id: string | null; advogado_nome: string | null; created_at: string;
  checklist_total: number | string | null; checklist_feitos: number | string | null;
}

const num = (v: unknown) => (v === null || v === undefined || v === "" ? 0 : Number(v) || 0);

export function deFicha(l: LinhaComercial): CardKanban {
  return {
    tipo: "ficha", id: l.ficha_id, coluna: l.etapa, titulo: l.nome_cliente, subtitulo: null, telefone: l.telefone, area: l.area,
    prioridade: normalizarPrioridade(l.prioridade), prazo: l.proxima_acao_em, numeroProcesso: null,
    advogadoId: l.advogado_id, advogadoNome: l.advogado_nome, checklistTotal: num(l.checklist_total), checklistFeitos: num(l.checklist_feitos),
    valor: l.valor_contratado === null || l.valor_contratado === undefined ? null : num(l.valor_contratado),
    classificacao: l.classificacao_diagnostico, prioridadeDiagnostico: l.prioridade_diagnostico ? normalizarPrioridade(l.prioridade_diagnostico) : null,
    posicao: 0, criadoEm: l.criado_em, detalhe: l.proxima_acao, fichaId: l.ficha_id,
  };
}

export function deTarefa(l: LinhaTarefa): CardKanban {
  return {
    tipo: "tarefa", id: l.id, coluna: l.coluna, titulo: l.titulo, subtitulo: l.ficha_nome, telefone: null, area: l.area_juridica,
    prioridade: normalizarPrioridade(l.prioridade), prazo: l.prazo_fatal, numeroProcesso: l.numero_processo,
    advogadoId: l.advogado_id, advogadoNome: l.advogado_nome, checklistTotal: num(l.checklist_total), checklistFeitos: num(l.checklist_feitos),
    valor: null, classificacao: null, prioridadeDiagnostico: null, posicao: l.posicao ?? 0, criadoEm: l.created_at,
    detalhe: l.descricao, fichaId: l.ficha_id,
  };
}

// ---------- ordenação ----------
const PESO_PRAZO: Record<StatusPrazo, number> = { atrasado: 0, hoje: 1, no_prazo: 2, sem_prazo: 3 };
/**
 * Ordem dentro da coluna (estilo Projuris): atrasados e "vence hoje" primeiro; depois prioridade
 * (alta → baixa); depois o prazo mais próximo (sem prazo por último); depois posição e antiguidade.
 */
export function ordenarCards(cards: readonly CardKanban[], agora = new Date()): CardKanban[] {
  const prazoMs = (c: CardKanban) => (c.prazo ? new Date(c.prazo).getTime() : Number.POSITIVE_INFINITY);
  return [...cards].sort((a, b) =>
    PESO_PRAZO[statusPrazo(a.prazo, a.coluna, agora)] - PESO_PRAZO[statusPrazo(b.prazo, b.coluna, agora)]
    || PRIORIDADE_INFO[a.prioridade].peso - PRIORIDADE_INFO[b.prioridade].peso
    || prazoMs(a) - prazoMs(b)
    || a.posicao - b.posicao
    || a.criadoEm.localeCompare(b.criadoEm)
    || a.id.localeCompare(b.id));
}

// ---------- filtros ----------
export interface FiltrosKanban {
  texto: string;
  /** "" = todos; "sem" = sem responsável; senão o id. */
  advogado: string;
  area: string;
  prioridade: "" | PrioridadeKanban;
  prazo: "" | "atrasado" | "hoje" | "no_prazo";
}
export const FILTROS_VAZIOS: FiltrosKanban = { texto: "", advogado: "", area: "", prioridade: "", prazo: "" };

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Busca por nome/título, telefone e processo (só dígitos também casam). */
export function filtrarCards(cards: readonly CardKanban[], f: FiltrosKanban, agora = new Date()): CardKanban[] {
  const termo = semAcento(f.texto.trim());
  const digitos = f.texto.replace(/\D/g, "");
  return cards.filter((c) => {
    if (termo) {
      const texto = semAcento([c.titulo, c.subtitulo, c.numeroProcesso, c.telefone].filter(Boolean).join(" "));
      const nums = [c.telefone, c.numeroProcesso].filter(Boolean).join(" ").replace(/\D/g, "");
      if (!texto.includes(termo) && !(digitos.length >= 3 && nums.includes(digitos))) return false;
    }
    if (f.advogado === "sem" ? c.advogadoId !== null : f.advogado && c.advogadoId !== f.advogado) return false;
    if (f.area && c.area !== f.area) return false;
    if (f.prioridade && c.prioridade !== f.prioridade) return false;
    if (f.prazo && statusPrazo(c.prazo, c.coluna, agora) !== f.prazo) return false;
    return true;
  });
}

// ---------- colunas: agrupamento e contadores ----------
export interface ResumoColuna {
  total: number;
  /** Soma do valor contratado (só no quadro comercial; null quando ninguém tem valor). */
  valor: number | null;
  atrasados: number;
}

/** Agrupa e ordena os cards por coluna (cards em coluna desconhecida ficam de fora). */
export function agruparPorColuna(cards: readonly CardKanban[], colunas: readonly ColunaKanban[], agora = new Date()): Map<string, CardKanban[]> {
  const mapa = new Map<string, CardKanban[]>(colunas.map((c) => [c.id, []]));
  for (const c of cards) mapa.get(c.coluna)?.push(c);
  for (const [k, v] of mapa) mapa.set(k, ordenarCards(v, agora));
  return mapa;
}

export function resumoColuna(cards: readonly CardKanban[], agora = new Date()): ResumoColuna {
  const comValor = cards.filter((c) => c.valor !== null);
  return {
    total: cards.length,
    valor: comValor.length ? comValor.reduce((s, c) => s + (c.valor ?? 0), 0) : null,
    atrasados: cards.filter((c) => statusPrazo(c.prazo, c.coluna, agora) === "atrasado").length,
  };
}

export function iniciais(nome: string | null | undefined): string {
  const partes = (nome ?? "").trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return "—";
  return ((partes[0][0] ?? "") + (partes.length > 1 ? partes[partes.length - 1][0] : "")).toUpperCase();
}

// ---------- nova tarefa ----------
export interface NovaTarefa {
  titulo: string;
  descricao: string;
  area: string;
  coluna: string;
  prioridade: PrioridadeKanban;
  /** datetime-local já convertido para ISO, ou "". */
  prazo: string;
  numeroProcesso: string;
  advogadoId: string;
  fichaId: string;
}

const CPF_FORMATADO = /(^|\D)\d{3}\.\d{3}\.\d{3}-\d{2}(\D|$)/;
const CNPJ = /(^|\D)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(\D|$)/;
/** Mesmos padrões de crm_kanban_texto (o banco confere de novo). */
export function pareceDocumento(texto: string): boolean {
  return CPF_FORMATADO.test(texto) || CNPJ.test(texto);
}

/** CNJ: 20 dígitos (com ou sem máscara) ou vazio. Devolve o número formatado, "" ou null (inválido). */
export function normalizarProcesso(v: string): string | null {
  const d = v.replace(/\D/g, "");
  if (!d) return "";
  if (d.length !== 20) return null;
  return `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d.slice(13, 14)}.${d.slice(14, 16)}.${d.slice(16, 20)}`;
}

/** Espelho da validação das RPCs: mensagem amigável antes de ir ao banco. */
export function validarTarefa(t: Pick<NovaTarefa, "titulo" | "descricao" | "numeroProcesso" | "advogadoId">): string | null {
  const titulo = t.titulo.replace(/\s+/g, " ").trim();
  if (titulo.length < 2 || titulo.length > 200) return "Título: de 2 a 200 caracteres.";
  if (t.descricao.length > 2000) return "Descrição: até 2.000 caracteres.";
  if (pareceDocumento(titulo) || pareceDocumento(t.descricao)) return "Não registre CPF/CNPJ em texto livre (LGPD).";
  if (normalizarProcesso(t.numeroProcesso) === null) return "Número do processo: use o padrão CNJ (20 dígitos).";
  if (!t.advogadoId) return "Escolha o responsável.";
  return null;
}

/** Mensagens das RPCs (pelo HINT do erro). */
export const MENSAGEM_ERRO_KANBAN: Record<string, string> = {
  crm_sem_perfil: "Seu login não está ligado a um cadastro ativo.",
  crm_kanban_somente_leitura: "O Kanban é só leitura para o seu cargo.",
  crm_kanban_sem_acesso: "Card não encontrado ou sem permissão.",
  crm_kanban_coluna_invalida: "Coluna de destino inválida.",
  crm_kanban_motivo_perda: "Informe o motivo de perda.",
  crm_kanban_texto_invalido: "Texto fora do tamanho permitido.",
  crm_dado_pessoal: "Não registre CPF/CNPJ em texto livre (LGPD).",
  crm_kanban_processo_invalido: "Número do processo: use o padrão CNJ (20 dígitos).",
  crm_kanban_responsavel_invalido: "Você não pode atribuir tarefas a essa pessoa.",
  crm_kanban_ficha_invalida: "Ficha não encontrada ou sem permissão.",
  crm_kanban_limite: "Muitas operações seguidas. Tente de novo em alguns minutos.",
  crm_kanban_campo_invalido: "Campo não permitido.",
  // v21: ver o card não dá direito de alterá-lo.
  crm_kanban_assumir_antes: "Ficha sem responsável: assuma a ficha na fila antes de movê-la ou mexer no checklist.",
  crm_kanban_somente_responsavel: "Só a equipe responsável altera esta tarefa (você pode comentar).",
};
