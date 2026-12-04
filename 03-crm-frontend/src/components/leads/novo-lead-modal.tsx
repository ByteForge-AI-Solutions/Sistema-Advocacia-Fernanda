"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CircleAlert, LoaderCircle, UserPlus, X } from "lucide-react";
import { OPCOES_AREA } from "@/lib/atendimento-manual";
import type { MembroEquipe } from "@/lib/advogados";
import { contemDocumentoPessoal } from "@/lib/leads";
import { adicionarLead } from "@/lib/leads-advogados";
import { CANAIS_LEAD, CANAL_LEAD_LABEL, validarNovoLead, type CanalLead, type ErrosNovoLead, type NovoLead } from "@/lib/leads-advogados-regras";

const campo =
  "mt-1.5 block w-full rounded-lg border bg-white px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-3 focus:ring-navy-500/15";

function Erro({ k, erros }: { k: keyof NovoLead; erros: ErrosNovoLead }) {
  return erros[k] ? <p id={`nl-${k}-erro`} className="mt-1 text-xs text-red-700">{erros[k]}</p> : null;
}

/**
 * "+ Adicionar lead" (v16). Chama só a RPC crm_adicionar_lead_advogado. O seletor de responsável
 * aparece para sócio e desenvolvedor; o banco força o próprio usuário para os demais cargos (e
 * para o desenvolvedor, cuja equipe visível é só ele mesmo).
 */
