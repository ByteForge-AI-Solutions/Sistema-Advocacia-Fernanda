"use client";

import { useState } from "react";
import { Copy, LoaderCircle, Save } from "lucide-react";
import { salvarGrade, type Grade } from "@/lib/disponibilidade-grade";
import { DIAS_SEMANA, DIAS_UTEIS, copiarParaDiasUteis, validarGrade, type DiaGrade } from "@/lib/disponibilidade-regras";

const hora = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20 disabled:bg-slate-50 disabled:text-slate-400";

/** Grade semanal (segunda a domingo) com pausa de almoço livre por dia. */
export function GradeSemanal({ advogadoId, inicial, podeEditar, onSalvo }: {
  advogadoId: string;
  inicial: Grade;
  podeEditar: boolean;
  onSalvo: (m: string) => void;
}) {
  const [g, setG] = useState<Grade>(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const mudaDia = (dia: number, p: Partial<DiaGrade>) => setG((x) => ({ ...x, dias: x.dias.map((d) => (d.dia_semana === dia ? { ...d, ...p } : d)) }));

  async function salvar() {
    const problema = validarGrade(g.dias);
    if (problema) {
      setErro(problema);
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      await salvarGrade(advogadoId, g);
      onSalvo("Grade salva. O bot e a agenda já usam os novos horários.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section aria-label="Grade semanal" className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Grade semanal</h2>
          <p className="text-xs text-slate-500">Horário de Brasília. Fora da grade, no almoço ou em bloqueio, o bot não oferece e a agenda não aceita reunião com cliente.</p>
        </div>
        {!g.configurada && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 ring-1 ring-amber-300">Ainda não configurada</span>}
      </div>
      <ul className="divide-y divide-slate-100">
        {DIAS_SEMANA.map(({ dia, nome }) => {
          const d = g.dias.find((x) => x.dia_semana === dia)!;
          return (
            <li key={dia} className="grid gap-3 px-5 py-3 md:grid-cols-[170px_1fr] md:items-center">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <input type="checkbox" checked={d.ativo} disabled={!podeEditar} onChange={(e) => mudaDia(dia, { ativo: e.target.checked })} className="size-4 rounded border-slate-300" />
                {nome}
                <span className="sr-only">: atende neste dia</span>
              </label>
              {!d.ativo ? (
                <p className="text-sm text-slate-400">Não atende neste dia</p>
              ) : (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <label className="flex items-center gap-1.5 text-xs text-slate-600">Entrada
                    <input type="time" className={hora} value={d.hora_inicio} disabled={!podeEditar} onChange={(e) => mudaDia(dia, { hora_inicio: e.target.value })} />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-slate-600">Saída
                    <input type="time" className={hora} value={d.hora_fim} disabled={!podeEditar} onChange={(e) => mudaDia(dia, { hora_fim: e.target.value })} />
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <input type="checkbox" role="switch" aria-checked={d.tem_pausa_almoco} checked={d.tem_pausa_almoco} disabled={!podeEditar}
                      onChange={(e) => mudaDia(dia, { tem_pausa_almoco: e.target.checked })} className="size-4 rounded border-slate-300" />
                    Pausa para almoço
                  </label>
                  {d.tem_pausa_almoco ? (
                    <>
                      <label className="flex items-center gap-1.5 text-xs text-slate-600">Início do almoço
                        <input type="time" className={hora} value={d.almoco_inicio} disabled={!podeEditar} onChange={(e) => mudaDia(dia, { almoco_inicio: e.target.value })} />
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-slate-600">Fim do almoço
                        <input type="time" className={hora} value={d.almoco_fim} disabled={!podeEditar} onChange={(e) => mudaDia(dia, { almoco_fim: e.target.value })} />
                      </label>
                    </>
                  ) : (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-600">Atendimento contínuo (sem pausa)</span>
                  )}
                  {podeEditar && DIAS_UTEIS.includes(dia) && (
                    <button type="button" onClick={() => setG((x) => ({ ...x, dias: copiarParaDiasUteis(x.dias, dia) }))}
                      className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-navy-700 hover:text-navy-900">
                      <Copy className="size-3.5" aria-hidden /> Copiar horário para os outros dias úteis
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-end gap-4 border-t border-slate-100 px-5 py-4">
        <label className="text-xs text-slate-600">Duração da reunião (min)
          <input type="number" min={10} max={480} step={5} className={`${hora} mt-1 block w-28`} value={g.duracao_reuniao_min} disabled={!podeEditar}
            onChange={(e) => setG((x) => ({ ...x, duracao_reuniao_min: Math.trunc(e.target.valueAsNumber || 0) }))} />
        </label>
        <label className="text-xs text-slate-600">Máximo de reuniões por dia
          <input type="number" min={1} max={30} className={`${hora} mt-1 block w-28`} value={g.max_reunioes_dia} disabled={!podeEditar}
            onChange={(e) => setG((x) => ({ ...x, max_reunioes_dia: Math.trunc(e.target.valueAsNumber || 0) }))} />
        </label>
        {erro && <p role="alert" className="text-sm text-red-700">{erro}</p>}
        {podeEditar ? (
          <button type="button" onClick={() => void salvar()} disabled={salvando}
            className="ml-auto inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
            {salvando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Save className="size-4" aria-hidden />} Salvar grade
          </button>
        ) : (
          <p className="ml-auto text-xs text-slate-500">Somente leitura: a grade é editada pelo próprio titular ou por um sócio.</p>
        )}
      </div>
    </section>
  );
}
