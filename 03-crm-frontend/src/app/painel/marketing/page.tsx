"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleAlert, LoaderCircle, Megaphone, ShieldAlert } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { ConfigIntegracoes } from "@/components/marketing/config-integracoes";
import { FilaDisparos } from "@/components/marketing/fila-disparos";
import { ListaFormularios } from "@/components/marketing/formularios/lista-formularios";
import { Toast } from "@/components/toast";
import { formatarMoeda } from "@/lib/financeiro";
import { PRESETS, intervaloDoPreset, type PresetPeriodo } from "@/lib/indicadores";
import { carregarPainelMarketing, type LinhaCanal, type PainelMarketing } from "@/lib/marketing";
import { CANAIS, CANAL_INFO, PLATAFORMA_LABEL, STATUS_ENVIO, STATUS_ENVIO_INFO, podeVerMarketing, taxa } from "@/lib/marketing-regras";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtNum = new Intl.NumberFormat("pt-BR");
const fmtPct = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });
const pct = (v: number | null) => (v === null ? "—" : fmtPct.format(v));
const fmtDataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

type Aba = "desempenho" | "formularios" | "disparos" | "integracoes";
const ABAS: { valor: Aba; label: string }[] = [
  { valor: "desempenho", label: "Desempenho" },
  { valor: "formularios", label: "Formulários & Campanhas" },
  { valor: "disparos", label: "Disparos de conversão" },
  { valor: "integracoes", label: "Integrações" },
];

function CartaoCanal({ linha, canal }: { linha: LinhaCanal | undefined; canal: (typeof CANAIS)[number] }) {
  const leads = linha?.leads ?? 0;
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm" title={CANAL_INFO[canal].descricao}>
      <p className="text-sm text-slate-500">{CANAL_INFO[canal].label}</p>
      <p className="mt-1 text-3xl font-semibold tabular-nums text-slate-900">{fmtNum.format(leads)}</p>
      <p className="mt-1 text-xs text-slate-500">
        Qualificação {pct(taxa(linha?.qualificados ?? 0, leads))} · Fechamento {pct(taxa(linha?.fechados ?? 0, leads))}
      </p>
    </div>
  );
}

/**
 * Marketing & Ads (v13): sócios e marketing digital. Só agregados e metadados de anúncio; nenhum
 * relato, conversa, documento ou dado pessoal chega a esta tela (o banco não entrega).
 */
