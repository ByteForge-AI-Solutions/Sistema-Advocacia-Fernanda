"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CircleAlert, LoaderCircle, Workflow, X } from "lucide-react";
import { deInputBrasilia, noDiaBrasilia, paraInputBrasilia } from "@/lib/datas";
import { ETAPAS, ETAPA_INFO, MOTIVOS_PERDA, MOTIVO_PERDA_LABEL, etapaAtiva, type EtapaFunil, type MotivoPerda } from "@/lib/funil";
import { contemDocumentoPessoal } from "@/lib/leads";
import { mudarEtapa, type LeadAdvogado } from "@/lib/leads-advogados";

const campo =
  "mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-3 focus:ring-navy-500/15";

/** Amanhã às 9h de Brasília. */
function amanhaNove(): Date {
  return noDiaBrasilia(new Date(), 1, 9);
}

/**
 * Troca rápida de etapa do funil (v16), pelo mesmo caminho do "Editar lead": fichas_clientes, com
 * próxima ação obrigatória para lead ativo e motivo para "Perdido" (o banco confere de novo).
 */
export function MudarEtapaModal({ lead, onFechar, onSalvo }: { lead: LeadAdvogado; onFechar: () => void; onSalvo: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [etapa, setEtapa] = useState<EtapaFunil>(lead.etapa);
  const [acao, setAcao] = useState("");
  const [quando, setQuando] = useState(paraInputBrasilia(amanhaNove()));
  const [motivo, setMotivo] = useState<MotivoPerda | "">("");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  const ativa = etapaAtiva(etapa);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    const texto = acao.replace(/\s+/g, " ").trim();
    const data = deInputBrasilia(quando);
    if (ativa && (!texto || !data)) return setErro("Lead ativo precisa de próxima ação e data (regra de ouro).");
    if (texto.length > 280) return setErro("Próxima ação: até 280 caracteres.");
    if (contemDocumentoPessoal(texto)) return setErro("Não registre CPF/CNPJ na próxima ação (LGPD).");
    if (etapa === "perdido" && !motivo) return setErro("Informe o motivo de perda.");
    setSalvando(true);
    try {
      await mudarEtapa(lead.ficha_id, {
        etapa, proximaAcao: ativa ? texto : null, proximaAcaoEm: ativa && data ? data.toISOString() : null, motivoPerda: motivo || null,
      });
      onSalvo();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível mudar a etapa.");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <dialog ref={ref} onClose={onFechar} aria-labelledby="mudar-etapa-titulo"
      className="m-auto w-[calc(100%-1.5rem)] max-w-md overflow-hidden rounded-2xl bg-white p-0 shadow-2xl ring-1 ring-slate-900/10 backdrop:bg-navy-950/60">
      <form onSubmit={(e) => void salvar(e)} noValidate className="flex max-h-[90dvh] flex-col">
        {/* Cabeçalho fixo */}
        <div className="shrink-0 border-b border-slate-100 px-5 pb-3 pt-5 sm:px-6">
        <div className="flex items-start justify-between gap-3">
          <h2 id="mudar-etapa-titulo" className="flex items-center gap-2 text-lg font-semibold text-navy-950">
            <Workflow className="size-5 text-navy-700" aria-hidden /> Mudar etapa
          </h2>
          <button type="button" onClick={onFechar} aria-label="Fechar" className="-m-1.5 flex size-10 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 sm:m-0 sm:size-auto sm:p-1"><X className="size-4" /></button>
        </div>
        <p className="mt-1 truncate text-sm text-slate-500">{lead.nome_cliente}</p>
        </div>
        {/* Corpo com rolagem (o teclado do celular não esconde os campos) */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6">
        <label htmlFor="me-etapa" className="mt-5 block text-sm font-medium text-slate-700">Etapa do funil</label>
        <select id="me-etapa" value={etapa} onChange={(e) => setEtapa(e.target.value as EtapaFunil)} className={campo}>
          {ETAPAS.map((x) => (
            <option key={x} value={x}>{ETAPA_INFO[x].numero ? `${ETAPA_INFO[x].numero}. ` : ""}{ETAPA_INFO[x].label}</option>
          ))}
        </select>
        <p className="mt-1 text-xs text-slate-500">Horário confirmado ou depois conta como qualificado; Cliente ativo conta como convertido.</p>

        {ativa && (
          <>
            <label htmlFor="me-acao" className="mt-4 block text-sm font-medium text-slate-700">Próxima ação <span className="text-red-600">*</span></label>
            <input id="me-acao" value={acao} onChange={(e) => setAcao(e.target.value)} maxLength={280} placeholder="Ex.: ligar para confirmar documentos" className={campo} />
            <label htmlFor="me-quando" className="mt-4 block text-sm font-medium text-slate-700">Quando <span className="text-red-600">*</span></label>
            <input id="me-quando" type="datetime-local" value={quando} onChange={(e) => setQuando(e.target.value)} className={campo} />
          </>
        )}
        {etapa === "perdido" && (
          <>
            <label htmlFor="me-motivo" className="mt-4 block text-sm font-medium text-slate-700">Motivo de perda <span className="text-red-600">*</span></label>
            <select id="me-motivo" value={motivo} onChange={(e) => setMotivo(e.target.value as MotivoPerda)} className={campo}>
              <option value="">Selecione…</option>
              {MOTIVOS_PERDA.map((m) => <option key={m} value={m}>{MOTIVO_PERDA_LABEL[m]}</option>)}
            </select>
          </>
        )}

        {erro && (
          <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erro}
          </p>
        )}
        </div>
        {/* Rodapé fixo, acima da barra de gestos do iPhone */}
        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-slate-100 px-5 pt-3 pb-safe sm:flex-row sm:justify-end sm:px-6 sm:pb-4">
          <button type="button" onClick={onFechar} className="min-h-11 rounded-lg px-4 py-2 text-sm font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-100 sm:min-h-0 sm:ring-0">Cancelar</button>
          <button type="submit" disabled={salvando}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-50 sm:min-h-0">
            {salvando && <LoaderCircle className="size-4 animate-spin" aria-hidden />} Salvar etapa
          </button>
        </div>
      </form>
    </dialog>
  );
}
