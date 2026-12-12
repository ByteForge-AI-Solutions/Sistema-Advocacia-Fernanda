"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { BadgeCheck, CircleAlert, CircleCheck, CircleDashed, LoaderCircle, Megaphone, Route, UserRound, X } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { TelefoneAcoes } from "@/components/ui/telefone-acoes";
import { ConversaOutboundBloco } from "@/components/leads/conversa-outbound-bloco";
import { AREAS_JURIDICAS, isAreaJuridica } from "@/lib/advogados";
import { ETAPA_INFO } from "@/lib/funil";
import { CANAL_INFO, isCanal } from "@/lib/marketing-regras";
import {
  PRIORIDADE_DIAGNOSTICO_INFO, STATUS_DIAGNOSTICO_DESCRICAO, STATUS_QUALIFICACAO_INFO, classificacaoDiagnostico, linhasQualificacao, statusQualificacao,
} from "@/lib/qualificacao-regras";
import { carregarJornada, type JornadaLead } from "@/lib/rastreamento";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtDataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const ADS_STATUS: Record<string, { label: string; estilo: string }> = {
  enviado: { label: "Enviada", estilo: "bg-emerald-50 text-emerald-800 ring-emerald-600/25" },
  pendente: { label: "Na fila", estilo: "bg-sky-50 text-sky-800 ring-sky-600/25" },
  erro: { label: "Com erro", estilo: "bg-red-50 text-red-800 ring-red-600/25" },
  ignorado_sem_configuracao: { label: "Sem configuração", estilo: "bg-slate-100 text-slate-700 ring-slate-500/25" },
};
const EVENTO: Record<string, string> = { Lead: "Lead qualificado", ContractClosed: "Contrato fechado" };