export default function MarketingPage() {
  const { perfil } = useAuth();
  const [preset, setPreset] = useState<PresetPeriodo>("30d");
  const [aba, setAba] = useState<Aba>("desempenho");
  const [versao, setVersao] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const [resultado, setResultado] = useState<{ chave: string; painel: PainelMarketing | null; erro: string | null } | null>(null);
  const fecharAviso = useCallback(() => setAviso(null), []);
  const permitido = !!perfil && podeVerMarketing(perfil.cargo);
  const chave = `${preset}:${versao}`;

  useEffect(() => {
    if (!permitido) return;
    let atual = true;
    const { inicio, fim } = intervaloDoPreset(preset);
    carregarPainelMarketing(inicio, fim).then(
      (painel) => atual && setResultado({ chave, painel, erro: null }),
      (e: unknown) => atual && setResultado({ chave, painel: null, erro: e instanceof Error ? e.message : "Erro ao carregar." }),
    );
    return () => {
      atual = false;
    };
  }, [permitido, preset, chave]);

  const carregando = permitido && resultado?.chave !== chave;
  const painel = resultado?.chave === chave ? resultado.painel : null;
  const porCanal = useMemo(() => new Map((painel?.por_canal ?? []).map((l) => [l.canal, l])), [painel]);
  const disparosPorStatus = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of painel?.disparos ?? []) m.set(d.status, (m.get(d.status) ?? 0) + d.total);
    return m;
  }, [painel]);

  if (!perfil) return null;
  if (!permitido) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6 sm:py-16">
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p>O módulo de marketing é exclusivo de sócios e da equipe de marketing digital.</p>
        </div>
      </main>
    );
  }

  const atualizar = () => setVersao((v) => v + 1);

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-navy-950">
            <Megaphone className="size-6 text-navy-700" aria-hidden /> Marketing &amp; Ads
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Origem dos leads, qualificação e fechamento por canal e campanha. Sem dados pessoais nem do caso.
          </p>
        </div>
        {aba === "desempenho" && (
          <div role="group" aria-label="Período" className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p.valor} type="button" onClick={() => setPreset(p.valor)} aria-pressed={preset === p.valor}
                className={`rounded-full px-3 py-1.5 text-sm font-medium transition ${preset === p.valor ? "bg-navy-900 text-white" : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-50"}`}>
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div role="tablist" aria-label="Seções do marketing" className="no-scrollbar -mx-4 mt-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-slate-200 px-4 sm:mx-0 sm:px-0">
        {ABAS.map((a) => (
          <button key={a.valor} type="button" role="tab" aria-selected={aba === a.valor} onClick={() => setAba(a.valor)}
            className={`-mb-px min-h-11 shrink-0 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition sm:min-h-0 ${aba === a.valor ? "border-navy-700 text-navy-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
            {a.label}
          </button>
        ))}
      </div>

      <div className="mt-6">
        {aba === "formularios" && <ListaFormularios ehSocio={perfil.cargo === "socio"} onAviso={setAviso} />}
        {aba === "disparos" && <FilaDisparos versao={versao} onAlterada={atualizar} onAviso={setAviso} />}
        {aba === "integracoes" && <ConfigIntegracoes onAviso={setAviso} />}
        {aba === "desempenho" &&
          (carregando ? (
            <div className="flex justify-center py-20" role="status">
              <LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden />
              <span className="sr-only">Carregando…</span>
            </div>
          ) : !painel ? (
            <div role="alert" className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
              <CircleAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
              <p>{resultado?.erro ?? "Não foi possível carregar."}</p>
            </div>
          ) : (
            <div className="space-y-8">
              <section aria-label="Leads por canal" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {CANAIS.map((c) => <CartaoCanal key={c} canal={c} linha={porCanal.get(c)} />)}
              </section>

              <section aria-label="Status dos disparos de conversão" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-sm font-semibold text-slate-900">Disparos de conversão no período</h2>
                <div className="mt-3 flex flex-wrap gap-2">
                  {STATUS_ENVIO.map((s) => (
                    <span key={s} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${STATUS_ENVIO_INFO[s].estilo}`}>
                      {STATUS_ENVIO_INFO[s].label}
                      <span className="tabular-nums">{fmtNum.format(disparosPorStatus.get(s) ?? 0)}</span>
                    </span>
                  ))}
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  Último envio: {(["meta", "google"] as const).map((p) => {
                    const t = painel.ultimo_envio[p];
                    return `${PLATAFORMA_LABEL[p]} ${t ? fmtDataHora.format(new Date(t)) : "—"}`;
                  }).join(" · ")}
                </p>
              </section>

              <section aria-label="Conversão por campanha">
                <h2 className="mb-3 text-sm font-semibold text-slate-900">Conversão por campanha (anúncios)</h2>
                <div className="moldura-tabela overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
                  {painel.por_campanha.length === 0 ? (
                    <p className="p-5 text-sm text-slate-500">Nenhum lead de anúncio no período.</p>
                  ) : (
                    <table className="tabela-cartoes w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Campanha / anúncio</th>
                          <th className="px-3 py-2">Canal</th>
                          <th className="px-3 py-2 text-right">Leads</th>
                          <th className="px-3 py-2 text-right">Qualificados</th>
                          <th className="px-3 py-2 text-right">Fechados</th>
                          <th className="px-3 py-2 text-right">Fechamento</th>
                          {painel.mostra_valor && <th className="px-3 py-2 text-right">Valor contratado</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 tabular-nums">
                        {painel.por_campanha.map((l) => (
                          <tr key={`${l.canal}|${l.campanha}|${l.anuncio}`}>
                            <td className="cartao-titulo max-w-xs px-3 py-2 text-slate-800">
                              <span className="block truncate">{l.campanha ?? "(sem campanha)"}</span>
                              {l.anuncio && <span className="block truncate text-xs text-slate-500">Anúncio {l.anuncio}</span>}
                            </td>
                            <td data-label="Canal" className="px-3 py-2 text-slate-600">{CANAL_INFO[l.canal].label}</td>
                            <td data-label="Leads" className="px-3 py-2 text-right">{fmtNum.format(l.leads)}</td>
                            <td data-label="Qualificados" className="px-3 py-2 text-right">{fmtNum.format(l.qualificados)}</td>
                            <td data-label="Fechados" className="px-3 py-2 text-right">{fmtNum.format(l.fechados)}</td>
                            <td data-label="Fechamento" className="px-3 py-2 text-right">{pct(taxa(l.fechados, l.leads))}</td>
                            {painel.mostra_valor && <td data-label="Valor contratado" className="px-3 py-2 text-right">{formatarMoeda(l.valor_fechado)}</td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  Qualificado = horário confirmado ou etapa posterior do funil. Fechado = cliente ativo ou contrato de honorários/êxito.
                  {painel.mostra_valor
                    ? "Para ROI, compare o valor contratado com o investimento da campanha nas plataformas."
                    : "O valor contratado aparece só para sócios (evita inferir o honorário de um cliente específico)."}
                </p>
              </section>
            </div>
          ))}
      </div>
      {aviso && <Toast mensagem={aviso} onFechar={fecharAviso} />}
    </main>
  );
}
