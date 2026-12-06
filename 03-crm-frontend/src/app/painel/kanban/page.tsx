"use client";

import { useEffect, useMemo, useState } from "react";
import { CircleAlert, Eye, LoaderCircle, SquareKanban, Plus, RefreshCw, Search, ShieldAlert, X } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { KanbanBoard } from "@/components/kanban/kanban-board";
import { KanbanDetalheModal } from "@/components/kanban/kanban-detalhe-modal";
import { MotivoPerdaModal, NovaTarefaModal } from "@/components/kanban/kanban-dialogos";
import { JornadaLeadModal } from "@/components/leads/jornada-lead-modal";
import { Toast } from "@/components/toast";
import { AREAS_JURIDICAS, buscarEquipeVisivel, type MembroEquipe } from "@/lib/advogados";
import { carregarComercial, carregarTarefas, moverCard } from "@/lib/kanban";
import {
  FILTROS_VAZIOS, PRIORIDADE_INFO, QUADRO_LABEL, filtrarCards, podeOperarKanban, podeVerKanban, quadrosDo, rotuloColuna,
  type CardKanban, type FiltrosKanban, type PrioridadeKanban, type Quadro,
} from "@/lib/kanban-regras";

const campoFiltro =
  "min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20 sm:min-h-10 sm:text-sm";

/**
 * Kanban estilo Projuris (v20): "Atendimento & Comercial" (etapas reais do funil) e "Esteira Jurídica &
 * Prazos" (tarefas). Mover = arrastar (desktop) ou "Mover etapa" (celular); o banco grava a etapa e a
 * movimentação no histórico. Marketing digital: só o quadro comercial, só leitura.
 */
