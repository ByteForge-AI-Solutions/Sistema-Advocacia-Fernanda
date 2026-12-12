"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert, LoaderCircle, Plus, X } from "lucide-react";
import { campoKanban } from "@/components/kanban/kanban-detalhe-modal";
import { AREAS_JURIDICAS, type MembroEquipe } from "@/lib/advogados";
import { deInputBrasilia } from "@/lib/datas";
import { MOTIVOS_PERDA, MOTIVO_PERDA_LABEL, type MotivoPerda } from "@/lib/funil";
import { COLUNAS_JURIDICAS, PRIORIDADE_INFO, validarTarefa, type NovaTarefa, type PrioridadeKanban } from "@/lib/kanban-regras";
import { criarTarefa } from "@/lib/kanban";

function Dialogo({ titulo, onFechar, children, rodape, onSubmit }: {
  titulo: string; onFechar: () => void; children: ReactNode; rodape: ReactNode; onSubmit: (e: FormEvent) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} onClose={onFechar} aria-label={titulo}
      className="m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-white p-0 shadow-2xl backdrop:bg-navy-950/60 sm:m-auto sm:h-auto sm:max-h-[90dvh] sm:w-[calc(100%-2rem)] sm:max-w-lg sm:rounded-2xl sm:ring-1 sm:ring-slate-900/10">
      <form onSubmit={onSubmit} noValidate className="flex h-full max-h-[100dvh] flex-col sm:max-h-[90dvh]">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-4 pb-3 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6 sm:pt-5">
          <h2 className="text-lg font-semibold text-navy-950">{titulo}</h2>
          <button type="button" onClick={onFechar} aria-label="Fechar" className="-mr-2 flex size-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><X className="size-5" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">{children}</div>
        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-slate-100 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:px-6 sm:pb-4">
          <button type="button" onClick={onFechar} className="min-h-11 rounded-lg px-4 py-2 text-base font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-100 sm:text-sm">Cancelar</button>
          {rodape}
        </div>
      </form>
    </dialog>
  );
}

function Erro({ texto }: { texto: string | null }) {
  return texto ? (
    <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {texto}</p>
  ) : null;
}

const rotulo = "block text-sm font-medium text-slate-700";

/** "+ Nova tarefa": card da esteira jurídica (a RPC confere responsável, ficha e texto de novo). */
export function NovaTarefaModal({ equipe, fichas, euId, onFechar, onCriada }: {
  equipe: MembroEquipe[];
  fichas: { id: string; nome: string }[];
  euId: string;
  onFechar: () => void;
  onCriada: () => void;
}) {
  const [t, setT] = useState<NovaTarefa>({
    titulo: "", descricao: "", area: "tributario", coluna: "triagem", prioridade: "media", prazo: "", numeroProcesso: "", advogadoId: euId, fichaId: "",
  });
  const [prazoLocal, setPrazoLocal] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const muda = <K extends keyof NovaTarefa>(k: K, v: NovaTarefa[K]) => setT((x) => ({ ...x, [k]: v }));

  async function salvar(e: FormEvent) {
    e.preventDefault();
    const problema = validarTarefa(t);
    if (problema) return setErro(problema);
    const prazo = prazoLocal ? deInputBrasilia(prazoLocal) : null;
    setErro(null);
    setSalvando(true);
    try {
      await criarTarefa({ ...t, prazo: prazo ? prazo.toISOString() : "" });
      onCriada();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível criar a tarefa.");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialogo titulo="Nova tarefa jurídica" onFechar={onFechar} onSubmit={(e) => void salvar(e)} rodape={
      <button type="submit" disabled={salvando}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-base font-semibold text-white hover:bg-navy-800 disabled:opacity-60 sm:text-sm">
        {salvando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />} Criar tarefa
      </button>
    }>
      <label className={rotulo}>Título <span className="text-red-600">*</span>
        <input value={t.titulo} maxLength={200} onChange={(e) => muda("titulo", e.target.value)} placeholder="Ex.: Elaborar embargos à execução" className={campoKanban} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={rotulo}>Coluna
          <select value={t.coluna} onChange={(e) => muda("coluna", e.target.value)} className={campoKanban}>
            {COLUNAS_JURIDICAS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label className={rotulo}>Prioridade
          <select value={t.prioridade} onChange={(e) => muda("prioridade", e.target.value as PrioridadeKanban)} className={campoKanban}>
            {(Object.keys(PRIORIDADE_INFO) as PrioridadeKanban[]).map((p) => <option key={p} value={p}>{PRIORIDADE_INFO[p].label}</option>)}
          </select>
        </label>
        <label className={rotulo}>Prazo fatal
          <input type="datetime-local" value={prazoLocal} onChange={(e) => setPrazoLocal(e.target.value)} className={campoKanban} />
        </label>
        <label className={rotulo}>Responsável <span className="text-red-600">*</span>
          <select value={t.advogadoId} onChange={(e) => muda("advogadoId", e.target.value)} className={campoKanban}>
            {equipe.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
          </select>
        </label>
        <label className={rotulo}>Área jurídica
          <select value={t.area} onChange={(e) => muda("area", e.target.value)} className={campoKanban}>
            {Object.entries(AREAS_JURIDICAS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className={rotulo}>Ficha do cliente (opcional)
          <select value={t.fichaId} onChange={(e) => muda("fichaId", e.target.value)} className={campoKanban}>
            <option value="">Nenhuma</option>
            {fichas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        </label>
      </div>
      <label className={rotulo}>Número do processo (CNJ)
        <input value={t.numeroProcesso} inputMode="numeric" maxLength={25} placeholder="0000000-00.0000.0.00.0000"
          onChange={(e) => muda("numeroProcesso", e.target.value)} className={`${campoKanban} font-mono`} />
      </label>
      <label className={rotulo}>Descrição
        <textarea rows={3} value={t.descricao} maxLength={2000} onChange={(e) => muda("descricao", e.target.value)} className={campoKanban} />
      </label>
      <Erro texto={erro} />
    </Dialogo>
  );
}

/** Soltar uma ficha em "Perdido" pede o motivo (o banco exige: CHECK fichas_perdido_exige_motivo). */
export function MotivoPerdaModal({ nome, onFechar, onConfirmar }: {
  nome: string; onFechar: () => void; onConfirmar: (motivo: MotivoPerda) => Promise<void>;
}) {
  const [motivo, setMotivo] = useState<MotivoPerda | "">("");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  return (
    <Dialogo titulo="Marcar como perdido" onFechar={onFechar} onSubmit={(e) => {
      e.preventDefault();
      if (!motivo) return setErro("Informe o motivo de perda.");
      setSalvando(true);
      onConfirmar(motivo).catch((err: unknown) => { setErro(err instanceof Error ? err.message : "Não foi possível mover."); setSalvando(false); });
    }} rodape={
      <button type="submit" disabled={salvando}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-red-700 px-4 py-2 text-base font-semibold text-white hover:bg-red-800 disabled:opacity-60 sm:text-sm">
        {salvando && <LoaderCircle className="size-4 animate-spin" aria-hidden />} Mover para Perdido
      </button>
    }>
      <p className="text-sm text-slate-600">{nome}</p>
      <label className={rotulo}>Motivo de perda <span className="text-red-600">*</span>
        <select value={motivo} onChange={(e) => setMotivo(e.target.value as MotivoPerda)} className={campoKanban}>
          <option value="">Selecione…</option>
          {MOTIVOS_PERDA.map((m) => <option key={m} value={m}>{MOTIVO_PERDA_LABEL[m]}</option>)}
        </select>
      </label>
      <Erro texto={erro} />
    </Dialogo>
  );
}
