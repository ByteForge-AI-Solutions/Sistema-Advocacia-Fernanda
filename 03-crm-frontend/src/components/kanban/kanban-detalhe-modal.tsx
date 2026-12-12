"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRightLeft, CircleAlert, History, ListChecks, LoaderCircle, MessageSquare, Route, Save, Trash2, X } from "lucide-react";
import { TelefoneAcoes } from "@/components/ui/telefone-acoes";
import { AREAS_JURIDICAS, isAreaJuridica, type MembroEquipe } from "@/lib/advogados";
import { deInputBrasilia, paraInputBrasilia, FUSO_BRASILIA } from "@/lib/datas";
import {
  PRIORIDADE_INFO, STATUS_PRAZO_INFO, colunasDo, normalizarProcesso, pareceDocumento, rotuloColuna, statusPrazo,
  type CardKanban, type PrioridadeKanban, type Quadro,
} from "@/lib/kanban-regras";
import {
  atualizarTarefa, carregarChecklist, carregarHistorico, comentar, salvarItemChecklist,
  type EdicaoTarefa, type EventoHistorico, type ItemChecklist,
} from "@/lib/kanban";

type Aba = "detalhes" | "checklist" | "historico";
const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const campoKanban =
  "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20 disabled:bg-slate-50 disabled:text-slate-500 sm:text-sm";

function Campo({ rotulo, children, largo = false }: { rotulo: string; children: ReactNode; largo?: boolean }) {
  return (
    <label className={`block min-w-0 text-sm font-medium text-slate-700 ${largo ? "sm:col-span-2" : ""}`}>
      {rotulo}
      {children}
    </label>
  );
}

