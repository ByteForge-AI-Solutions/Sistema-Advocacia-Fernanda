"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Bot, CircleAlert, CircleCheck, LoaderCircle, MessageSquareText, Search, Send } from "lucide-react";
import { contemDocumentoPessoal } from "@/lib/documento-regras";
import { buscarHistoricoMotor, enviarTemplateIndividual, type ResultadoEnvioTemplate } from "@/lib/outbound";
import {
  NOME_VARIAVEL_LABEL,
  exemploVariavel,
  formatarTelefone,
  normalizarTelefoneE164,
  previaTemplate,
  primeiroNomeDe,
  rotuloVariavel,
  tituloTemplate,
  validarEnvioTemplate,
  type ErrosEnvio,
  type HistoricoMotor,
  type TemplateCatalogo,
} from "@/lib/outbound-regras";
import { CatalogoTemplates } from "./catalogo-templates";
import { ConversaMensagens } from "./conversa-mensagens";
import { campoOutbound } from "./nova-campanha-form";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtDataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const TIPO_INPUT: Record<string, "text" | "url"> = { link: "url" };

/**
 * Envio individual de um dos templates do catálogo (v23): confirmação de reunião, lembretes 24h/1h,
 * reagendamento, follow-up… A equipe informa o telefone, escolhe o template, preenche as variáveis com
 * prévia e dispara na hora pelo Motor. A rota confere sessão, cargo, "Não contatar" e o corpo; o Motor
 * bloqueia opt-out e grava no histórico do lead (se o número for lead de campanha).
 */