export default function KanbanPage() {
  const { perfil } = useAuth();
  const cargo = perfil?.cargo ?? "";
  const quadros = quadrosDo(cargo);
  const podeOperar = podeOperarKanban(cargo);
  const [quadro, setQuadro] = useState<Quadro>("comercial");
  const [cards, setCards] = useState<Record<Quadro, CardKanban[] | null>>({ comercial: null, juridico: null });
  const [equipe, setEquipe] = useState<MembroEquipe[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [atualizando, setAtualizando] = useState(false);
  const [filtros, setFiltros] = useState<FiltrosKanban>(FILTROS_VAZIOS);
  const [detalhe, setDetalhe] = useState<CardKanban | null>(null);
  const [jornada, setJornada] = useState<string | null>(null);
  const [novaTarefa, setNovaTarefa] = useState(false);
  const [perdido, setPerdido] = useState<CardKanban | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [agora, setAgora] = useState(() => new Date());

  // Semáforo de prazo atualizado a cada minuto (o "vence hoje" vira "atrasado" sem recarregar).
  useEffect(() => {
    const t = setInterval(() => setAgora(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Recarregar = trocar a versão: o efeito busca de novo (sem useCallback; o React Compiler memoriza).
  const [versao, setVersao] = useState(0);
  const carregar = () => { setAtualizando(true); setVersao((v) => v + 1); };

  useEffect(() => {
    if (!perfil || !podeVerKanban(perfil.cargo)) return;
    const operar = podeOperarKanban(perfil.cargo);
    let ativo = true;
    Promise.all([
      carregarComercial(),
      operar ? carregarTarefas() : Promise.resolve(null),
      operar ? buscarEquipeVisivel(perfil) : Promise.resolve([] as MembroEquipe[]),
    ]).then(
      ([comercial, juridico, time]) => {
        if (!ativo) return;
        setCards({ comercial, juridico });
        setEquipe(time);
        setErro(null);
        setAgora(new Date());
        setAtualizando(false);
      },
      (e: unknown) => {
        if (!ativo) return;
        setErro(e instanceof Error ? e.message : "Não foi possível carregar o Kanban.");
        setAtualizando(false);
      },
    );
    return () => { ativo = false; };
  }, [perfil, versao]);

  const lista = useMemo(() => cards[quadro] ?? [], [cards, quadro]);
  const visiveis = useMemo(() => filtrarCards(lista, filtros, agora), [lista, filtros, agora]);
  const responsaveis = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of lista) if (c.advogadoId) m.set(c.advogadoId, c.advogadoNome ?? "Responsável");
    return [...m].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
  }, [lista]);
  const fichas = useMemo(() => (cards.comercial ?? []).map((c) => ({ id: c.id, nome: c.titulo })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")), [cards.comercial]);
  const filtrando = JSON.stringify(filtros) !== JSON.stringify(FILTROS_VAZIOS);

  async function executarMovimento(card: CardKanban, destino: string, motivo: string | null) {
    const q: Quadro = card.tipo === "ficha" ? "comercial" : "juridico";
    const anterior = cards[q];
    // Otimista: o card já aparece na coluna nova; se o banco recusar, volta.
    setCards((x) => ({ ...x, [q]: (x[q] ?? []).map((c) => (c.tipo === card.tipo && c.id === card.id ? { ...c, coluna: destino } : c)) }));
    setDetalhe((d) => (d && d.tipo === card.tipo && d.id === card.id ? { ...d, coluna: destino } : d));
    try {
      await moverCard(card.tipo, card.id, destino, motivo);
      setToast(`"${card.titulo}" movido para ${rotuloColuna(q, destino)}.`);
      carregar();
    } catch (e) {
      setCards((x) => ({ ...x, [q]: anterior }));
      setDetalhe((d) => (d && d.tipo === card.tipo && d.id === card.id ? { ...d, coluna: card.coluna } : d));
      throw e;
    }
  }

  function mover(card: CardKanban, destino: string) {
    if (!podeOperar || card.coluna === destino) return;
    if (card.tipo === "ficha" && destino === "perdido") return setPerdido(card);
    executarMovimento(card, destino, null).catch((e: unknown) => setErro(e instanceof Error ? e.message : "Não foi possível mover o card."));
  }

  if (!perfil) return null;
  if (!podeVerKanban(cargo)) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6 sm:py-16">
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p>O Kanban é da equipe jurídica e do marketing digital (este só em leitura).</p>
        </div>
      </main>
    );
  }

  const muda = <K extends keyof FiltrosKanban>(k: K, v: FiltrosKanban[K]) => setFiltros((f) => ({ ...f, [k]: v }));
  const carregado = cards[quadro] !== null;

  return (
    <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-6 sm:px-6 sm:py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-navy-950">
            <SquareKanban className="size-6 text-navy-700" aria-hidden /> Kanban
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Atendimento comercial e esteira jurídica, com prazos, checklist e histórico de cada card.
            {!podeOperar && <span className="ml-1 inline-flex items-center gap-1 text-slate-600"><Eye className="size-3.5" aria-hidden />Só leitura.</span>}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button type="button" onClick={carregar} disabled={atualizando}
            className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-white px-3 py-2 text-base font-medium text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-slate-50 disabled:opacity-60 sm:min-h-10 sm:text-sm ${podeOperar ? "" : "col-span-2"}`}>
            <RefreshCw className={`size-4 ${atualizando ? "animate-spin" : ""}`} aria-hidden /> Atualizar
          </button>
          {podeOperar && (
            <button type="button" onClick={() => setNovaTarefa(true)}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-base font-semibold text-white hover:bg-navy-800 sm:min-h-10 sm:text-sm">
              <Plus className="size-4" aria-hidden /> Nova tarefa
            </button>
          )}
        </div>
      </div>

      {quadros.length > 1 && (
        <div role="tablist" aria-label="Quadro" className="-mx-4 mt-5 flex snap-x gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          {quadros.map((q) => (
            <button key={q} type="button" role="tab" aria-selected={quadro === q} onClick={() => { setQuadro(q); setFiltros(FILTROS_VAZIOS); }}
              className={`inline-flex min-h-11 shrink-0 snap-start items-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-base font-medium transition sm:min-h-10 sm:text-sm ${
                quadro === q ? "bg-navy-900 text-white shadow-sm" : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-50"}`}>
              {QUADRO_LABEL[q]}
              {cards[q] && <span className={`rounded-full px-1.5 text-xs tabular-nums ${quadro === q ? "bg-white/15" : "bg-slate-100 text-slate-500"}`}>{cards[q]!.length}</span>}
            </button>
          ))}
        </div>
      )}

      {/* Barra de filtros estilo Projuris */}
      <div className="mt-4 grid gap-2 rounded-2xl border border-slate-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(4,minmax(0,1fr))_auto]">
        <label className="relative sm:col-span-2 lg:col-span-1">
          <span className="sr-only">Buscar</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input value={filtros.texto} onChange={(e) => muda("texto", e.target.value)} placeholder="Buscar por nome, telefone ou processo"
            className={`${campoFiltro} pl-9`} type="search" />
        </label>
        <select aria-label="Filtrar por advogado" value={filtros.advogado} onChange={(e) => muda("advogado", e.target.value)} className={campoFiltro}>
          <option value="">Todos os advogados</option>
          <option value="sem">Sem responsável</option>
          {responsaveis.map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
        </select>
        <select aria-label="Filtrar por área" value={filtros.area} onChange={(e) => muda("area", e.target.value)} className={campoFiltro}>
          <option value="">Todas as áreas</option>
          {Object.entries(AREAS_JURIDICAS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select aria-label="Filtrar por prioridade" value={filtros.prioridade} onChange={(e) => muda("prioridade", e.target.value as "" | PrioridadeKanban)} className={campoFiltro}>
          <option value="">Todas as prioridades</option>
          {(Object.keys(PRIORIDADE_INFO) as PrioridadeKanban[]).map((p) => <option key={p} value={p}>{PRIORIDADE_INFO[p].label}</option>)}
        </select>
        <select aria-label="Filtrar por prazo" value={filtros.prazo} onChange={(e) => muda("prazo", e.target.value as FiltrosKanban["prazo"])} className={campoFiltro}>
          <option value="">Todos os prazos</option>
          <option value="atrasado">Atrasados</option>
          <option value="hoje">Vence hoje</option>
          <option value="no_prazo">No prazo</option>
        </select>
        {filtrando && (
          <button type="button" onClick={() => setFiltros(FILTROS_VAZIOS)}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-base font-medium text-slate-600 hover:bg-slate-100 sm:min-h-10 sm:text-sm">
            <X className="size-4" aria-hidden /> Limpar
          </button>
        )}
      </div>
      {quadro === "comercial" && (
        <p className="mt-2 text-xs text-slate-500">
          No quadro comercial, o prazo é a data da próxima ação. Encerrados, perdidos e sem resposta aparecem por 90 dias.
          {filtrando && ` Mostrando ${visiveis.length} de ${lista.length}.`}
        </p>
      )}
      {quadro === "juridico" && filtrando && <p className="mt-2 text-xs text-slate-500">Mostrando {visiveis.length} de {lista.length}.</p>}

      {erro && (
        <p role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{erro}</span>
          <button type="button" onClick={() => setErro(null)} aria-label="Fechar aviso" className="-m-1 flex size-8 items-center justify-center rounded text-red-700 hover:bg-red-100"><X className="size-4" /></button>
        </p>
      )}

      <div className="mt-5">
        {!carregado ? (
          <div className="flex justify-center py-16" role="status"><LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden /><span className="sr-only">Carregando…</span></div>
        ) : (
          <KanbanBoard quadro={quadro} cards={visiveis} podeOperar={podeOperar} mostrarValor={quadro === "comercial" && podeOperar} agora={agora}
            onAbrir={setDetalhe} onMover={mover} onJornada={quadro === "comercial" ? (c) => setJornada(c.id) : undefined} />
        )}
      </div>

      {detalhe && (
        <KanbanDetalheModal key={`${detalhe.tipo}:${detalhe.id}`} card={detalhe} quadro={detalhe.tipo === "ficha" ? "comercial" : "juridico"}
          podeOperar={podeOperar} equipe={equipe} onFechar={() => setDetalhe(null)} onAlterado={carregar} onMover={mover}
          onJornada={detalhe.tipo === "ficha" ? () => setJornada(detalhe.id) : undefined} />
      )}
      {jornada && <JornadaLeadModal fichaId={jornada} onFechar={() => setJornada(null)} />}
      {novaTarefa && (
        <NovaTarefaModal equipe={equipe.length ? equipe : [{ id: perfil.id, nome: perfil.nome }]} fichas={fichas} euId={perfil.id}
          onFechar={() => setNovaTarefa(false)}
          onCriada={() => { setNovaTarefa(false); setQuadro("juridico"); setToast("Tarefa criada na esteira jurídica."); carregar(); }} />
      )}
      {perdido && (
        <MotivoPerdaModal nome={perdido.titulo} onFechar={() => setPerdido(null)}
          onConfirmar={async (motivo) => { await executarMovimento(perdido, "perdido", motivo); setPerdido(null); }} />
      )}
      {toast && <Toast mensagem={toast} onFechar={() => setToast(null)} />}
    </main>
  );
}