function Item({ rotulo, children, largo = false }: { rotulo: string; children: ReactNode; largo?: boolean }) {
  return (
    <div className={`min-w-0 ${largo ? "sm:col-span-2" : ""}`}>
      <dt className="text-xs text-slate-500">{rotulo}</dt>
      <dd className="mt-0.5 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

function Bloco({ titulo, icone, children }: { titulo: string; icone: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-navy-950">{icone}{titulo}</h3>
      <dl className="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2">{children}</dl>
    </section>
  );
}

const curto = (v: string | null) => (v && v.length > 24 ? `${v.slice(0, 12)}…${v.slice(-8)}` : v);

/**
 * "Rastreamento & Qualificação Ponta a Ponta" (v18): Origem → Perfil & Qualificação → Conversão.
 * Só leitura. Usado na tela de leads (inclusive pelo marketing) e no cartão da ficha.
 * v23: bloco 4 com a conversa da prospecção outbound e o resumo da IA (nunca para o marketing: é relato
 * do lead; o RLS das tabelas também não devolve nada a esse cargo).
 */
export function JornadaLeadModal({ fichaId, onFechar }: { fichaId: string; onFechar: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const usuario = useAuth().perfil;
  const veConversa = !!usuario && usuario.cargo !== "marketing_digital";
  const [estado, setEstado] = useState<{ id: string; j: JornadaLead | null; erro: string | null } | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  useEffect(() => {
    let atual = true;
    carregarJornada(fichaId).then(
      (j) => atual && setEstado({ id: fichaId, j, erro: j ? null : "Lead não encontrado ou fora do seu alcance." }),
      (e: unknown) => atual && setEstado({ id: fichaId, j: null, erro: e instanceof Error ? e.message : "Erro ao carregar." }),
    );
    return () => {
      atual = false;
    };
  }, [fichaId]);

  const e = estado?.id === fichaId ? estado : null;
  const j = e?.j ?? null;
  const st = statusQualificacao(j?.status_qualificacao);
  const perfil = linhasQualificacao(j?.qualificacao_dados, "perfil").filter((l) => l.campo !== "idade" && l.campo !== "razao_social");
  const qualif = linhasQualificacao(j?.qualificacao_dados, "qualificacao");
  const processo = linhasQualificacao(j?.qualificacao_dados, "processo");
  // v19: diagnóstico tributário (8 respostas) e o selo calculado pelo banco.
  const diagnostico = linhasQualificacao(j?.qualificacao_dados, "diagnostico");
  const classificacao = classificacaoDiagnostico(j?.qualificacao_dados);
  const etapa = j ? ETAPA_INFO[j.etapa] : null;

  return (
    <dialog ref={ref} onClose={onFechar} aria-labelledby="jornada-titulo"
      className="m-auto w-[calc(100%-1.5rem)] max-w-3xl overflow-hidden rounded-2xl bg-slate-50 p-0 shadow-2xl ring-1 ring-slate-900/10 backdrop:bg-navy-950/60">
      <div className="flex max-h-[90dvh] flex-col">
        <div className="shrink-0 border-b border-slate-200 bg-white px-5 pb-3 pt-5 sm:px-6">
          <div className="flex items-start justify-between gap-3">
            <h2 id="jornada-titulo" className="flex items-center gap-2 text-lg font-semibold text-navy-950">
              <Route className="size-5 text-navy-700" aria-hidden /> Rastreamento &amp; qualificação
            </h2>
            <button type="button" onClick={onFechar} aria-label="Fechar"
              className="-m-1.5 flex size-10 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 sm:m-0 sm:size-auto sm:p-1"><X className="size-4" /></button>
          </div>
          {j && <p className="mt-1 truncate text-sm text-slate-500">{j.nome_cliente} · desde {fmtDataHora.format(new Date(j.criado_em))}</p>}
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
          {!e ? (
            <div className="flex justify-center py-12" role="status"><LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden /><span className="sr-only">Carregando…</span></div>
          ) : !j ? (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {e.erro}
            </p>
          ) : (
            <>
              <Bloco titulo="1. Origem" icone={<Megaphone className="size-4 text-navy-700" aria-hidden />}>
                <Item rotulo="Canal">{isCanal(j.canal) ? CANAL_INFO[j.canal].label : j.canal}</Item>
                <Item rotulo="Entrada">
                  {j.formulario_titulo ? `Formulário "${j.formulario_titulo}"`
                    : j.canal === "manual" || j.canal === "indicacao" ? "Cadastro no CRM"
                    : j.canal === "outbound" ? "Resposta a campanha ativa no WhatsApp" : "WhatsApp (bot ou anúncio)"}
                </Item>
                <Item rotulo="Campanha">{j.utm_campaign ?? j.ad_headline ?? "—"}</Item>
                <Item rotulo="Fonte / meio">{[j.utm_source, j.utm_medium].filter(Boolean).join(" / ") || "—"}</Item>
                {j.utm_content && <Item rotulo="Conteúdo (utm_content)">{j.utm_content}</Item>}
                {(j.ad_id || j.ad_headline) && <Item rotulo="Anúncio">{[j.ad_headline, j.ad_id && `id ${j.ad_id}`].filter(Boolean).join(" · ")}</Item>}
                <Item rotulo="IDs de clique" largo>
                  {[j.gclid && `gclid ${curto(j.gclid)}`, j.fbclid && `fbclid ${curto(j.fbclid)}`, j.ctwa_clid && `ctwa_clid ${curto(j.ctwa_clid)}`]
                    .filter(Boolean).join(" · ") || "—"}
                  {j.ref_code && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">Ref {j.ref_code}</span>}
                </Item>
                {j.advogado_campanha_id && (
                  <Item rotulo="Link individual" largo>
                    {j.advogado_campanha_id === j.advogado_id ? "Lead direcionado ao advogado da campanha" : "Campanha de outro advogado (lead transferido depois)"}
                  </Item>
                )}
              </Bloco>

              <Bloco titulo="2. Perfil & qualificação" icone={<UserRound className="size-4 text-navy-700" aria-hidden />}>
                <Item rotulo="Lead">{j.nome_cliente}</Item>
                <Item rotulo="Telefone"><TelefoneAcoes telefone={j.telefone} /></Item>
                <Item rotulo="Idade">{j.idade_lead ? `${j.idade_lead} anos` : "—"}</Item>
                <Item rotulo="Empresa (razão social)">{j.razao_social ?? "—"}</Item>
                {perfil.map((l) => <Item key={l.campo} rotulo={l.rotulo}>{l.valor}</Item>)}
                <Item rotulo="Status da qualificação" largo>
                  <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${STATUS_QUALIFICACAO_INFO[st].estilo}`}>
                    {STATUS_QUALIFICACAO_INFO[st].label}
                  </span>
                  <span className="ml-2 text-xs text-slate-500">
                    {diagnostico.length > 0 ? STATUS_DIAGNOSTICO_DESCRICAO[st] : STATUS_QUALIFICACAO_INFO[st].descricao}
                  </span>
                </Item>
                {qualif.map((l) => <Item key={l.campo} rotulo={l.rotulo}>{l.valor}</Item>)}
                {classificacao && (
                  <Item rotulo="Classificação automática (diagnóstico tributário)" largo>
                    <span className={`inline-block max-w-full break-words rounded-lg px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${PRIORIDADE_DIAGNOSTICO_INFO[classificacao.prioridade].estilo}`}>
                      {classificacao.texto}
                    </span>
                  </Item>
                )}
                {diagnostico.map((l) => <Item key={l.campo} rotulo={l.rotulo}>{l.valor}</Item>)}
                {processo.length > 0 && (
                  <Item rotulo="Processo informado" largo>
                    {processo.map((l) => `${l.rotulo}: ${l.valor}`).join(" · ")}
                  </Item>
                )}
              </Bloco>

              <Bloco titulo="3. Conversão" icone={<BadgeCheck className="size-4 text-navy-700" aria-hidden />}>
                <Item rotulo="Responsável">{j.advogado_nome ?? "Sem responsável (fila da área)"}</Item>
                <Item rotulo="Área">{isAreaJuridica(j.area) ? AREAS_JURIDICAS[j.area] : j.area}{j.tipo_caso ? ` · ${j.tipo_caso}` : ""}</Item>
                <Item rotulo="Etapa do funil">
                  <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${etapa?.cor ?? "bg-slate-100 text-slate-700 ring-slate-500/25"}`}>
                    {etapa?.label ?? j.etapa}
                  </span>
                </Item>
                <Item rotulo="Resultado">
                  <span className="flex flex-wrap gap-x-3 gap-y-1">
                    {[["Qualificado", j.qualificado], ["Convertido", j.convertido]].map(([r, v]) => (
                      <span key={String(r)} className={`inline-flex items-center gap-1 text-xs font-medium ${v ? "text-emerald-700" : "text-slate-400"}`}>
                        {v ? <CircleCheck className="size-3.5" aria-hidden /> : <CircleDashed className="size-3.5" aria-hidden />}{r}
                      </span>
                    ))}
                    {!j.ativo && <span className="text-xs text-slate-500">(encerrado)</span>}
                  </span>
                </Item>
                <Item rotulo="Conversão nos anúncios" largo>
                  {j.conversao_ads_status ? (
                    <>
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${ADS_STATUS[j.conversao_ads_status]?.estilo ?? ""}`}>
                        {ADS_STATUS[j.conversao_ads_status]?.label ?? j.conversao_ads_status}
                      </span>
                      {j.conversao_ads_eventos?.length ? (
                        <span className="ml-2 text-xs text-slate-500">{j.conversao_ads_eventos.map((x) => EVENTO[x] ?? x).join(" · ")}</span>
                      ) : null}
                    </>
                  ) : "Nenhum evento (lead sem clique de anúncio ou ainda não qualificado)"}
                </Item>
              </Bloco>
              {veConversa && <ConversaOutboundBloco fichaId={j.ficha_id} outbound={j.canal === "outbound"} />}
              <p className="text-xs text-slate-500">O relato do caso e documentos ficam só na ficha, para a equipe jurídica (sigilo profissional).</p>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
