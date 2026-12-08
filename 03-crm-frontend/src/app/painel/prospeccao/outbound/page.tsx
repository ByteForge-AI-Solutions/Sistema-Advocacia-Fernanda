"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleAlert, LoaderCircle, RefreshCw, Send, ShieldAlert, TriangleAlert } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { CartoesMetricas } from "@/components/prospeccao-outbound/cartoes-metricas";
import { ImportarPlanilha } from "@/components/prospeccao-outbound/importar-planilha";
import { NovaCampanhaForm } from "@/components/prospeccao-outbound/nova-campanha-form";
import { TabelaCampanhas } from "@/components/prospeccao-outbound/tabela-campanhas";
import { Toast } from "@/components/toast";
import { alterarCampanhaOutbound, buscarResumoOutbound } from "@/lib/outbound";
import { fmtNum, podeUsarOutbound, type AcaoCampanha, type CampanhaOutbound, type ResumoOutbound } from "@/lib/outbound-regras";

const CONFIRMACAO: Partial<Record<AcaoCampanha, (c: CampanhaOutbound) => string>> = {
  iniciar: (c) =>
    `Iniciar o disparo de "${c.nome}"?\n\nO Motor envia o template "${c.template_nome}" pelo WhatsApp oficial para ${fmtNum.format(c.total_leads)} lead(s), ` +
    `no ritmo de ${c.lote_por_minuto}/min e até ${fmtNum.format(c.limite_diario)}/dia, só em horário comercial.`,
  concluir: (c) => `Concluir "${c.nome}"? Os envios pendentes param e a campanha não poderá ser reiniciada nem receber novos leads.`,
};

/**
 * Prospecção ativa no WhatsApp (Motor Outbound, v22). Só sócios e advogados titulares; as rotas
 * /api/outbound conferem a sessão e o cargo de novo. Quem responde vira ficha na fila (Edge
 * receber-lead-outbound), com o selo "Prospecção Outbound".
 */
