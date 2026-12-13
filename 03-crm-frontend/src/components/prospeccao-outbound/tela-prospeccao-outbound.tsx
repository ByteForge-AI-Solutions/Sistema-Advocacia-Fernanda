"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleAlert, Eye, LoaderCircle, RefreshCw, Send, ShieldAlert, TriangleAlert } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { CartoesMetricas } from "@/components/prospeccao-outbound/cartoes-metricas";
import { EnviarTemplateIndividual } from "@/components/prospeccao-outbound/enviar-template-individual";
import { ImportarPlanilha } from "@/components/prospeccao-outbound/importar-planilha";
import { NovaCampanhaForm } from "@/components/prospeccao-outbound/nova-campanha-form";
import { TabelaCampanhas } from "@/components/prospeccao-outbound/tabela-campanhas";
import { Toast } from "@/components/toast";
import { alterarCampanhaOutbound, buscarCatalogoTemplates, buscarResumoOutbound } from "@/lib/outbound";
import {
  fmtNum,
  podeUsarOutbound,
  tituloTemplate,
  type AcaoCampanha,
  type CampanhaOutbound,
  type ResumoOutbound,
  type TemplateCatalogo,
} from "@/lib/outbound-regras";

const CONFIRMACAO: Partial<Record<AcaoCampanha, (c: CampanhaOutbound, catalogo: TemplateCatalogo[]) => string>> = {
  iniciar: (c, catalogo) =>
    `Iniciar o disparo de "${c.nome}"?\n\nO Motor envia o template "${nomeTemplate(c.template_nome, catalogo)}" pelo WhatsApp oficial para ${fmtNum.format(c.total_leads)} lead(s), ` +
    `no ritmo de ${c.lote_por_minuto}/min e até ${fmtNum.format(c.limite_diario)}/dia, só em horário comercial.`,
  concluir: (c) => `Concluir "${c.nome}"? Os envios pendentes param e a campanha não poderá ser reiniciada nem receber novos leads.`,
};

const nomeTemplate = (nome: string, catalogo: TemplateCatalogo[]) => {
  const t = catalogo.find((x) => x.nome === nome);
  return t ? tituloTemplate(t) : nome;
};

/**
 * Prospecção ativa no WhatsApp (Motor Outbound, v22; catálogo de templates e envio individual na v23). Só sócios e advogados titulares; as rotas
 * /api/outbound conferem a sessão e o cargo de novo. Quem responde vira ficha na fila (Edge
 * receber-lead-outbound), com o selo "Prospecção Outbound".
 *
 * Carregada só quando a aba não está suspensa (page.tsx, src/lib/prospeccao-controle.ts). Em
 * `somenteLeitura`, mostra métricas e campanhas, sem formulários nem ações; o servidor recusa as escritas
 * de qualquer jeito.
 */
export default function TelaProspeccaoOutbound({ somenteLeitura }: { somenteLeitura: boolean }) {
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
  // v23: catálogo dos templates (GET /templates), carregado à parte: falhar aqui não esconde as campanhas.
  const [catalogo, setCatalogo] = useState<TemplateCatalogo[]>([]);
  const [carregandoCatalogo, setCarregandoCatalogo] = useState(true);
  const [erroCatalogo, setErroCatalogo] = useState<string | null>(null);
  const [versaoCatalogo, setVersaoCatalogo] = useState(0);
  const recarregarCatalogo = useCallback(() => {
    setCarregandoCatalogo(true);
    setErroCatalogo(null);
    setVersaoCatalogo((v) => v + 1);
  }, []);

  useEffect(() => {
    if (!autorizado || somenteLeitura) return;
    let atual = true;
    buscarCatalogoTemplates().then(
      (t) => {
        if (!atual) return;
        setCatalogo(t);
        setErroCatalogo(null);
        setCarregandoCatalogo(false);
      },
      (e: unknown) => {
        if (!atual) return;
        setErroCatalogo(e instanceof Error ? e.message : "Não foi possível carregar o catálogo de templates.");
        setCarregandoCatalogo(false);
      },
    );
    return () => {
      atual = false;
    };
  }, [autorizado, somenteLeitura, versaoCatalogo]);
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
    if (somenteLeitura) return;
    const pergunta = CONFIRMACAO[acao]?.(c, catalogo);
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

      {somenteLeitura && (
        <p role="status" className="mt-4 flex items-start gap-2 rounded-lg bg-slate-100 px-4 py-3 text-sm text-slate-800 ring-1 ring-inset ring-slate-300">
          <Eye className="mt-0.5 size-4 shrink-0 text-navy-700" aria-hidden />
          Modo somente leitura: cadastro, importação, alterações de campanha e envios estão bloqueados.
        </p>
      )}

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

          {!somenteLeitura && (<>
          <div className="mt-8 grid gap-6 lg:grid-cols-2 lg:items-start">
            <NovaCampanhaForm catalogo={catalogo} carregandoCatalogo={carregandoCatalogo} erroCatalogo={erroCatalogo}
              onRecarregarCatalogo={recarregarCatalogo} onCriada={(c) => {
              setResumo((r) => (r ? { ...r, campanhas: [c, ...r.campanhas] } : r));
              setAviso(c.tipo_caso
                ? `Campanha "${c.nome}" criada. Importe os leads ao lado.`
                : `Campanha "${c.nome}" criada, mas a área / tipo de caso não foi salva no CRM: os leads irão sem o selo.`);
              recarregar();
            }} />
            <ImportarPlanilha campanhas={campanhas} catalogo={catalogo} onImportado={recarregar} onIniciar={(c) => executarAcao(c, "iniciar")} />
          </div>

          <EnviarTemplateIndividual catalogo={catalogo} carregandoCatalogo={carregandoCatalogo} erroCatalogo={erroCatalogo} onEnviado={setAviso} />
          </>)}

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
                <TabelaCampanhas campanhas={campanhas} emAndamento={emAndamento} somenteLeitura={somenteLeitura}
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
