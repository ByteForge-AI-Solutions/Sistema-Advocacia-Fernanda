"use client";

import { useEffect, useMemo, useState } from "react";
import { LoaderCircle, Play, RotateCcw } from "lucide-react";
import { listarDisparos, processarAgora, reprocessarDisparos, type Disparo } from "@/lib/marketing";
import { EVENTO_LABEL, PLATAFORMA_LABEL, STATUS_ENVIO_INFO, explicarErro } from "@/lib/marketing-regras";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtDataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const reprocessavel = (d: Disparo) => d.status_envio === "erro" || d.status_envio === "ignorado_sem_configuracao";

/** Fila de disparos (sem dado pessoal: plataforma, evento, status e código técnico). */
export function FilaDisparos({ versao, onAlterada, onAviso }: { versao: number; onAlterada: () => void; onAviso: (m: string) => void }) {
  const [dados, setDados] = useState<{ versao: number; lista: Disparo[]; erro: string | null } | null>(null);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [ocupado, setOcupado] = useState<"reprocessar" | "processar" | null>(null);
  const [erroAcao, setErroAcao] = useState<string | null>(null);

  useEffect(() => {
    let atual = true;
    listarDisparos().then(
      (lista) => atual && setDados({ versao, lista, erro: null }),
      (e: unknown) => atual && setDados({ versao, lista: [], erro: e instanceof Error ? e.message : "Erro ao carregar." }),
    );
    return () => {
      atual = false;
    };
  }, [versao]);

  const carregando = !dados || dados.versao !== versao;
  const lista = useMemo(() => dados?.lista ?? [], [dados]);
  const comProblema = useMemo(() => lista.filter(reprocessavel), [lista]);

  function alternar(id: string) {
    setSelecionados((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function reprocessar(ids: string[] | null) {
    setOcupado("reprocessar");
    setErroAcao(null);
    try {
      const n = await reprocessarDisparos(ids);
      setSelecionados(new Set());
      onAviso(n === 1 ? "1 disparo voltou para a fila." : `${n} disparos voltaram para a fila.`);
      onAlterada();
    } catch (e) {
      setErroAcao(e instanceof Error ? e.message : "Não foi possível reprocessar.");
    } finally {
      setOcupado(null);
    }
  }

  async function processar() {
    setOcupado("processar");
    setErroAcao(null);
    try {
      const r = await processarAgora();
      onAviso(`Processados ${r.processados}: ${r.enviados} enviados, ${r.erros} com erro, ${r.ignorados} sem configuração, ${r.reagendados} para depois.`);
      onAlterada();
    } catch (e) {
      setErroAcao(e instanceof Error ? e.message : "Não foi possível processar.");
    } finally {
      setOcupado(null);
    }
  }

  const botao = "inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition disabled:opacity-60";

  return (
    <div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" disabled={!!ocupado || selecionados.size === 0} onClick={() => void reprocessar([...selecionados])}
          className={`${botao} text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-slate-50`}>
          <RotateCcw className="size-4" aria-hidden /> Reprocessar selecionados ({selecionados.size})
        </button>
        <button type="button" disabled={!!ocupado || comProblema.length === 0} onClick={() => void reprocessar(null)}
          className={`${botao} text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-slate-50`}>
          <RotateCcw className="size-4" aria-hidden /> Reprocessar todos com erro
        </button>
        <button type="button" disabled={!!ocupado} onClick={() => void processar()} className={`${botao} bg-navy-900 font-semibold text-white hover:bg-navy-800`}>
          {ocupado === "processar" ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Play className="size-4" aria-hidden />} Processar agora
        </button>
      </div>
      {erroAcao && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{erroAcao}</p>}

      <div className="moldura-tabela mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        {carregando ? (
          <div className="flex justify-center py-10" role="status">
            <LoaderCircle className="size-5 animate-spin text-navy-700" aria-hidden />
            <span className="sr-only">Carregando disparos…</span>
          </div>
        ) : dados?.erro ? (
          <p className="p-5 text-sm text-red-800">{dados.erro}</p>
        ) : lista.length === 0 ? (
          <p className="p-5 text-sm text-slate-500">Nenhum disparo ainda. Eles aparecem quando um lead de anúncio é qualificado ou fecha contrato.</p>
        ) : (
          <table className="tabela-cartoes w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-10 px-3 py-2"><span className="sr-only">Selecionar</span></th>
                <th className="px-3 py-2">Plataforma</th>
                <th className="px-3 py-2">Evento</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Detalhe</th>
                <th className="px-3 py-2 text-right">Criado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lista.map((d) => (
                <tr key={d.id}>
                  <td className="px-3 py-2">
                    {reprocessavel(d) && (
                      <input type="checkbox" checked={selecionados.has(d.id)} onChange={() => alternar(d.id)}
                        aria-label={`Selecionar disparo ${EVENTO_LABEL[d.evento] ?? d.evento} (${PLATAFORMA_LABEL[d.plataforma]})`}
                        className="size-4 rounded border-slate-300" />
                    )}
                  </td>
                  <td className="cartao-titulo px-3 py-2 text-slate-700">
                    {PLATAFORMA_LABEL[d.plataforma] ?? d.plataforma}
                    <span className="md:hidden"> · {EVENTO_LABEL[d.evento] ?? d.evento}</span>
                  </td>
                  <td className="so-desktop px-3 py-2 text-slate-700">{EVENTO_LABEL[d.evento] ?? d.evento}</td>
                  <td data-label="Status" className="px-3 py-2">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_ENVIO_INFO[d.status_envio].estilo}`}>
                      {STATUS_ENVIO_INFO[d.status_envio].label}
                    </span>
                  </td>
                  <td data-label="Detalhe" className="px-3 py-2 text-xs text-slate-500" title={d.erro_tecnico ?? undefined}>
                    {d.status_envio === "enviado" && d.enviado_em ? `Enviado em ${fmtDataHora.format(new Date(d.enviado_em))}` : explicarErro(d.erro_tecnico)}
                    {d.tentativas > 1 ? ` · ${d.tentativas} tentativas` : ""}
                  </td>
                  <td data-label="Criado" className="px-3 py-2 text-right text-xs tabular-nums text-slate-500">{fmtDataHora.format(new Date(d.criado_em))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
