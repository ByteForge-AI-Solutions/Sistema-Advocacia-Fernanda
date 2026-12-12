"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, Eye, Inbox, Link2, LoaderCircle, Megaphone, Plus, RefreshCw, Route, ShieldAlert, Target, Workflow } from "lucide-react";
import { JornadaLeadModal } from "@/components/leads/jornada-lead-modal";
import { useAuth } from "@/components/auth-provider";
import { MudarEtapaModal } from "@/components/leads/mudar-etapa-modal";
import { NovoLeadModal } from "@/components/leads/novo-lead-modal";
import { Toast } from "@/components/toast";
import { TelefoneAcoes } from "@/components/ui/telefone-acoes";
import { AREAS_JURIDICAS, buscarEquipeVisivel, isAreaJuridica, type MembroEquipe } from "@/lib/advogados";
import { ETAPA_INFO } from "@/lib/funil";
import {
  LIMITE_LEADS,
  carregarLeads,
  carregarMetricas,
  carregarResumo,
  meuSlug,
  type LeadAdvogado,
  type ResumoAdvogado,
} from "@/lib/leads-advogados";
import { formatarTelefoneLead, podeEditarLeads, podeVerLeadsPorAdvogado, taxaConversao, veEquipeNosLeads, type Metricas } from "@/lib/leads-advogados-regras";
import { CANAL_INFO, isCanal } from "@/lib/marketing-regras";
import { STATUS_QUALIFICACAO_INFO, fichaDaUrl, statusQualificacao } from "@/lib/qualificacao-regras";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtNum = new Intl.NumberFormat("pt-BR");
const fmtPct = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const fmtData = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", year: "2-digit" });
const rotuloCanal = (c: string) => (isCanal(c) ? CANAL_INFO[c].label : c);

// ?ficha=<uuid> (link direto, dentro do CRM): lido sem useSearchParams (sem Suspense) e sem divergir na hidratação.
const semInscricao = () => () => {};
const fichaNaUrl = () => fichaDaUrl(window.location.search);
const fichaNoServidor = () => null;

