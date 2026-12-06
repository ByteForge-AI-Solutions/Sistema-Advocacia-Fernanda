"use client";

import { useState } from "react";
import { KanbanCard, fmtValor } from "@/components/kanban/kanban-card";
import { agruparPorColuna, colunasDo, resumoColuna, type CardKanban, type Quadro } from "@/lib/kanban-regras";

/**
 * Colunas do quadro com arrastar e soltar nativo (HTML5, sem biblioteca). No celular, as colunas
 * rolam na horizontal com encaixe (snap) e o card tem o seletor "Mover etapa".
 */
export function KanbanBoard({ quadro, cards, podeOperar, mostrarValor, agora, onAbrir, onMover, onJornada }: {
  quadro: Quadro;
  cards: CardKanban[];
  podeOperar: boolean;
  mostrarValor: boolean;
  agora: Date;
  onAbrir: (card: CardKanban) => void;
  onMover: (card: CardKanban, destino: string) => void;
  onJornada?: (card: CardKanban) => void;
}) {
  const [alvo, setAlvo] = useState<string | null>(null);
  const [arrastando, setArrastando] = useState(false);
  const colunas = colunasDo(quadro);
  const grupos = agruparPorColuna(cards, colunas, agora);
  const porId = new Map(cards.map((c) => [`${c.tipo}:${c.id}`, c]));

  function soltar(e: React.DragEvent, coluna: string) {
    e.preventDefault();
    setAlvo(null);
    setArrastando(false);
    try {
      const d = JSON.parse(e.dataTransfer.getData("application/x-kanban")) as { tipo: string; id: string };
      const card = porId.get(`${d.tipo}:${d.id}`);
      if (card && card.coluna !== coluna) onMover(card, coluna);
    } catch {
      // arrasto de outra origem (texto, arquivo): ignora
    }
  }

  return (
    <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain px-4 pb-4 sm:mx-0 sm:snap-none sm:px-0"
      role="list" aria-label="Colunas do quadro">
      {colunas.map((col) => {
        const lista = grupos.get(col.id) ?? [];
        const r = resumoColuna(lista, agora);
        const destacado = podeOperar && alvo === col.id;
        return (
          <section key={col.id} role="listitem" aria-label={`${col.label}: ${r.total} card(s)`}
            onDragOver={podeOperar ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (alvo !== col.id) setAlvo(col.id); } : undefined}
            onDragLeave={podeOperar ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAlvo(null); } : undefined}
            onDrop={podeOperar ? (e) => soltar(e, col.id) : undefined}
            className={`flex w-[85vw] max-w-[20rem] shrink-0 snap-start flex-col rounded-2xl p-2 transition sm:w-72 ${
              destacado ? "bg-navy-100 ring-2 ring-navy-400" : arrastando && podeOperar ? "bg-slate-100 ring-1 ring-dashed ring-slate-300" : "bg-slate-100"
            }`}>
            <header className="flex items-center justify-between gap-2 px-1.5 pb-2 pt-1">
              <h2 className="min-w-0 truncate text-sm font-semibold text-slate-800">{col.label}</h2>
              <span className="flex shrink-0 items-center gap-1.5">
                {r.atrasados > 0 && (
                  <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold text-red-800" title="Atrasados">{r.atrasados}!</span>
                )}
                <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200">{r.total}</span>
              </span>
            </header>
            {mostrarValor && r.valor !== null && r.valor > 0 && (
              <p className="-mt-1 px-1.5 pb-2 text-xs text-slate-500">Contratado: <span className="font-medium text-slate-700">{fmtValor.format(r.valor)}</span></p>
            )}
            <div className="flex min-h-24 flex-col gap-2">
              {lista.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-300 px-3 py-6 text-center text-xs text-slate-400">
                  {podeOperar ? "Arraste um card para cá" : "Nenhum card"}
                </p>
              ) : lista.map((card) => (
                <KanbanCard key={`${card.tipo}:${card.id}`} card={card} quadro={quadro} podeOperar={podeOperar} agora={agora}
                  onAbrir={() => onAbrir(card)} onMover={(d) => onMover(card, d)} onArrastar={setArrastando}
                  onJornada={onJornada && card.tipo === "ficha" ? () => onJornada(card) : undefined} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
