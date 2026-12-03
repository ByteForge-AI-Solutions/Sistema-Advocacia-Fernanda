"use client";

import { useEffect, useState } from "react";
import { ClipboardList, Copy, ExternalLink, FlaskConical, ListChecks, LoaderCircle, Plus, Settings2, Trash2 } from "lucide-react";
import { EditorFormulario } from "@/components/marketing/formularios/editor-formulario";
import { RespostasFormulario } from "@/components/marketing/formularios/respostas-formulario";
import { AREAS_JURIDICAS, isAreaJuridica } from "@/lib/advogados";
import { carregarFormulario, excluirFormulario, listarFormularios, type ResumoFormulario } from "@/lib/formularios";
import { advogadosDeCampanha } from "@/lib/leads-advogados";
import { STATUS_FORMULARIO_INFO, conversao, formularioVazio, type FormularioEdicao } from "@/lib/formularios-regras";

const fmtNum = new Intl.NumberFormat("pt-BR");
const fmtPct = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });

function Indicador({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 text-center">
      <p className="text-xl font-semibold tabular-nums text-slate-900">{valor}</p>
      <p className="text-[11px] uppercase tracking-wide text-slate-500">{rotulo}</p>
    </div>
  );
}

/**
 * Aba "Formulários & Campanhas" (v14). Sócio e marketing criam e configuram; métricas só
 * agregadas. "Respostas" (dados pessoais) só aparece para o sócio.
 */
export function ListaFormularios({ ehSocio, onAviso }: { ehSocio: boolean; onAviso: (m: string) => void }) {
  const [versao, setVersao] = useState(0);
  const [dados, setDados] = useState<{ versao: number; lista: ResumoFormulario[]; erro: string | null } | null>(null);
  const [editando, setEditando] = useState<FormularioEdicao | null>(null);
  const [abrindo, setAbrindo] = useState<string | null>(null);
  const [respostas, setRespostas] = useState<ResumoFormulario | null>(null);
  // v16: só o sócio define o advogado padrão do formulário (e lê a equipe para os links ?adv=).
  const [advogados, setAdvogados] = useState<{ id: string; nome: string; slug: string | null }[] | undefined>(undefined);

  useEffect(() => {
    if (!ehSocio) return;
    let atual = true;
    advogadosDeCampanha().then((a) => atual && setAdvogados(a));
    return () => {
      atual = false;
    };
  }, [ehSocio]);

  useEffect(() => {
    let atual = true;
    listarFormularios().then(
      (lista) => atual && setDados({ versao, lista, erro: null }),
      (e: unknown) => atual && setDados({ versao, lista: [], erro: e instanceof Error ? e.message : "Erro ao carregar." }),
    );
    return () => {
      atual = false;
    };
  }, [versao]);

  const recarregar = () => setVersao((v) => v + 1);
  const link = (slug: string) => `${window.location.origin}/f/${slug}`;

  async function configurar(id: string) {
    setAbrindo(id);
    try {
      setEditando(await carregarFormulario(id));
    } catch (e) {
      onAviso(e instanceof Error ? e.message : "Não foi possível abrir.");
    } finally {
      setAbrindo(null);
    }
  }

  async function excluir(f: ResumoFormulario) {
    if (!window.confirm(`Excluir o formulário "${f.titulo}"? Esta ação não pode ser desfeita.`)) return;
    try {
      await excluirFormulario(f.id);
      onAviso("Formulário excluído.");
      recarregar();
    } catch (e) {
      onAviso(e instanceof Error ? e.message : "Não foi possível excluir.");
    }
  }

  const carregando = !dados || dados.versao !== versao;
  const botaoAcao = "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-navy-800 ring-1 ring-inset ring-navy-200 transition hover:bg-navy-50";

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">Formulários de pré-qualificação para anúncios e landing pages.</p>
        <button type="button" onClick={() => setEditando(formularioVazio())}
          className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-navy-800">
          <Plus className="size-4" aria-hidden /> Criar nova campanha / formulário
        </button>
      </div>

      <div className="mt-5">
        {carregando ? (
          <div className="flex justify-center py-16" role="status"><LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden /><span className="sr-only">Carregando…</span></div>
        ) : dados.erro ? (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">{dados.erro}</p>
        ) : dados.lista.length === 0 ? (
          <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
            <ClipboardList className="size-8 text-slate-300" aria-hidden />
            <p className="mt-3 text-sm font-medium text-slate-700">Nenhum formulário ainda</p>
          </div>
        ) : (
          <ul className="grid gap-4 lg:grid-cols-2">
            {dados.lista.map((f) => {
              const st = STATUS_FORMULARIO_INFO[f.status];
              const conv = conversao(f.metricas.qualificados, f.metricas.visitas);
              return (
                <li key={f.id} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-semibold text-slate-900">{f.titulo}</h3>
                      <p className="truncate text-xs text-slate-500">/f/{f.slug} · {isAreaJuridica(f.area_juridica) ? AREAS_JURIDICAS[f.area_juridica] : f.area_juridica} · {f.qtd_perguntas} pergunta{f.qtd_perguntas === 1 ? "" : "s"}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${st.estilo}`}>{st.label}</span>
                      {f.modo_teste && <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800"><FlaskConical className="size-3" aria-hidden />Modo teste</span>}
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-5 gap-2">
                    <Indicador rotulo="Visitas" valor={fmtNum.format(f.metricas.visitas)} />
                    <Indicador rotulo="Leads" valor={fmtNum.format(f.metricas.leads)} />
                    <Indicador rotulo="Incompletos" valor={fmtNum.format(f.metricas.incompletos)} />
                    <Indicador rotulo="Qualificados" valor={fmtNum.format(f.metricas.qualificados)} />
                    <Indicador rotulo="Conversão" valor={conv === null ? "—" : fmtPct.format(conv)} />
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button type="button" className={botaoAcao} disabled={abrindo === f.id} onClick={() => void configurar(f.id)}>
                      {abrindo === f.id ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <Settings2 className="size-3.5" aria-hidden />} Configurar
                    </button>
                    {ehSocio && (
                      <button type="button" className={botaoAcao} onClick={() => setRespostas(f)}><ListChecks className="size-3.5" aria-hidden /> Respostas</button>
                    )}
                    <button type="button" className={botaoAcao} onClick={() => void navigator.clipboard.writeText(link(f.slug)).then(() => onAviso("Link copiado."), () => onAviso(link(f.slug)))}>
                      <Copy className="size-3.5" aria-hidden /> Copiar link
                    </button>
                    <a className={botaoAcao} href={`/f/${f.slug}`} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-3.5" aria-hidden /> Abrir</a>
                    <button type="button" onClick={() => void excluir(f)} className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-700 ring-1 ring-inset ring-red-200 hover:bg-red-50">
                      <Trash2 className="size-3.5" aria-hidden /> Excluir
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {editando && (
        <EditorFormulario inicial={editando} advogados={ehSocio ? advogados : undefined}
          onFechar={() => { setEditando(null); recarregar(); }} onSalvo={(m) => { onAviso(m); recarregar(); }} />
      )}
      {respostas && ehSocio && <RespostasFormulario formularioId={respostas.id} titulo={respostas.titulo} onFechar={() => setRespostas(null)} />}
    </div>
  );
}