function SeloQualificacao({ status }: { status: string | null | undefined }) {
  if (!status) return null;
  const info = STATUS_QUALIFICACAO_INFO[statusQualificacao(status)];
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${info.estilo}`}>{info.label}</span>;
}

function Cartao({ rotulo, valor, detalhe, className = "" }: { rotulo: string; valor: string; detalhe?: string; className?: string }) {
  return (
    <div className={`min-w-0 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm sm:px-5 sm:py-4 ${className}`}>
      <p className="text-xs text-slate-500 sm:text-sm">{rotulo}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 sm:text-3xl">{valor}</p>
      {detalhe && <p className="mt-1 text-xs text-slate-500">{detalhe}</p>}
    </div>
  );
}

/**
 * Leads por advogado (v16). Sócio e desenvolvedor: abas "Todos" + uma por advogado (o banco limita o
 * desenvolvedor aos próprios leads de teste). Advogado: só os próprios leads.
 * v18: marketing digital vê as abas e a jornada de cada lead (Origem → Perfil & Qualificação →
 * Conversão), só leitura; as views não trazem relato nem CPF.
 */
export default function LeadsPorAdvogadoPage() {
  const { perfil } = useAuth();
  const permitido = !!perfil && podeVerLeadsPorAdvogado(perfil.cargo);
  const comAbas = !!perfil && veEquipeNosLeads(perfil.cargo);
  const podeEditar = !!perfil && podeEditarLeads(perfil.cargo);
  const fichaUrl = useSyncExternalStore(semInscricao, fichaNaUrl, fichaNoServidor);
  const [jornada, setJornada] = useState<string | null>(null);
  const [urlAtendida, setUrlAtendida] = useState(false);
  const jornadaAberta = jornada ?? (urlAtendida ? null : fichaUrl);
  const fecharJornada = () => {
    setJornada(null);
    setUrlAtendida(true);
    if (fichaUrl) window.history.replaceState(window.history.state, "", window.location.pathname);
  };
  const [aba, setAba] = useState<string | null>(null); // null = "Todos"
  const [versao, setVersao] = useState(0);
  const [resumo, setResumo] = useState<ResumoAdvogado[]>([]);
  const [equipe, setEquipe] = useState<MembroEquipe[]>([]);
  const [slug, setSlug] = useState<string | null>(null);
  const [dados, setDados] = useState<{ chave: string; metricas: Metricas | null; leads: LeadAdvogado[]; erro: string | null } | null>(null);
  const [novoAberto, setNovoAberto] = useState(false);
  const [editando, setEditando] = useState<LeadAdvogado | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const fecharAviso = useCallback(() => setAviso(null), []);

  // Advogado: visão fixa no próprio id. Sócio/desenvolvedor: a aba escolhida (null = todos).
  const filtro = !perfil ? null : comAbas ? aba : perfil.id;
  const chave = `${filtro ?? "todos"}:${versao}`;

  useEffect(() => {
    if (!perfil || !permitido) return;
    let atual = true;
    meuSlug(perfil.id).then((s) => atual && setSlug(s));
    if (comAbas) {
      buscarEquipeVisivel(perfil).then((m) => atual && setEquipe(m), () => atual && setEquipe([]));
    }
    return () => {
      atual = false;
    };
  }, [perfil, permitido, comAbas]);

  useEffect(() => {
    if (!perfil || !permitido) return;
    let atual = true;
    Promise.all([carregarMetricas(filtro), carregarLeads(filtro), comAbas ? carregarResumo() : Promise.resolve(null)]).then(
      ([metricas, leads, r]) => {
        if (!atual) return;
        setDados({ chave, metricas, leads, erro: null });
        if (r) setResumo(r);
      },
      (e: unknown) => atual && setDados({ chave, metricas: null, leads: [], erro: e instanceof Error ? e.message : "Erro ao carregar." }),
    );
    return () => {
      atual = false;
    };
  }, [perfil, permitido, comAbas, filtro, chave]);

  const recarregar = () => setVersao((v) => v + 1);
  const carregando = permitido && dados?.chave !== chave;
  const m = dados?.chave === chave ? dados.metricas : null;
  const leads = useMemo(() => (dados?.chave === chave ? dados.leads : []), [dados, chave]);
  const nomeDaAba = aba ? resumo.find((r) => r.advogado_id === aba)?.advogado_nome : null;

  if (!perfil) return null;
  if (!permitido) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6 sm:py-16">
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p>Leads por advogado é exclusivo de sócios, advogados titulares, marketing digital e da conta de desenvolvedor.</p>
        </div>
      </main>
    );
  }

  const aba_ = (ativo: boolean) =>
    `inline-flex min-h-10 shrink-0 snap-start items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition sm:min-h-0 ${
      ativo ? "bg-navy-900 text-white shadow-sm" : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-50 hover:text-slate-900"}`;
  const selo = (ativo: boolean) => `rounded-full px-1.5 text-xs tabular-nums ${ativo ? "bg-white/15 text-white" : "bg-slate-100 text-slate-500"}`;

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-navy-950">
            <Target className="size-6 text-navy-700" aria-hidden /> {comAbas ? "Leads por advogado" : "Meus leads"}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Origem de campanha, qualificação, etapa e conversão de cada lead.
            {!podeEditar && <span className="ml-1 inline-flex items-center gap-1 text-slate-600"><Eye className="size-3.5" aria-hidden />Só leitura.</span>}
          </p>
        </div>
        <div className={`grid gap-2 sm:flex ${podeEditar ? "grid-cols-2" : "grid-cols-1"}`}>
          <button type="button" onClick={recarregar} disabled={carregando}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-white disabled:opacity-60 sm:min-h-0">
            <RefreshCw className={`size-4 ${carregando ? "animate-spin" : ""}`} aria-hidden /> Atualizar
          </button>
          {podeEditar && (
            <button type="button" onClick={() => setNovoAberto(true)}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-navy-800 sm:min-h-0">
              <Plus className="size-4" aria-hidden /> Adicionar lead
            </button>
          )}
        </div>
      </div>

      {comAbas && (
        <div role="tablist" aria-label="Advogado" className="no-scrollbar -mx-4 mt-6 flex snap-x gap-2 overflow-x-auto scroll-smooth px-4 pb-1 sm:mx-0 sm:gap-1.5 sm:px-0">
          <button type="button" role="tab" aria-selected={aba === null} onClick={() => setAba(null)} className={aba_(aba === null)}>Todos</button>
          {resumo.map((r) => (
            <button key={r.advogado_id} type="button" role="tab" aria-selected={aba === r.advogado_id} onClick={() => setAba(r.advogado_id)}
              className={aba_(aba === r.advogado_id)} title={`${r.total_leads} leads · ${fmtPct.format(r.taxa_conversao_pct)}% de conversão`}>
              {r.advogado_nome}
              <span className={selo(aba === r.advogado_id)}>{fmtNum.format(r.total_leads)} · {fmtPct.format(r.taxa_conversao_pct)}%</span>
            </button>
          ))}
        </div>
      )}

      {slug && (
        <p className="mt-4 flex items-start gap-2 text-xs text-slate-500">
          <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Seu link individual de campanha: acrescente <code className="rounded bg-slate-100 px-1 text-slate-700">?adv={slug}</code> ao link de
          qualquer formulário (/f/…). O lead qualificado cai direto na sua fila.
        </p>
      )}

      <section aria-label="Métricas" className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Cartao rotulo="Total de leads" valor={m ? fmtNum.format(m.total) : "–"} detalhe={nomeDaAba ?? (comAbas ? "Todo o escritório" : undefined)} />
        <Cartao rotulo="Em andamento" valor={m ? fmtNum.format(m.emAndamento) : "–"} />
        <Cartao rotulo="Convertidos" valor={m ? fmtNum.format(m.convertidos) : "–"} detalhe="Cliente ativo ou contrato" />
        <Cartao rotulo="Taxa de conversão" valor={m ? `${fmtPct.format(taxaConversao(m))}%` : "–"} />
        <Cartao rotulo="Conversões Ads enviadas" valor={m ? fmtNum.format(m.adsEnviadas) : "–"} className="col-span-2 sm:col-span-1" />
      </section>

      <section aria-label="Leads" aria-busy={carregando} className="mt-8">
        {carregando && leads.length === 0 ? (
          <div className="flex justify-center py-16" role="status"><LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden /><span className="sr-only">Carregando…</span></div>
        ) : dados?.erro ? (
          <p role="alert" className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
            <CircleAlert className="mt-0.5 size-5 shrink-0" aria-hidden /> {dados.erro}
          </p>
        ) : leads.length === 0 ? (
          <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
            <Inbox className="size-8 text-slate-300" aria-hidden />
            <p className="mt-3 text-sm font-medium text-slate-700">Nenhum lead nesta visão</p>
          </div>
        ) : (
          <>
          {/* Celular: um cartão por lead */}
          <ul className="space-y-3 md:hidden">
            {leads.map((l) => {
              const etapa = ETAPA_INFO[l.etapa];
              const campanha = l.utm_campaign ?? l.ad_headline;
              return (
                <li key={l.ficha_id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">{l.nome_cliente}</p>
                      <p className="text-xs text-slate-500">{fmtData.format(new Date(l.criado_em))}</p>
                    </div>
                    <span className={`inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${etapa?.cor ?? "bg-slate-100 text-slate-700 ring-slate-500/25"}`}>
                      {etapa?.label ?? l.etapa}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2"><TelefoneAcoes telefone={l.telefone} /><SeloQualificacao status={l.status_qualificacao} /></div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                    <div className="min-w-0">
                      <dt className="text-xs text-slate-500">Área</dt>
                      <dd className="truncate text-slate-800">{isAreaJuridica(l.area) ? AREAS_JURIDICAS[l.area] : l.area}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-slate-500">Origem</dt>
                      <dd className="truncate text-slate-800">{rotuloCanal(l.canal)}</dd>
                    </div>
                    {campanha && (
                      <div className="col-span-2 min-w-0">
                        <dt className="text-xs text-slate-500">Campanha</dt>
                        <dd className="truncate text-slate-800">{campanha}</dd>
                      </div>
                    )}
                    {comAbas && (
                      <div className="col-span-2 min-w-0">
                        <dt className="text-xs text-slate-500">Responsável</dt>
                        <dd className="truncate text-slate-800">{l.advogado_nome ?? "Sem responsável"}</dd>
                      </div>
                    )}
                  </dl>
                  {(l.convertido || l.conversao_ads_enviada) && (
                    <p className="mt-2 flex flex-wrap gap-3">
                      {l.convertido && <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700"><CircleCheck className="size-3.5" aria-hidden />Convertido</span>}
                      {l.conversao_ads_enviada && <span className="inline-flex items-center gap-1 text-xs font-medium text-navy-700"><Megaphone className="size-3.5" aria-hidden />Ads enviada</span>}
                    </p>
                  )}
                  <div className={`mt-3 grid gap-2 ${podeEditar ? "grid-cols-2" : "grid-cols-1"}`}>
                    <button type="button" onClick={() => setJornada(l.ficha_id)}
                      className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg text-sm font-semibold text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50">
                      <Route className="size-4" aria-hidden /> Jornada
                    </button>
                    {podeEditar && (
                      <button type="button" onClick={() => setEditando(l)}
                        className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg text-sm font-semibold text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50">
                        <Workflow className="size-4" aria-hidden /> Mudar etapa
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
            {leads.length >= LIMITE_LEADS && <li className="px-1 text-xs text-slate-500">Mostrando os {LIMITE_LEADS} mais recentes.</li>}
          </ul>

          {/* md+: tabela */}
          <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Cliente</th>
                  <th className="px-3 py-2">Área</th>
                  <th className="px-3 py-2">Origem / campanha</th>
                  <th className="px-3 py-2">Etapa</th>
                  {comAbas && aba === null && <th className="px-3 py-2">Responsável</th>}
                  <th className="px-3 py-2 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {leads.map((l) => {
                  const etapa = ETAPA_INFO[l.etapa];
                  return (
                    <tr key={l.ficha_id}>
                      <td className="px-3 py-2.5">
                        <p className="font-medium text-slate-900">{l.nome_cliente}</p>
                        <p className="text-xs tabular-nums text-slate-500">{formatarTelefoneLead(l.telefone)} · {fmtData.format(new Date(l.criado_em))}</p>
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">
                        {isAreaJuridica(l.area) ? AREAS_JURIDICAS[l.area] : l.area}
                        {l.tipo_caso && <span className="block text-xs text-slate-500">{l.tipo_caso}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">
                        {rotuloCanal(l.canal)}
                        {(l.utm_campaign ?? l.ad_headline) && <span className="block max-w-[14rem] truncate text-xs text-slate-500">{l.utm_campaign ?? l.ad_headline}</span>}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${etapa?.cor ?? "bg-slate-100 text-slate-700 ring-slate-500/25"}`}>
                          {etapa?.label ?? l.etapa}
                        </span>
                        <span className="mt-1 flex flex-wrap gap-1.5">
                          <SeloQualificacao status={l.status_qualificacao} />
                          {l.convertido && <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700"><CircleCheck className="size-3" aria-hidden />Convertido</span>}
                          {l.conversao_ads_enviada && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-navy-700" title="Conversão enviada à Meta/Google">
                              <Megaphone className="size-3" aria-hidden />Ads enviada
                            </span>
                          )}
                        </span>
                      </td>
                      {comAbas && aba === null && <td className="px-3 py-2.5 text-slate-600">{l.advogado_nome ?? "Sem responsável"}</td>}
                      <td className="px-3 py-2.5 text-right">
                        <span className="inline-flex flex-wrap justify-end gap-1.5">
                          <button type="button" onClick={() => setJornada(l.ficha_id)}
                            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50">
                            <Route className="size-3.5" aria-hidden /> Jornada
                          </button>
                          {podeEditar && (
                            <button type="button" onClick={() => setEditando(l)}
                              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50">
                              <Workflow className="size-3.5" aria-hidden /> Mudar etapa
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {leads.length >= LIMITE_LEADS && <p className="border-t border-slate-100 px-3 py-2 text-xs text-slate-500">Mostrando os {LIMITE_LEADS} mais recentes.</p>}
          </div>
          </>
        )}
      </section>

      {jornadaAberta && <JornadaLeadModal key={jornadaAberta} fichaId={jornadaAberta} onFechar={fecharJornada} />}
      {novoAberto && podeEditar && (
        <NovoLeadModal equipe={equipe.length ? equipe : [{ id: perfil.id, nome: perfil.nome }]} podeEscolher={comAbas}
          advogadoInicial={aba} meuId={perfil.id} onFechar={() => setNovoAberto(false)}
          onCriado={() => { setNovoAberto(false); setAviso("Lead cadastrado."); recarregar(); }} />
      )}
      {editando && podeEditar && (
        <MudarEtapaModal lead={editando} onFechar={() => setEditando(null)}
          onSalvo={() => { setEditando(null); setAviso("Etapa atualizada."); recarregar(); }} />
      )}
      {aviso && <Toast mensagem={aviso} onFechar={fecharAviso} />}
    </main>
  );
}
