"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import { listarRespostas, type Resposta } from "@/lib/formularios";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Respostas individuais (nome, telefone, respostas): só sócio. O RLS também nega aos demais. */
export function RespostasFormulario({ formularioId, titulo, onFechar }: { formularioId: string; titulo: string; onFechar: () => void }) {
  const [dados, setDados] = useState<{ respostas: Resposta[]; perguntas: Map<string, string> } | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let atual = true;
    listarRespostas(formularioId).then((d) => atual && setDados(d), (e: unknown) => atual && setErro(e instanceof Error ? e.message : "Erro."));
    return () => {
      atual = false;
    };
  }, [formularioId]);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true" aria-label={`Respostas de ${titulo}`}>
      <div className="flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="text-base font-semibold text-slate-900">Respostas · {titulo}</h2>
          <button type="button" onClick={onFechar} aria-label="Fechar" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="size-5" /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {erro ? <p className="text-sm text-red-800">{erro}</p> : !dados ? (
            <div className="flex justify-center py-10"><LoaderCircle className="size-5 animate-spin text-navy-700" aria-hidden /></div>
          ) : dados.respostas.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhuma resposta enviada ainda.</p>
          ) : (
            <ul className="space-y-3">
              {dados.respostas.map((r) => (
                <li key={r.id} className="rounded-lg border border-slate-200 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium text-slate-900">{r.nome_lead ?? "—"} <span className="text-sm font-normal text-slate-500">· {r.telefone_lead ?? "sem telefone"}</span></p>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${r.status_submissao === "qualificado" ? "bg-emerald-50 text-emerald-800 ring-emerald-600/20" : "bg-slate-100 text-slate-700 ring-slate-500/20"}`}>
                      {r.status_submissao === "qualificado" ? "Qualificado" : "Não qualificado"}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{fmt.format(new Date(r.criado_em))}{r.utm_campaign ? ` · campanha ${r.utm_campaign}` : ""}{r.ficha_id ? " · virou ficha no CRM" : ""}</p>
                  <dl className="mt-2 space-y-1 text-sm">
                    {Object.entries(r.respostas ?? {}).filter(([k]) => dados.perguntas.has(k)).map(([k, v]) => (
                      <div key={k}><dt className="inline text-slate-500">{dados.perguntas.get(k)}: </dt><dd className="inline whitespace-pre-line text-slate-800">{v}</dd></div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
