"use client";

import { useEffect, useState, type FormEvent } from "react";
import { BellRing, CalendarOff, LoaderCircle, RotateCcw, Trash2 } from "lucide-react";
import {
  criarAusencia,
  listarAusencias,
  listarAvisos,
  removerAusencia,
  reenviarAviso,
  salvarPreferencias,
  statusAgora,
  type Ausencia,
  type AvisoReuniao,
  type Preferencias,
} from "@/lib/disponibilidade-grade";
import {
  CANAIS_REUNIAO,
  CANAL_REUNIAO_LABEL,
  STATUS_AGORA_INFO,
  localValido,
  normalizarWhatsapp,
  periodoDiaInteiro,
  type CanalReuniao,
  type StatusAgora,
} from "@/lib/disponibilidade-regras";
import { contemDocumentoPessoal } from "@/lib/leads";
import { deInputBrasilia, FUSO_BRASILIA } from "@/lib/datas";

const campo = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20";
const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const fmtDia = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, weekday: "short", day: "2-digit", month: "2-digit" });

/** Status ao vivo (atualiza a cada minuto). */
export function StatusAoVivo({ advogadoId }: { advogadoId: string }) {
  const [s, setS] = useState<{ id: string; status: StatusAgora | null } | null>(null);
  useEffect(() => {
    let atual = true;
    const ler = () => statusAgora(advogadoId).then((status) => atual && setS({ id: advogadoId, status }));
    void ler();
    const t = setInterval(() => void ler(), 60_000);
    return () => {
      atual = false;
      clearInterval(t);
    };
  }, [advogadoId]);
  const status = s?.id === advogadoId ? s.status : null;
  if (!status) return null;
  const info = STATUS_AGORA_INFO[status];
  return (
    <span role="status" aria-live="polite" className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset ${info.estilo}`}>
      <span className={`size-2 rounded-full ${info.ponto}`} aria-hidden /> {info.label}
    </span>
  );
}

/** Bloqueios pontuais (audiência, férias, compromisso fora do escritório). */
export function Bloqueios({ advogadoId, podeEditar, onAviso }: { advogadoId: string; podeEditar: boolean; onAviso: (m: string) => void }) {
  const [versao, setVersao] = useState(0);
  const [lista, setLista] = useState<{ chave: string; itens: Ausencia[] } | null>(null);
  const [titulo, setTitulo] = useState("");
  const [diaInteiro, setDiaInteiro] = useState(false);
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const chave = `${advogadoId}:${versao}`;

  useEffect(() => {
    let atual = true;
    listarAusencias(advogadoId).then((itens) => atual && setLista({ chave, itens }), () => atual && setLista({ chave, itens: [] }));
    return () => {
      atual = false;
    };
  }, [advogadoId, chave]);

  async function adicionar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    if (titulo.trim().length < 2) return setErro("Informe o motivo.");
    if (contemDocumentoPessoal(titulo)) return setErro("Não registre CPF/CNPJ no motivo.");
    let periodo: { inicio: Date; fim: Date } | null;
    if (diaInteiro) periodo = periodoDiaInteiro(de.slice(0, 10), (ate || de).slice(0, 10));
    else {
      // Horário de Brasília, qualquer que seja o fuso do aparelho.
      const inicio = deInputBrasilia(de);
      const fim = deInputBrasilia(ate);
      periodo = inicio && fim ? { inicio, fim } : null;
    }
    if (!periodo || !(periodo.fim > periodo.inicio)) return setErro("Confira o período: o fim precisa ser depois do início.");
    try {
      await criarAusencia(advogadoId, { titulo, ...periodo, dia_inteiro: diaInteiro });
      setTitulo("");
      setDe("");
      setAte("");
      onAviso("Bloqueio salvo.");
      setVersao((v) => v + 1);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao salvar.");
    }
  }

  const itens = lista?.chave === chave ? lista.itens : null;
  return (
    <section aria-label="Bloqueios e ausências" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><CalendarOff className="size-4 text-slate-500" aria-hidden /> Bloqueios / ausências</h2>
      {podeEditar && (
        <form onSubmit={adicionar} className="mt-3 grid gap-3 sm:grid-cols-2">
          <input className={`${campo} sm:col-span-2`} placeholder="Motivo (ex.: audiência, férias)" maxLength={120} value={titulo} onChange={(e) => setTitulo(e.target.value)} aria-label="Motivo" />
          <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
            <input type="checkbox" checked={diaInteiro} onChange={(e) => { setDiaInteiro(e.target.checked); setDe(""); setAte(""); }} className="size-4 rounded border-slate-300" /> Dia inteiro
          </label>
          <label className="text-xs text-slate-600">Início
            <input className={`${campo} mt-1`} type={diaInteiro ? "date" : "datetime-local"} value={de} onChange={(e) => setDe(e.target.value)} />
          </label>
          <label className="text-xs text-slate-600">Fim
            <input className={`${campo} mt-1`} type={diaInteiro ? "date" : "datetime-local"} value={ate} onChange={(e) => setAte(e.target.value)} />
          </label>
          {erro && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{erro}</p>}
          <button type="submit" className="justify-self-start rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800">Bloquear período</button>
        </form>
      )}
      <ul className="mt-4 space-y-2">
        {!itens ? <li><LoaderCircle className="size-4 animate-spin text-slate-400" aria-hidden /></li>
          : itens.length === 0 ? <li className="text-sm text-slate-500">Nenhum bloqueio ativo.</li>
          : itens.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium text-slate-800">{a.titulo}</span>
                <span className="block text-xs text-slate-500">
                  {a.dia_inteiro ? `${fmtDia.format(new Date(a.data_inicio))} até ${fmtDia.format(new Date(new Date(a.data_fim).getTime() - 1))} (dia inteiro)`
                    : `${fmt.format(new Date(a.data_inicio))} → ${fmt.format(new Date(a.data_fim))}`}
                </span>
              </span>
              {podeEditar && (
                <button type="button" aria-label={`Remover bloqueio ${a.titulo}`} className="rounded p-1.5 text-slate-400 hover:text-red-600"
                  onClick={() => void removerAusencia(a.id).then(() => setVersao((v) => v + 1), (e: unknown) => onAviso(e instanceof Error ? e.message : "Erro."))}>
                  <Trash2 className="size-4" />
                </button>
              )}
            </li>
          ))}
      </ul>
    </section>
  );
}

/** WhatsApp pessoal para avisos e canal/local padrão da reunião. */
export function PreferenciasNotificacao({ advogadoId, inicial, podeEditar, onAviso }: {
  advogadoId: string; inicial: Preferencias; podeEditar: boolean; onAviso: (m: string) => void;
}) {
  const [whats, setWhats] = useState(inicial.whatsapp_notificacao);
  const [canal, setCanal] = useState<CanalReuniao>(inicial.canal_reuniao_padrao);
  const [local, setLocal] = useState(inicial.local_ou_link_padrao);
  const [erro, setErro] = useState<string | null>(null);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    const numero = whats.trim() ? normalizarWhatsapp(whats) : null;
    if (whats.trim() && !numero) return setErro("WhatsApp: DDD + número (celular).");
    if (!localValido(local)) return setErro("Link ou endereço inválido (links só com https://).");
    setErro(null);
    try {
      await salvarPreferencias(advogadoId, { whatsapp: numero, canal, local });
      onAviso("Preferências salvas.");
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao salvar.");
    }
  }

  return (
    <form onSubmit={salvar} aria-label="Notificações e canal padrão" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><BellRing className="size-4 text-slate-500" aria-hidden /> Notificações &amp; canal padrão</h2>
      <p className="mt-1 text-xs text-slate-500">A cada reunião marcada ou confirmada (CRM ou bot), um aviso com data, cliente, área e local chega neste WhatsApp.</p>
      <div className="mt-3 grid gap-3">
        <label className="text-xs text-slate-600">WhatsApp pessoal para avisos
          <input className={`${campo} mt-1`} inputMode="tel" placeholder="66 99999-0000" value={whats} disabled={!podeEditar} onChange={(e) => setWhats(e.target.value)} />
        </label>
        <label className="text-xs text-slate-600">Canal padrão da reunião
          <select className={`${campo} mt-1`} value={canal} disabled={!podeEditar} onChange={(e) => setCanal(e.target.value as CanalReuniao)}>
            {CANAIS_REUNIAO.map((c) => <option key={c} value={c}>{CANAL_REUNIAO_LABEL[c]}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-600">Link da sala ou endereço do escritório
          <input className={`${campo} mt-1`} maxLength={300} placeholder="https://meet.google.com/… ou Rua …" value={local} disabled={!podeEditar} onChange={(e) => setLocal(e.target.value)} />
        </label>
      </div>
      {erro && <p role="alert" className="mt-2 text-sm text-red-700">{erro}</p>}
      {podeEditar && <button type="submit" className="mt-3 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800">Salvar preferências</button>}
    </form>
  );
}

const AVISO_INFO: Record<AvisoReuniao["status_envio"], { label: string; estilo: string }> = {
  pendente: { label: "Pendente", estilo: "bg-sky-50 text-sky-800 ring-sky-600/20" },
  enviado: { label: "Enviado", estilo: "bg-emerald-50 text-emerald-800 ring-emerald-600/20" },
  erro: { label: "Erro", estilo: "bg-red-50 text-red-800 ring-red-600/20" },
  sem_whatsapp_configurado: { label: "Sem WhatsApp", estilo: "bg-amber-50 text-amber-900 ring-amber-600/25" },
};

/** Últimos avisos de reunião, com reenvio manual. */
export function AvisosReuniao({ advogadoId, onAviso }: { advogadoId: string; onAviso: (m: string) => void }) {
  const [versao, setVersao] = useState(0);
  const [lista, setLista] = useState<{ chave: string; itens: AvisoReuniao[] } | null>(null);
  const chave = `${advogadoId}:${versao}`;
  useEffect(() => {
    let atual = true;
    listarAvisos(advogadoId).then((itens) => atual && setLista({ chave, itens }));
    return () => {
      atual = false;
    };
  }, [advogadoId, chave]);
  const itens = lista?.chave === chave ? lista.itens : null;
  if (!itens || itens.length === 0) return null;
  return (
    <section aria-label="Avisos de reunião" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-base font-semibold text-slate-900">Avisos de reunião no WhatsApp</h2>
      <ul className="mt-3 divide-y divide-slate-100">
        {itens.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
            <span className="text-slate-700">Reunião de {fmt.format(new Date(a.inicio))}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${AVISO_INFO[a.status_envio].estilo}`} title={a.erro_tecnico ?? undefined}>
              {AVISO_INFO[a.status_envio].label}
            </span>
            {a.status_envio !== "pendente" && new Date(a.inicio) > new Date() && (
              <button type="button" className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-navy-700 hover:text-navy-900"
                onClick={() => void reenviarAviso(a.id).then((s) => { onAviso(s === "pendente" ? "Aviso na fila de envio." : "Cadastre o WhatsApp para receber o aviso."); setVersao((v) => v + 1); },
                  (e: unknown) => onAviso(e instanceof Error ? e.message : "Erro."))}>
                <RotateCcw className="size-3.5" aria-hidden /> Reenviar
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
