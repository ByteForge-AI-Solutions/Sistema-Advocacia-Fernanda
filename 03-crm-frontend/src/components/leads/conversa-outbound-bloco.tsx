"use client";

import { useEffect, useState } from "react";
import { Bot, CircleAlert, LoaderCircle, MessagesSquare } from "lucide-react";
import { ConversaMensagens } from "@/components/prospeccao-outbound/conversa-mensagens";
import { carregarConversaOutbound, type ConversaOutbound } from "@/lib/outbound-conversa";
import { ORIGEM_AVISO_LABEL } from "@/lib/outbound-regras";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtDataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * Bloco "4. Conversa da prospecção" da Jornada (v23): resumo da qualificação feito pela Cláudia (IA) e a
 * conversa completa no WhatsApp. Some quando a ficha não tem prospecção outbound (ou o usuário não
 * enxerga: o RLS não devolve nada para o marketing digital).
 */
export function ConversaOutboundBloco({ fichaId, outbound }: { fichaId: string; outbound: boolean }) {
  const [estado, setEstado] = useState<{ id: string; c: ConversaOutbound | null; erro: string | null } | null>(null);

  useEffect(() => {
    let atual = true;
    carregarConversaOutbound(fichaId).then(
      (c) => atual && setEstado({ id: fichaId, c, erro: null }),
      (e: unknown) => atual && setEstado({ id: fichaId, c: null, erro: e instanceof Error ? e.message : "Erro ao carregar." }),
    );
    return () => {
      atual = false;
    };
  }, [fichaId]);

  const e = estado?.id === fichaId ? estado : null;
  const c = e?.c ?? null;
  const vazio = !c || (c.mensagens.length === 0 && c.leads.length === 0);
  if (e && !e.erro && vazio) return null; // ficha sem prospecção outbound
  if (!e && !outbound) return null; // não pisca o bloco em fichas de outra origem

  const resumo = c?.leads.find((l) => l.resumo_qualificacao) ?? null;
  const aviso = c?.leads[0] ?? null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-navy-950">
        <MessagesSquare className="size-4 text-navy-700" aria-hidden />4. Conversa da prospecção (WhatsApp)
      </h3>
      {!e ? (
        <div className="flex justify-center py-6" role="status"><LoaderCircle className="size-5 animate-spin text-navy-700" aria-hidden /><span className="sr-only">Carregando…</span></div>
      ) : e.erro ? (
        <p role="alert" className="mt-2 flex items-start gap-2 text-sm text-red-700"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {e.erro}</p>
      ) : c && (
        <>
          {aviso && (
            <p className="mt-2 text-xs text-slate-500">
              {aviso.origem ? ORIGEM_AVISO_LABEL[aviso.origem] ?? aviso.origem : "Aviso do Motor Outbound"}
              {aviso.campanha_nome ? ` · campanha "${aviso.campanha_nome}"` : ""} · último aviso em {fmtDataHora.format(new Date(aviso.atualizado_em))}
              {aviso.recebimentos > 1 ? ` (${aviso.recebimentos} avisos)` : ""}
            </p>
          )}
          {resumo?.resumo_qualificacao && (
            <div className="mt-3 rounded-lg bg-violet-50 p-3 ring-1 ring-inset ring-violet-200">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-violet-900"><Bot className="size-3.5" aria-hidden /> Resumo da qualificação — Cláudia (IA)</p>
              <p className="mt-1 whitespace-pre-line text-sm text-violet-950">{resumo.resumo_qualificacao}</p>
              <p className="mt-1.5 text-[11px] text-violet-800">Gerado por IA a partir da conversa: confirme os fatos com o cliente antes de orientar.</p>
            </div>
          )}
          <div className="mt-3 max-h-96 overflow-y-auto overscroll-contain rounded-lg bg-slate-50 p-3">
            <ConversaMensagens mensagens={c.mensagens} />
          </div>
          {!c.completa && <p className="mt-2 text-xs text-slate-500">Aplique a migração v23 para ver a conversa completa com a IA e o resumo da qualificação.</p>}
        </>
      )}
    </section>
  );
}