export function EnviarTemplateIndividual({ catalogo, carregandoCatalogo, erroCatalogo, onEnviado }: {
  catalogo: TemplateCatalogo[];
  carregandoCatalogo: boolean;
  erroCatalogo: string | null;
  onEnviado: (mensagem: string) => void;
}) {
  const [telefone, setTelefone] = useState("");
  const [templateNome, setTemplateNome] = useState<string | null>(null);
  const [valores, setValores] = useState<Record<string, string>>({});
  // undefined = não consultado; null = número não é lead de campanha no Motor.
  const [consulta, setConsulta] = useState<{ telefone: string; historico: HistoricoMotor | null } | undefined>(undefined);
  const [consultando, setConsultando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erros, setErros] = useState<ErrosEnvio>({});
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ResultadoEnvioTemplate | null>(null);

  const template = catalogo.find((t) => t.nome === templateNome) ?? null;
  const tel = normalizarTelefoneE164(telefone);
  // A consulta só vale para o telefone que está no campo.
  const historico = consulta && tel.ok && consulta.telefone === tel.telefone ? consulta.historico : undefined;
  const lead = historico?.lead ?? null;
  const automaticos = useMemo(
    () => (lead ? { nome: primeiroNomeDe(lead.nome), empresa: lead.empresa ?? "" } : {}) as Record<string, string>,
    [lead],
  );
  const previa = template ? previaTemplate(template, valores, automaticos) : null;

  const consultar = async () => {
    if (!tel.ok) {
      setErros({ telefone: "Informe um celular válido para consultar." });
      return;
    }
    setConsultando(true);
    setErro(null);
    try {
      setConsulta({ telefone: tel.telefone, historico: await buscarHistoricoMotor(tel.telefone) });
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Falha ao consultar o Motor.");
    } finally {
      setConsultando(false);
    }
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setErro(null);
    setResultado(null);
    const v = validarEnvioTemplate(
      { template: templateNome ?? "", telefone, variaveis: valores },
      { template, contemDocumento: contemDocumentoPessoal, leadEncontrado: !!lead },
    );
    if (!v.ok) {
      setErros(v.erros);
      return;
    }
    setErros({});
    if (!template || !confirm(`Enviar "${tituloTemplate(template)}" agora para ${formatarTelefone(v.envio.telefone)}${lead ? ` (${lead.nome})` : ""}?`)) return;
    setEnviando(true);
    try {
      const r = await enviarTemplateIndividual(v.envio);
      setResultado(r);
      setValores({});
      onEnviado(`Template "${tituloTemplate(template)}" enviado.`);
      if (consulta && tel.ok && consulta.telefone === tel.telefone) void consultar();
    } catch (e2) {
      setErro(e2 instanceof Error ? e2.message : "Falha ao enviar o template.");
    } finally {
      setEnviando(false);
    }
  };

  return (
    <section aria-labelledby="titulo-envio-individual" className="mt-8 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="titulo-envio-individual" className="flex items-center gap-2 text-base font-semibold text-slate-900">
        <MessageSquareText className="size-5 text-navy-700" aria-hidden /> Enviar template individual
      </h2>
      <p className="mt-1 text-xs text-slate-500">
        Para um contato só: confirmação de reunião, lembretes 24h/1h, reagendamento… Sai na hora pelo WhatsApp oficial do escritório.
        Números marcados como &quot;Não contatar&quot; no CRM ou que pediram para sair no WhatsApp são bloqueados.
      </p>

      <form onSubmit={enviar} noValidate className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <div>
            <label htmlFor="envio-telefone" className="block text-xs font-medium text-slate-600">Telefone do contato (WhatsApp)</label>
            <div className="mt-1 flex gap-2">
              <input id="envio-telefone" value={telefone} inputMode="tel" autoComplete="off" maxLength={32}
                onChange={(e) => { setTelefone(e.target.value); setResultado(null); setErros((x) => ({ ...x, telefone: undefined })); }}
                placeholder="(65) 99999-1234" aria-invalid={!!erros.telefone} className={`${campoOutbound} flex-1`} />
              <button type="button" onClick={() => void consultar()} disabled={consultando || !telefone.trim()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-navy-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50 disabled:opacity-60">
                {consultando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Search className="size-4" aria-hidden />}
                Consultar no Motor
              </button>
            </div>
            {erros.telefone ? <p className="mt-1 text-xs text-red-700">{erros.telefone}</p>
              : tel.ok && <p className="mt-1 text-xs text-slate-500">Envio para {formatarTelefone(tel.telefone)}</p>}
          </div>

          <div>
            <p className="text-xs font-medium text-slate-600">Template</p>
            <div className="mt-2">
              {carregandoCatalogo ? (
                <p className="flex items-center gap-2 text-sm text-slate-500" role="status"><LoaderCircle className="size-4 animate-spin" aria-hidden /> Carregando o catálogo…</p>
              ) : erroCatalogo ? (
                <p role="alert" className="flex items-start gap-2 text-sm text-red-700"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erroCatalogo}</p>
              ) : (
                <CatalogoTemplates templates={catalogo} selecionado={templateNome} nome="template-envio" colunas={3} desabilitado={enviando}
                  onSelecionar={(t) => { setTemplateNome(t.nome); setErros({}); setResultado(null); }} />
              )}
            </div>
            {erros.template && <p className="mt-1 text-xs text-red-700">{erros.template}</p>}
          </div>

          {template && template.variaveis.length > 0 && (
            <fieldset className="rounded-lg bg-slate-50 p-3">
              <legend className="sr-only">Campos do template</legend>
              <p className="text-xs font-semibold text-slate-700">Campos de &quot;{tituloTemplate(template)}&quot;</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {template.variaveis.map((v) => {
                  const automatico = automaticos[v.nome];
                  const erroCampo = erros[`var_${v.nome}`];
                  return (
                    <label key={v.nome} className="block text-xs font-medium text-slate-600">
                      {rotuloVariavel(v)}{v.campo_lead && lead ? "" : " *"}
                      <input type={TIPO_INPUT[v.nome] ?? "text"} value={valores[v.nome] ?? ""} maxLength={1024} disabled={enviando}
                        onChange={(e) => { setValores((x) => ({ ...x, [v.nome]: e.target.value })); setErros((x) => ({ ...x, [`var_${v.nome}`]: undefined })); }}
                        placeholder={automatico ? `${automatico} (do lead)` : `ex.: ${exemploVariavel(v.nome) || NOME_VARIAVEL_LABEL[v.nome] || v.nome}`}
                        aria-invalid={!!erroCampo} className={`${campoOutbound} mt-1`} />
                      <span className={`mt-0.5 block font-normal ${erroCampo ? "text-red-700" : "text-slate-500"}`}>
                        {erroCampo ?? (v.campo_lead ? "Vazio: o Motor usa o do lead (só se o número for lead de campanha)." : v.descricao)}
                      </span>
                    </label>
                  );
                })}
              </div>
              {erros.variaveis && <p className="mt-2 text-xs text-red-700">{erros.variaveis}</p>}
            </fieldset>
          )}

          {erro && (
            <p role="alert" className="flex items-start gap-2 text-sm text-red-700"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erro}</p>
          )}
          {resultado && (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-inset ring-emerald-200">
              <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
              Enviado para {formatarTelefone(resultado.telefone)}.{" "}
              {resultado.historico_registrado ? "Registrado no histórico do lead no Motor." : "O número não é lead de campanha: o envio não fica no histórico do Motor."}
            </p>
          )}
          <button type="submit" disabled={enviando || !template || !telefone.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
            {enviando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
            Enviar agora
          </button>
        </div>

        <aside aria-label="Prévia e contato" className="min-w-0 space-y-4">
          <div className="rounded-xl bg-[#e9e3da] p-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-600">Prévia</p>
            {template && previa ? (
              <div className="mt-2 rounded-lg rounded-tl-none bg-white p-3 text-sm text-slate-800 shadow-sm">
                <p className="font-semibold text-slate-900">{tituloTemplate(template)}</p>
                <p className="mt-1 whitespace-pre-line">{previa.texto}</p>
                {previa.linhas.length > 0 && (
                  <dl className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs">
                    {previa.linhas.map((l) => (
                      <div key={l.rotulo} className="flex gap-2">
                        <dt className="shrink-0 text-slate-500">{l.rotulo}:</dt>
                        <dd className={`min-w-0 break-words ${l.pendente ? "italic text-red-700" : "font-medium text-slate-900"}`}>{l.valor}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {!previa.exata && (
                  <p className="mt-2 text-[11px] text-slate-500">O texto final é o aprovado na Meta; aqui aparecem a finalidade e o que entra em cada variável.</p>
                )}
              </div>
            ) : (
              <p className="mt-2 text-sm text-slate-600">Escolha um template para ver a prévia.</p>
            )}
          </div>

          {historico === null && (
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 ring-1 ring-inset ring-slate-200">
              Este número não é lead de nenhuma campanha do Motor: o envio acontece, mas sem histórico no Motor. Preencha todas as variáveis.
            </p>
          )}
          {historico && (
            <div className="rounded-lg p-3 text-xs ring-1 ring-inset ring-slate-200">
              <p className="text-sm font-semibold text-slate-900">{historico.lead.nome}</p>
              <p className="text-slate-600">{[historico.lead.empresa, historico.lead.campanha_nome && `campanha "${historico.lead.campanha_nome}"`].filter(Boolean).join(" · ")}</p>
              <p className="mt-1.5 flex items-center gap-1.5 text-slate-600">
                <Bot className="size-3.5" aria-hidden />
                {historico.atendimento.ia_pausada ? `IA pausada${historico.atendimento.ia_pausada_motivo ? ` (${historico.atendimento.ia_pausada_motivo})` : ""}` : "IA atendendo"}
                {historico.atendimento.enviado_crm ? " · já veio para o CRM" : ""}
              </p>
              {historico.cadencia.proximo_template && (
                <p className="mt-1 text-slate-600">
                  Follow-up: etapa {historico.cadencia.etapa} enviada{historico.cadencia.ultimo_envio_em ? ` em ${fmtDataHora.format(new Date(historico.cadencia.ultimo_envio_em))}` : ""};
                  próximo <code className="font-mono">{historico.cadencia.proximo_template}</code>
                </p>
              )}
              {historico.atendimento.resumo_qualificacao && (
                <p className="mt-2 whitespace-pre-line rounded bg-violet-50 px-2 py-1.5 text-violet-950">
                  <span className="font-semibold">Resumo da Cláudia:</span> {historico.atendimento.resumo_qualificacao}
                </p>
              )}
              {historico.mensagens.length > 0 && (
                <details className="mt-2">
                  <summary className="cursor-pointer font-medium text-navy-800">Ver conversa ({historico.mensagens.length})</summary>
                  <div className="mt-2 max-h-80 overflow-y-auto overscroll-contain rounded-lg bg-slate-50 p-2">
                    <ConversaMensagens mensagens={historico.mensagens} />
                  </div>
                </details>
              )}
            </div>
          )}
        </aside>
      </form>
    </section>
  );
}