export function NovoLeadModal({ equipe, podeEscolher, advogadoInicial, meuId, onFechar, onCriado }: {
  equipe: MembroEquipe[];
  podeEscolher: boolean;
  advogadoInicial: string | null;
  meuId: string;
  onFechar: () => void;
  onCriado: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [dados, setDados] = useState<NovoLead>({
    nome: "", telefone: "", area: "", tipoCaso: "", canal: "manual", campanha: "", advogadoId: advogadoInicial ?? meuId,
  });
  const [erros, setErros] = useState<ErrosNovoLead>({});
  const [erroGeral, setErroGeral] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  const mudar = <K extends keyof NovoLead>(k: K, v: NovoLead[K]) => {
    setDados((a) => ({ ...a, [k]: v }));
    if (erros[k]) setErros((e) => ({ ...e, [k]: undefined }));
  };

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErroGeral(null);
    const encontrados = validarNovoLead(dados);
    // Verificação completa de CPF/CNPJ (dígitos verificadores), além do formato.
    if (!encontrados.nome && contemDocumentoPessoal(dados.nome)) encontrados.nome = "Não coloque CPF/CNPJ no nome (LGPD).";
    if (!encontrados.tipoCaso && contemDocumentoPessoal(dados.tipoCaso)) encontrados.tipoCaso = "Não registre CPF/CNPJ aqui (LGPD).";
    setErros(encontrados);
    if (Object.values(encontrados).some(Boolean)) return;
    setEnviando(true);
    try {
      await adicionarLead(dados, podeEscolher);
      onCriado();
    } catch (err) {
      setErroGeral(err instanceof Error ? err.message : "Não foi possível cadastrar o lead.");
    } finally {
      setEnviando(false);
    }
  }

  const borda = (k: keyof NovoLead) => (erros[k] ? "border-red-400" : "border-slate-300");

  return (
    <dialog ref={ref} onClose={onFechar} aria-labelledby="novo-lead-titulo"
      className="m-auto w-[calc(100%-1.5rem)] max-w-lg overflow-hidden rounded-2xl bg-white p-0 shadow-2xl ring-1 ring-slate-900/10 backdrop:bg-navy-950/60">
      <form onSubmit={(e) => void salvar(e)} noValidate className="flex max-h-[90dvh] flex-col">
        {/* Cabeçalho fixo */}
        <div className="shrink-0 border-b border-slate-100 px-5 pb-3 pt-5 sm:px-6">
        <div className="flex items-start justify-between gap-3">
          <h2 id="novo-lead-titulo" className="flex items-center gap-2 text-lg font-semibold text-navy-950">
            <UserPlus className="size-5 text-navy-700" aria-hidden /> Adicionar lead
          </h2>
          <button type="button" onClick={onFechar} aria-label="Fechar" className="-m-1.5 flex size-10 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 sm:m-0 sm:size-auto sm:p-1"><X className="size-4" /></button>
        </div>
        <p className="mt-1.5 text-sm text-slate-500">
          O lead entra na fila como &quot;Novo lead&quot;, com o primeiro contato para hoje. Não informe CPF/CNPJ aqui.
        </p>
        </div>
        {/* Corpo com rolagem (o teclado do celular não esconde os campos) */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6">
        <label htmlFor="nl-nome" className="mt-5 block text-sm font-medium text-slate-700">Nome do cliente <span className="text-red-600">*</span></label>
        <input id="nl-nome" value={dados.nome} onChange={(e) => mudar("nome", e.target.value)} maxLength={120} autoComplete="off" required
          aria-invalid={Boolean(erros.nome)} aria-describedby={erros.nome ? "nl-nome-erro" : undefined} className={`${campo} ${borda("nome")}`} />
        <Erro k="nome" erros={erros} />

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="nl-telefone" className="block text-sm font-medium text-slate-700">Telefone / WhatsApp <span className="text-red-600">*</span></label>
            <input id="nl-telefone" type="tel" inputMode="tel" value={dados.telefone} onChange={(e) => mudar("telefone", e.target.value)} maxLength={20}
              placeholder="(66) 99999-0000" autoComplete="off" required aria-invalid={Boolean(erros.telefone)}
              aria-describedby={erros.telefone ? "nl-telefone-erro" : undefined} className={`${campo} ${borda("telefone")}`} />
            <Erro k="telefone" erros={erros} />
          </div>
          <div>
            <label htmlFor="nl-area" className="block text-sm font-medium text-slate-700">Área jurídica <span className="text-red-600">*</span></label>
            <select id="nl-area" value={dados.area} onChange={(e) => mudar("area", e.target.value)} required aria-invalid={Boolean(erros.area)}
              aria-describedby={erros.area ? "nl-area-erro" : undefined} className={`${campo} ${borda("area")}`}>
              <option value="">Selecione…</option>
              {OPCOES_AREA.map((o) => <option key={o.valor} value={o.valor}>{o.label}</option>)}
            </select>
            <Erro k="area" erros={erros} />
          </div>
        </div>

        <label htmlFor="nl-tipo" className="mt-4 block text-sm font-medium text-slate-700">Tipo de caso <span className="font-normal text-slate-400">(opcional)</span></label>
        <input id="nl-tipo" value={dados.tipoCaso} onChange={(e) => mudar("tipoCaso", e.target.value)} maxLength={120} placeholder="Ex.: execução fiscal"
          aria-invalid={Boolean(erros.tipoCaso)} aria-describedby={erros.tipoCaso ? "nl-tipoCaso-erro" : undefined} className={`${campo} ${borda("tipoCaso")}`} />
        <Erro k="tipoCaso" erros={erros} />

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="nl-canal" className="block text-sm font-medium text-slate-700">Canal / origem</label>
            <select id="nl-canal" value={dados.canal} onChange={(e) => mudar("canal", e.target.value as CanalLead)} className={`${campo} ${borda("canal")}`}>
              {CANAIS_LEAD.map((c) => <option key={c} value={c}>{CANAL_LEAD_LABEL[c]}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="nl-campanha" className="block text-sm font-medium text-slate-700">Campanha <span className="font-normal text-slate-400">(opcional)</span></label>
            <input id="nl-campanha" value={dados.campanha} onChange={(e) => mudar("campanha", e.target.value)} maxLength={150} placeholder="utm_campaign"
              aria-invalid={Boolean(erros.campanha)} aria-describedby={erros.campanha ? "nl-campanha-erro" : undefined} className={`${campo} ${borda("campanha")}`} />
            <Erro k="campanha" erros={erros} />
          </div>
        </div>

        {podeEscolher && (
          <>
            <label htmlFor="nl-advogado" className="mt-4 block text-sm font-medium text-slate-700">Advogado responsável</label>
            <select id="nl-advogado" value={dados.advogadoId ?? meuId} onChange={(e) => mudar("advogadoId", e.target.value)} className={`${campo} border-slate-300`}>
              {equipe.map((m) => <option key={m.id} value={m.id}>{m.id === meuId ? `${m.nome} (você)` : m.nome}</option>)}
            </select>
          </>
        )}

        {erroGeral && (
          <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erroGeral}
          </p>
        )}
        </div>
        {/* Rodapé fixo, acima da barra de gestos do iPhone */}
        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-slate-100 px-5 pt-3 pb-safe sm:flex-row sm:justify-end sm:px-6 sm:pb-4">
          <button type="button" onClick={onFechar} className="min-h-11 rounded-lg px-4 py-2 text-sm font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-100 sm:min-h-0 sm:ring-0">Cancelar</button>
          <button type="submit" disabled={enviando}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-50 sm:min-h-0">
            {enviando && <LoaderCircle className="size-4 animate-spin" aria-hidden />} Adicionar lead
          </button>
        </div>
      </form>
    </dialog>
  );
}
