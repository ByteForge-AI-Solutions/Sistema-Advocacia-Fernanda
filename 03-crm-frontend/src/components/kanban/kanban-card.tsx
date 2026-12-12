"use client";

import { CalendarClock, ListChecks, Route, Scale } from "lucide-react";
import { AREAS_JURIDICAS, isAreaJuridica } from "@/lib/advogados";
import { PRIORIDADE_DIAGNOSTICO_INFO } from "@/lib/qualificacao-regras";
import {
  PRIORIDADE_INFO, STATUS_PRAZO_INFO, colunasDo, iniciais, statusPrazo, type CardKanban, type Quadro,
} from "@/lib/kanban-regras";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtPrazo = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
export const fmtValor = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

/**
 * Cartão do Kanban. Arrastar (desktop) ou "Mover etapa" (celular, teclado e leitor de tela): o mesmo
 * caminho, a RPC crm_kanban_mover_card. Só leitura: sem arrastar nem seletor.
 */
export function KanbanCard({ card, quadro, podeOperar, agora, onAbrir, onMover, onJornada, onArrastar }: {
  card: CardKanban;
  quadro: Quadro;
  podeOperar: boolean;
  agora: Date;
  onAbrir: () => void;
  onMover: (destino: string) => void;
  onJornada?: () => void;
  onArrastar: (ativo: boolean) => void;
}) {
  const st = statusPrazo(card.prazo, card.coluna, agora);
  const infoPrazo = STATUS_PRAZO_INFO[st];
  const pri = PRIORIDADE_INFO[card.prioridade];

  return (
    <article
      draggable={podeOperar}
      onDragStart={(e) => {
        e.dataTransfer.setData("application/x-kanban", JSON.stringify({ tipo: card.tipo, id: card.id, coluna: card.coluna }));
        e.dataTransfer.effectAllowed = "move";
        onArrastar(true);
      }}
      onDragEnd={() => onArrastar(false)}
      className={`group rounded-xl border bg-white p-3 shadow-sm transition hover:shadow-md ${
        st === "atrasado" ? "border-red-200" : st === "hoje" ? "border-amber-200" : "border-slate-200"
      } ${podeOperar ? "cursor-grab active:cursor-grabbing" : ""}`}
    >
      <button type="button" onClick={onAbrir} className="block w-full min-w-0 text-left">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 break-words text-sm font-semibold text-navy-950">{card.titulo}</h3>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${pri.estilo}`}>{pri.label}</span>
        </div>
        {card.subtitulo && <p className="mt-0.5 truncate text-xs text-slate-500">{card.subtitulo}</p>}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
            {isAreaJuridica(card.area) ? AREAS_JURIDICAS[card.area] : card.area}
          </span>
          {card.classificacao && card.prioridadeDiagnostico && (
            <span className={`max-w-full truncate rounded px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${PRIORIDADE_DIAGNOSTICO_INFO[card.prioridadeDiagnostico].estilo}`}
              title={card.classificacao}>
              {card.classificacao}
            </span>
          )}
        </div>

        {card.numeroProcesso && (
          <p className="mt-2 flex items-center gap-1 break-all font-mono text-[11px] text-slate-600">
            <Scale className="size-3 shrink-0" aria-hidden /> {card.numeroProcesso}
          </p>
        )}

        <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
          <span className={`inline-flex min-w-0 items-center gap-1.5 ${infoPrazo.texto}`}>
            <span className={`size-2 shrink-0 rounded-full ${infoPrazo.ponto}`} aria-hidden />
            <CalendarClock className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">
              {card.prazo ? fmtPrazo.format(new Date(card.prazo)) : "Sem prazo"}
              <span className="sr-only"> ({infoPrazo.label})</span>
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {card.checklistTotal > 0 && (
              <span className={`inline-flex items-center gap-1 ${card.checklistFeitos === card.checklistTotal ? "text-emerald-700" : "text-slate-500"}`}
                title="Checklist">
                <ListChecks className="size-3.5" aria-hidden /> {card.checklistFeitos}/{card.checklistTotal}
              </span>
            )}
            {card.valor !== null && card.valor > 0 && <span className="font-medium text-slate-700">{fmtValor.format(card.valor)}</span>}
            <span className="flex size-6 items-center justify-center rounded-full bg-navy-100 text-[10px] font-semibold text-navy-800"
              title={card.advogadoNome ?? "Sem responsável"} aria-label={`Responsável: ${card.advogadoNome ?? "sem responsável"}`}>
              {iniciais(card.advogadoNome)}
            </span>
          </span>
        </div>
      </button>

      {(podeOperar || onJornada) && (
        <div className="mt-2.5 flex items-center gap-2 border-t border-slate-100 pt-2">
          {podeOperar && (
            <select
              value={card.coluna}
              onChange={(e) => onMover(e.target.value)}
              aria-label={`Mover etapa de ${card.titulo}`}
              className="min-h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-base text-slate-700 sm:min-h-0 sm:text-xs"
            >
              {colunasDo(quadro).map((c) => <option key={c.id} value={c.id}>{c.id === card.coluna ? `Mover etapa: ${c.label}` : c.label}</option>)}
            </select>
          )}
          {onJornada && (
            <button type="button" onClick={onJornada}
              className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-base font-medium text-navy-700 ring-1 ring-inset ring-navy-200 hover:bg-navy-50 sm:min-h-0 sm:text-xs">
              <Route className="size-3.5" aria-hidden /> Jornada
            </button>
          )}
        </div>
      )}
    </article>
  );
}