function Info({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{rotulo}</dt>
      <dd className="mt-0.5 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

/**
 * Detalhes do card estilo Projuris. Tarefa: edita prazo fatal, prioridade, responsável, área, processo,
 * título e descrição. Ficha: resumo, mover etapa e atalho para a Jornada (a edição do lead continua na
 * fila). Checklist e histórico para quem opera; marketing digital vê só os detalhes, sem editar.
 * Celular: tela cheia.
 */
export function KanbanDetalheModal({ card, quadro, podeOperar, equipe, onFechar, onAlterado, onMover, onJornada }: {
  card: CardKanban;
  quadro: Quadro;
  podeOperar: boolean;
  equipe: MembroEquipe[];
  onFechar: () => void;
  onAlterado: () => void;
  onMover: (card: CardKanban, destino: string) => void;
  onJornada?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [aba, setAba] = useState<Aba>("detalhes");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [checklist, setChecklist] = useState<ItemChecklist[] | null>(null);
  const [historico, setHistorico] = useState<EventoHistorico[] | null>(null);
  const [novoItem, setNovoItem] = useState("");
  const [comentario, setComentario] = useState("");
  const tarefa = card.tipo === "tarefa";
  const [form, setForm] = useState({
    titulo: card.titulo, descricao: card.detalhe ?? "", area: card.area, prioridade: card.prioridade as PrioridadeKanban,
    prazo: card.prazo ? paraInputBrasilia(card.prazo) : "", processo: card.numeroProcesso ?? "", advogado: card.advogadoId ?? "",
  });

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  const recarregar = useCallback(async () => {
    if (!podeOperar) return;
    try {
      const [c, h] = await Promise.all([carregarChecklist(card.tipo, card.id), carregarHistorico(card.tipo, card.id)]);
      setChecklist(c);
      setHistorico(h);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao carregar.");
    }
  }, [card.tipo, card.id, podeOperar]);

  useEffect(() => {
    let ativo = true;
    if (podeOperar) {
      Promise.all([carregarChecklist(card.tipo, card.id), carregarHistorico(card.tipo, card.id)]).then(
        ([c, h]) => { if (ativo) { setChecklist(c); setHistorico(h); } },
        (e: unknown) => ativo && setErro(e instanceof Error ? e.message : "Erro ao carregar."),
      );
    }
    return () => { ativo = false; };
  }, [card.tipo, card.id, podeOperar]);

  async function executar(acao: () => Promise<void>, depois?: () => void) {
    setErro(null);
    setSalvando(true);
    try {
      await acao();
      depois?.();
      await recarregar();
      onAlterado();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setSalvando(false);
    }
  }

  function salvarTarefa(e: FormEvent) {
    e.preventDefault();
    const titulo = form.titulo.replace(/\s+/g, " ").trim();
    const processo = normalizarProcesso(form.processo);
    if (titulo.length < 2 || titulo.length > 200) return setErro("Título: de 2 a 200 caracteres.");
    if (processo === null) return setErro("Número do processo: use o padrão CNJ (20 dígitos).");
    if (pareceDocumento(titulo) || pareceDocumento(form.descricao)) return setErro("Não registre CPF/CNPJ em texto livre (LGPD).");
    if (!form.advogado) return setErro("Escolha o responsável.");
    const prazo = form.prazo ? deInputBrasilia(form.prazo) : null;
    const dados: EdicaoTarefa = {
      titulo, descricao: form.descricao.trim() || null, area_juridica: form.area, prioridade: form.prioridade,
      prazo_fatal: prazo ? prazo.toISOString() : null, numero_processo: processo || null, advogado_id: form.advogado,
    };
    void executar(() => atualizarTarefa(card.id, dados));
  }

  const st = statusPrazo(card.prazo, card.coluna);
  const bloqueado = !podeOperar || salvando;
  const abas: { id: Aba; label: string; icone: ReactNode; n?: number }[] = [
    { id: "detalhes", label: "Detalhes", icone: <ArrowRightLeft className="size-4" aria-hidden /> },
    ...(podeOperar ? [
      { id: "checklist" as const, label: "Checklist", icone: <ListChecks className="size-4" aria-hidden />, n: checklist?.length },
      { id: "historico" as const, label: "Histórico", icone: <History className="size-4" aria-hidden />, n: historico?.length },
    ] : []),
  ];
  // Responsável atual pode não estar na lista (ex.: outro titular numa ficha ligada): mantém a opção.
  const opcoesEquipe = card.advogadoId && !equipe.some((m) => m.id === card.advogadoId)
    ? [{ id: card.advogadoId, nome: card.advogadoNome ?? "Responsável atual" }, ...equipe] : equipe;

  return (
    <dialog ref={ref} onClose={onFechar} aria-labelledby="kanban-detalhe-titulo"
      className="m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-slate-50 p-0 shadow-2xl backdrop:bg-navy-950/60 sm:m-auto sm:h-auto sm:max-h-[90dvh] sm:w-[calc(100%-2rem)] sm:max-w-2xl sm:rounded-2xl sm:ring-1 sm:ring-slate-900/10">
      <div className="flex h-full max-h-[100dvh] flex-col sm:max-h-[90dvh]">
        <div className="shrink-0 border-b border-slate-200 bg-white px-4 pb-0 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6 sm:pt-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {tarefa ? "Tarefa jurídica" : "Ficha comercial"} · {rotuloColuna(quadro, card.coluna)}
              </p>
              <h2 id="kanban-detalhe-titulo" className="mt-0.5 break-words text-lg font-semibold text-navy-950">{card.titulo}</h2>
            </div>
            <button type="button" onClick={onFechar} aria-label="Fechar"
              className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><X className="size-5" /></button>
          </div>
          <div role="tablist" aria-label="Seções do card" className="-mx-1 mt-3 flex gap-1 overflow-x-auto">
            {abas.map((a) => (
              <button key={a.id} type="button" role="tab" aria-selected={aba === a.id} onClick={() => setAba(a.id)}
                className={`-mb-px inline-flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-base font-medium sm:min-h-10 sm:text-sm ${
                  aba === a.id ? "border-navy-700 text-navy-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
                {a.icone}{a.label}{a.n ? <span className="rounded-full bg-slate-100 px-1.5 text-xs text-slate-600">{a.n}</span> : null}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6">
          {erro && (
            <p role="alert" className="mb-4 flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erro}
            </p>
          )}

          {aba === "detalhes" && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-medium ring-1 ring-slate-200 ${STATUS_PRAZO_INFO[st].texto}`}>
                  <span className={`size-2 rounded-full ${STATUS_PRAZO_INFO[st].ponto}`} aria-hidden /> {STATUS_PRAZO_INFO[st].label}
                </span>
                {card.classificacao && <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 ring-1 ring-slate-200">{card.classificacao}</span>}
              </div>

              {podeOperar && (
                <label className="block text-sm font-medium text-slate-700">
                  {quadro === "comercial" ? "Etapa do funil" : "Coluna"}
                  <select value={card.coluna} disabled={salvando} onChange={(e) => onMover(card, e.target.value)} className={campoKanban}>
                    {colunasDo(quadro).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>
              )}

              {tarefa ? (
                <form onSubmit={salvarTarefa} noValidate className="grid gap-4 sm:grid-cols-2">
                  <Campo rotulo="Título" largo>
                    <input value={form.titulo} maxLength={200} disabled={bloqueado} onChange={(e) => setForm({ ...form, titulo: e.target.value })} className={campoKanban} />
                  </Campo>
                  <Campo rotulo="Prazo fatal">
                    <input type="datetime-local" value={form.prazo} disabled={bloqueado} onChange={(e) => setForm({ ...form, prazo: e.target.value })} className={campoKanban} />
                  </Campo>
                  <Campo rotulo="Prioridade">
                    <select value={form.prioridade} disabled={bloqueado} onChange={(e) => setForm({ ...form, prioridade: e.target.value as PrioridadeKanban })} className={campoKanban}>
                      {(Object.keys(PRIORIDADE_INFO) as PrioridadeKanban[]).map((p) => <option key={p} value={p}>{PRIORIDADE_INFO[p].label}</option>)}
                    </select>
                  </Campo>
                  <Campo rotulo="Responsável">
                    <select value={form.advogado} disabled={bloqueado} onChange={(e) => setForm({ ...form, advogado: e.target.value })} className={campoKanban}>
                      {opcoesEquipe.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
                    </select>
                  </Campo>
                  <Campo rotulo="Área jurídica">
                    <select value={form.area} disabled={bloqueado} onChange={(e) => setForm({ ...form, area: e.target.value })} className={campoKanban}>
                      {Object.entries(AREAS_JURIDICAS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </Campo>
                  <Campo rotulo="Número do processo (CNJ)" largo>
                    <input value={form.processo} inputMode="numeric" maxLength={25} placeholder="0000000-00.0000.0.00.0000" disabled={bloqueado}
                      onChange={(e) => setForm({ ...form, processo: e.target.value })} className={`${campoKanban} font-mono`} />
                  </Campo>
                  <Campo rotulo="Descrição" largo>
                    <textarea rows={4} value={form.descricao} maxLength={2000} disabled={bloqueado}
                      onChange={(e) => setForm({ ...form, descricao: e.target.value })} className={campoKanban} />
                  </Campo>
                  {card.subtitulo && <p className="text-sm text-slate-600 sm:col-span-2">Ficha ligada: <span className="font-medium">{card.subtitulo}</span></p>}
                  {podeOperar && (
                    <div className="sm:col-span-2 sm:flex sm:justify-end">
                      <button type="submit" disabled={salvando}
                        className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-base font-semibold text-white hover:bg-navy-800 disabled:opacity-60 sm:w-auto sm:text-sm">
                        {salvando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Save className="size-4" aria-hidden />} Salvar alterações
                      </button>
                    </div>
                  )}
                </form>
              ) : (
                <dl className="grid gap-x-4 gap-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
                  <Info rotulo="Telefone"><TelefoneAcoes telefone={card.telefone} /></Info>
                  <Info rotulo="Área">{isAreaJuridica(card.area) ? AREAS_JURIDICAS[card.area] : card.area}</Info>
                  <Info rotulo="Prioridade">{PRIORIDADE_INFO[card.prioridade].label}</Info>
                  <Info rotulo="Responsável">{card.advogadoNome ?? "Sem responsável (fila da área)"}</Info>
                  <Info rotulo="Próxima ação">
                    {card.detalhe ?? (podeOperar ? "—" : "Visível só para a equipe jurídica")}
                    {card.prazo && <span className="block text-xs text-slate-500">{fmt.format(new Date(card.prazo))}</span>}
                  </Info>
                  {card.valor !== null && <Info rotulo="Contratado (honorários/êxito)">{card.valor > 0 ? card.valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "—"}</Info>}
                  <p className="text-xs text-slate-500 sm:col-span-2">Para editar a próxima ação, a qualificação ou o motivo de perda, use &quot;Editar lead&quot; na Fila de fichas.</p>
                </dl>
              )}
              {onJornada && (
                <button type="button" onClick={onJornada}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-base font-medium text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50 sm:text-sm">
                  <Route className="size-4" aria-hidden /> Ver jornada do lead
                </button>
              )}
            </div>
          )}

          {aba === "checklist" && podeOperar && (
            <div className="space-y-3">
              <form className="flex gap-2" onSubmit={(e) => {
                e.preventDefault();
                const t = novoItem.replace(/\s+/g, " ").trim();
                if (!t) return;
                if (pareceDocumento(t)) return setErro("Não registre CPF/CNPJ em texto livre (LGPD).");
                void executar(() => salvarItemChecklist(card.tipo, card.id, { titulo: t }), () => setNovoItem(""));
              }}>
                <input value={novoItem} onChange={(e) => setNovoItem(e.target.value)} maxLength={200} placeholder="Novo item do checklist"
                  aria-label="Novo item do checklist" className={`${campoKanban} mt-0 flex-1`} />
                <button type="submit" disabled={salvando || !novoItem.trim()}
                  className="min-h-11 shrink-0 rounded-lg bg-navy-900 px-4 text-base font-semibold text-white hover:bg-navy-800 disabled:opacity-50 sm:text-sm">Adicionar</button>
              </form>
              {checklist === null ? (
                <LoaderCircle className="mx-auto size-5 animate-spin text-navy-700" aria-label="Carregando" />
              ) : checklist.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">Nenhum item ainda.</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                  {checklist.map((i) => (
                    <li key={i.id} className="flex items-center gap-3 px-3 py-2">
                      <input type="checkbox" checked={i.concluido} disabled={salvando} aria-label={`Concluir: ${i.titulo}`}
                        onChange={(e) => void executar(() => salvarItemChecklist(card.tipo, card.id, { id: i.id, concluido: e.target.checked }))}
                        className="size-5 shrink-0 rounded border-slate-300 text-navy-700" />
                      <span className={`min-w-0 flex-1 break-words text-base sm:text-sm ${i.concluido ? "text-slate-400 line-through" : "text-slate-800"}`}>{i.titulo}</span>
                      <button type="button" disabled={salvando} aria-label={`Excluir: ${i.titulo}`}
                        onClick={() => window.confirm("Excluir este item?") && void executar(() => salvarItemChecklist(card.tipo, card.id, { id: i.id, excluir: true }))}
                        className="flex size-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-700">
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {aba === "historico" && podeOperar && (
            <div className="space-y-4">
              <form className="space-y-2" onSubmit={(e) => {
                e.preventDefault();
                const t = comentario.trim();
                if (!t) return;
                if (pareceDocumento(t)) return setErro("Não registre CPF/CNPJ em texto livre (LGPD).");
                void executar(() => comentar(card.tipo, card.id, t), () => setComentario(""));
              }}>
                <textarea rows={3} value={comentario} onChange={(e) => setComentario(e.target.value)} maxLength={2000}
                  placeholder="Comentário interno (a equipe que vê o card lê)" aria-label="Comentário interno" className={`${campoKanban} mt-0`} />
                <div className="flex justify-end">
                  <button type="submit" disabled={salvando || !comentario.trim()}
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-navy-900 px-4 text-base font-semibold text-white hover:bg-navy-800 disabled:opacity-50 sm:text-sm">
                    <MessageSquare className="size-4" aria-hidden /> Comentar
                  </button>
                </div>
              </form>
              {historico === null ? (
                <LoaderCircle className="mx-auto size-5 animate-spin text-navy-700" aria-label="Carregando" />
              ) : historico.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">Sem movimentações nem comentários ainda.</p>
              ) : (
                <ol className="relative space-y-4 border-l border-slate-200 pl-5">
                  {historico.map((h) => (
                    <li key={h.id} className="relative">
                      <span className={`absolute -left-[1.6rem] top-1 flex size-3 rounded-full ring-4 ring-slate-50 ${h.tipo === "movimentacao" ? "bg-slate-400" : "bg-navy-600"}`} aria-hidden />
                      <p className="text-xs text-slate-500">
                        {h.tipo === "movimentacao" ? "Movimentação" : `Comentário de ${h.autor_nome ?? "membro da equipe"}`} · {fmt.format(new Date(h.created_at))}
                      </p>
                      <p className={`mt-0.5 whitespace-pre-line break-words text-sm ${h.tipo === "movimentacao" ? "text-slate-600" : "rounded-lg bg-white p-3 text-slate-800 ring-1 ring-slate-200"}`}>{h.texto}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
