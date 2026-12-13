"use client";

import { CircleCheck, Clock, LoaderCircle, Pause, Play } from "lucide-react";
import {
  ACAO_LABEL,
  FUSO_OUTBOUND,
  STATUS_CAMPANHA_INFO,
  TIPO_CASO_INFO,
  acoesPermitidas,
  descreverJanela,
  fmtNum,
  formatarTaxa,
  taxaResposta,
  type AcaoCampanha,
  type CampanhaOutbound,
} from "@/lib/outbound-regras";

const ICONE_ACAO = { iniciar: Play, pausar: Pause, concluir: CircleCheck } as const;

function Barra({ valor, total }: { valor: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((valor / total) * 100)) : 0;
  return (
    <span className="mt-1 block h-1.5 w-24 overflow-hidden rounded-full bg-slate-100" aria-hidden>
      <span className="block h-full rounded-full bg-navy-600" style={{ width: `${pct}%` }} />
    </span>
  );
}

/** Acompanhamento: status, funil de envio (enviados → entregues → lidos → respostas) e ações. */
export function TabelaCampanhas({ campanhas, emAndamento, onAcao, somenteLeitura = false }: {
  campanhas: CampanhaOutbound[];
  /** Aba em modo somente leitura (prospeccao-controle.ts): sem botões de iniciar, pausar ou concluir. */
  somenteLeitura?: boolean;
  emAndamento: string | null; // id da campanha com ação em curso
  onAcao: (c: CampanhaOutbound, acao: AcaoCampanha) => void;
}) {
  if (!campanhas.length) {
    return <p className="px-6 py-12 text-center text-sm text-slate-500">Nenhuma campanha ainda. Crie a primeira acima.</p>;
  }
  return (
    <table className="tabela-cartoes w-full min-w-[1000px] text-sm">
      <thead>
        <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
          <th scope="col" className="px-3 py-2.5 font-medium">Campanha</th>
          <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
          <th scope="col" className="px-3 py-2.5 text-right font-medium">Leads</th>
          <th scope="col" className="px-3 py-2.5 text-right font-medium">Enviados</th>
          <th scope="col" className="px-3 py-2.5 text-right font-medium">Entregues</th>
          <th scope="col" className="px-3 py-2.5 text-right font-medium">Lidos</th>
          <th scope="col" className="px-3 py-2.5 text-right font-medium">Respostas</th>
          <th scope="col" className="px-3 py-2.5 text-right font-medium">Falhas</th>
          <th scope="col" className="px-3 py-2.5 text-right font-medium">Taxa</th>
          <th scope="col" className="px-3 py-2.5 font-medium"><span className="sr-only">Ações</span></th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {campanhas.map((c) => {
          const st = STATUS_CAMPANHA_INFO[c.status] ?? STATUS_CAMPANHA_INFO.rascunho;
          const ocupado = emAndamento === c.id;
          const janela = descreverJanela(c);
          const tipo = c.tipo_caso ? TIPO_CASO_INFO[c.tipo_caso] : null;
          return (
            <tr key={c.id}>
              <td className="cartao-titulo px-3 py-2.5">
                <span className="block font-medium text-slate-900">{c.nome}</span>
                <span className="block font-mono text-[11px] text-slate-500">{c.template_nome} · {c.template_idioma}</span>
                {tipo && (
                  <span className={`mt-1 mr-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${tipo.classe}`}
                    title="Área / tipo de caso da campanha">
                    {tipo.label}
                  </span>
                )}
                {janela && (
                  <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600"
                    title={`Janela de disparo no horário de Brasília (${FUSO_OUTBOUND})`}>
                    <Clock className="size-3" aria-hidden /> {janela} <span className="text-slate-500">(Brasília)</span>
                  </span>
                )}
              </td>
              <td data-label="Status" className="px-3 py-2.5">
                <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${st.classe}`}>{st.label}</span>
                {c.pausa_motivo && c.status === "pausada" && <span className="mt-1 block max-w-56 text-xs text-amber-800">{c.pausa_motivo}</span>}
              </td>
              <td data-label="Leads" className="px-3 py-2.5 text-right tabular-nums text-slate-700">{fmtNum.format(c.total_leads)}</td>
              <td data-label="Enviados" className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                {fmtNum.format(c.enviados)}
                <span className="flex justify-end"><Barra valor={c.enviados} total={c.total_leads} /></span>
              </td>
              <td data-label="Entregues" className="px-3 py-2.5 text-right tabular-nums text-slate-700">{fmtNum.format(c.entregues)}</td>
              <td data-label="Lidos" className="px-3 py-2.5 text-right tabular-nums text-slate-700">{fmtNum.format(c.lidos)}</td>
              <td data-label="Respostas" className="px-3 py-2.5 text-right font-medium tabular-nums text-slate-900">{fmtNum.format(c.respondidos)}</td>
              <td data-label="Falhas" className={`px-3 py-2.5 text-right tabular-nums ${c.falhas ? "text-red-700" : "text-slate-500"}`}>{fmtNum.format(c.falhas)}</td>
              <td data-label="Taxa" className="px-3 py-2.5 text-right tabular-nums text-slate-700">{formatarTaxa(taxaResposta(c.respondidos, c.enviados))}</td>
              <td className="px-3 py-2.5">
                <div className="flex flex-wrap justify-end gap-1.5">
                  {!somenteLeitura && acoesPermitidas(c.status).map((a) => {
                    const Icone = ICONE_ACAO[a];
                    return (
                      <button key={a} type="button" disabled={ocupado || emAndamento !== null} onClick={() => onAcao(c, a)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold ring-1 ring-inset disabled:opacity-60 ${
                          a === "iniciar" ? "bg-emerald-700 text-white ring-emerald-700 hover:bg-emerald-800" : "text-slate-700 ring-slate-200 hover:bg-slate-50"
                        }`}>
                        {ocupado ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <Icone className="size-3.5" aria-hidden />}
                        {ACAO_LABEL[a]}
                      </button>
                    );
                  })}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