export default function ProspeccaoOutboundPage() {
  const { perfil } = useAuth();
  const autorizado = podeUsarOutbound(perfil?.cargo);
  const [resumo, setResumo] = useState<ResumoOutbound | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [versao, setVersao] = useState(0);
  const [emAndamento, setEmAndamento] = useState<string | null>(null);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const fecharAviso = useCallback(() => setAviso(null), []);
  const recarregar = useCallback(() => {
    setCarregando(true);
    setVersao((v) => v + 1);
  }, []);

  useEffect(() => {
    if (!autorizado) return;
    let atual = true;
    buscarResumoOutbound().then(
      (r) => {
        if (!atual) return;
        setResumo(r);
        setErro(null);
        setCarregando(false);
      },
      (e: unknown) => {
        if (!atual) return;
        setErro(e instanceof Error ? e.message : "Não foi possível carregar a prospecção.");
        setCarregando(false);
      },
    );
    return () => {
      atual = false;
    };
  }, [autorizado, versao]);

  const aplicarCampanha = (c: CampanhaOutbound) =>
    setResumo((r) => (r ? { ...r, campanhas: r.campanhas.map((x) => (x.id === c.id ? c : x)) } : r));

  /** Iniciar/pausar/concluir, com confirmação. Lança o erro: quem chamou o mostra perto do botão. */
  const executarAcao = async (c: CampanhaOutbound, acao: AcaoCampanha) => {
    const pergunta = CONFIRMACAO[acao]?.(c);
    if (pergunta && !confirm(pergunta)) return;
    setErroAcao(null);
    setEmAndamento(c.id);
    try {
      aplicarCampanha(await alterarCampanhaOutbound(c.id, acao));
      setAviso(acao === "iniciar" ? "Disparo iniciado." : acao === "pausar" ? "Campanha pausada." : "Campanha concluída.");
      recarregar();
    } finally {
      setEmAndamento(null);
    }
  };

  if (!perfil) return null;
  if (!autorizado) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <p role="alert" className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700 shadow-sm">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-navy-700" aria-hidden />
          A prospecção ativa no WhatsApp está disponível apenas para sócios e advogados titulares.
        </p>
      </main>
    );
  }

  const org = resumo?.organizacao;
  const campanhas = resumo?.campanhas ?? [];

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-navy-950">
            <Send className="size-6 text-navy-700" aria-hidden /> Prospecção ativa no WhatsApp
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Campanhas de template pela API oficial do WhatsApp (Motor Outbound). Quem responde entra na fila de fichas com o selo
            &quot;Prospecção Outbound&quot;; quem pede para sair é bloqueado automaticamente.
          </p>
        </div>
        <button type="button" onClick={recarregar} disabled={carregando}
          className="inline-flex items-center gap-2 self-start rounded-lg px-3 py-1.5 text-sm font-medium text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-white disabled:opacity-60">
          <RefreshCw className={`size-4 ${carregando ? "animate-spin" : ""}`} aria-hidden /> Atualizar
        </button>
      </div>

      <p className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900 ring-1 ring-inset ring-amber-200">
        Antes de disparar, confirme com os sócios que a campanha respeita o Código de Ética da OAB e o Provimento 205/2021 (publicidade
        informativa, sem captação de clientela) e que há base legal na LGPD para contatar cada número. Não use aqui a lista da
        Prospecção (CNPJ).
      </p>

      {erro ? (
        <p role="alert" className="mt-6 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
          <CircleAlert className="mt-0.5 size-5 shrink-0" aria-hidden /> {erro}
        </p>
      ) : (
        <>
          {org && (!org.whatsapp_configurado || !org.crm_configurado) && (
            <ul className="mt-4 space-y-2">
              {!org.whatsapp_configurado && (
                <li className="flex items-start gap-2 rounded-lg bg-red-50 px-4 py-2.5 text-sm text-red-800 ring-1 ring-inset ring-red-200">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  O WhatsApp do escritório não está configurado no Motor (Phone Number ID/token da Meta): as campanhas não podem ser iniciadas.
                </li>
              )}
              {!org.crm_configurado && (
                <li className="flex items-start gap-2 rounded-lg bg-amber-50 px-4 py-2.5 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  O Motor não tem o webhook do CRM: as respostas não chegarão à fila. Cadastre a URL da função receber-lead-outbound no painel do Motor.
                </li>
              )}
            </ul>
          )}

          <CartoesMetricas metricas={resumo?.metricas ?? null} />

          <div className="mt-8 grid gap-6 lg:grid-cols-2 lg:items-start">
            <NovaCampanhaForm onCriada={(c) => {
              setResumo((r) => (r ? { ...r, campanhas: [c, ...r.campanhas] } : r));
              setAviso(`Campanha "${c.nome}" criada. Importe os leads ao lado.`);
              recarregar();
            }} />
            <ImportarPlanilha campanhas={campanhas} onImportado={recarregar} onIniciar={(c) => executarAcao(c, "iniciar")} />
          </div>

          <section aria-labelledby="titulo-campanhas" className="mt-8">
            <h2 id="titulo-campanhas" className="text-base font-semibold text-slate-900">Campanhas</h2>
            {erroAcao && (
              <p role="alert" className="mt-2 flex items-start gap-2 text-sm text-red-700">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erroAcao}
              </p>
            )}
            <div className="moldura-tabela mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
              {carregando && !resumo ? (
                <div className="flex justify-center py-16" role="status">
                  <LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden />
                  <span className="sr-only">Carregando…</span>
                </div>
              ) : (
                <TabelaCampanhas campanhas={campanhas} emAndamento={emAndamento}
                  onAcao={(c, a) => void executarAcao(c, a).catch((e: unknown) => setErroAcao(e instanceof Error ? e.message : "Falha ao alterar a campanha."))} />
              )}
            </div>
          </section>
        </>
      )}

      {aviso && <Toast mensagem={aviso} onFechar={fecharAviso} />}
    </main>
  );
}
