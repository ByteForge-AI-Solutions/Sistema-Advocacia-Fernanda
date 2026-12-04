"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, FlaskConical, KeyRound, ListChecks, LoaderCircle, Plus, RotateCcw, Save, Trash2, X } from "lucide-react";
import { FormularioVisual } from "@/components/formularios/formulario-visual";
import { AREAS_JURIDICAS } from "@/lib/advogados";
import { definirTokenCapi, salvarFormulario, statusTokenCapi, type StatusToken } from "@/lib/formularios";
import {
  CORES_DESTAQUE,
  STATUS_FORMULARIO_INFO,
  TIPOS_PERGUNTA,
  TIPO_LABEL,
  definicaoDaEdicao,
  novaChave,
  slugDe,
  validarFormulario,
  type FormularioEdicao,
  type PerguntaEdicao,
  type StatusFormulario,
  type TipoPergunta,
} from "@/lib/formularios-regras";
import { CAMPOS_SALVAR_COMO, CAMPO_INFO, isCampoSalvarComo, presetDiagnosticoTributario, presetExecucaoFiscal, validarCampos } from "@/lib/qualificacao-regras";

type Aba = "geral" | "aparencia" | "perguntas" | "qualificacao" | "comportamento" | "notificacoes" | "integracoes";
const ABAS: { valor: Aba; label: string }[] = [
  { valor: "geral", label: "Geral" }, { valor: "aparencia", label: "Aparência" }, { valor: "perguntas", label: "Perguntas" },
  { valor: "qualificacao", label: "Qualificação" }, { valor: "comportamento", label: "Comportamento" },
  { valor: "notificacoes", label: "Notificações" }, { valor: "integracoes", label: "Integrações" },
];

// v18/v19: modelos de um clique na aba Perguntas.
const MODELOS = [
  { nome: "Qualificação — Execução Fiscal", modelo: presetExecucaoFiscal,
    descricao: "Responsável, conhecimento do processo, análise e melhor horário. Os dados do processo podem vir no link da campanha:",
    link: "?razao_social=…&numero_processo=…&tribunal=…" },
  { nome: "Diagnóstico de Dívidas Tributárias (8 perguntas)", modelo: presetDiagnosticoTributario,
    descricao: "Tipo, valor, regime, situação, problema, objetivo, quem decide e prazo. O CRM classifica o lead sozinho (prioridade e selo na Jornada).",
    link: null },
] as const;

const campo = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20";
const rotulo = "block text-sm font-medium text-slate-700";

function Campo({ label, children, ajuda }: { label: string; children: ReactNode; ajuda?: string }) {
  return (
    <label className="block">
      <span className={rotulo}>{label}</span>
      <span className="mt-1 block">{children}</span>
      {ajuda && <span className="mt-1 block text-xs text-slate-500">{ajuda}</span>}
    </label>
  );
}

function Interruptor({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-700">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 rounded border-slate-300" />
      {label}
    </label>
  );
}

/**
 * "Configurações do Formulário" com prévia ao vivo (v14). Sócio e marketing.
 * `advogados` (v16, só para o sócio): advogado padrão do formulário e links individuais (?adv=).
 */
export function EditorFormulario({ inicial, onFechar, onSalvo, advogados }: {
  inicial: FormularioEdicao;
  onFechar: () => void;
  onSalvo: (mensagem: string) => void;
  advogados?: { id: string; nome: string; slug: string | null }[];
}) {
  const [f, setF] = useState<FormularioEdicao>(inicial);
  const [aba, setAba] = useState<Aba>("geral");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [slugManual, setSlugManual] = useState(!!inicial.id);
  const [versaoPrevia, setVersaoPrevia] = useState(0);
  const [token, setToken] = useState<{ escopo: string; status: StatusToken | null } | null>(null);
  const [novoToken, setNovoToken] = useState("");
  const [salvandoToken, setSalvandoToken] = useState(false);

  const escopoToken = f.usar_pixel_global ? null : f.id;
  const chaveToken = escopoToken ?? "global";
  useEffect(() => {
    if (!f.usar_pixel_global && !f.id) return;
    let atual = true;
    statusTokenCapi(escopoToken).then((s) => atual && setToken({ escopo: chaveToken, status: s }), () => atual && setToken({ escopo: chaveToken, status: null }));
    return () => {
      atual = false;
    };
  }, [escopoToken, chaveToken, f.usar_pixel_global, f.id]);
  const statusToken = token?.escopo === chaveToken ? token.status : null;

  const muda = <K extends keyof FormularioEdicao>(k: K, v: FormularioEdicao[K]) => setF((x) => ({ ...x, [k]: v }));
  const mudaPergunta = (i: number, p: Partial<PerguntaEdicao>) => setF((x) => ({ ...x, perguntas: x.perguntas.map((q, j) => (j === i ? { ...q, ...p } : q)) }));
  const moverPergunta = (i: number, d: -1 | 1) => setF((x) => {
    const j = i + d;
    if (j < 0 || j >= x.perguntas.length) return x;
    const lista = [...x.perguntas];
    [lista[i], lista[j]] = [lista[j], lista[i]];
    // As regras apontam pela ordem: acompanham a troca.
    const regras = x.regras.map((r) => ({ ...r, pergunta_ordem: r.pergunta_ordem === i + 1 ? j + 1 : r.pergunta_ordem === j + 1 ? i + 1 : r.pergunta_ordem }));
    return { ...x, perguntas: lista, regras };
  });
  const removerPergunta = (i: number) => setF((x) => ({
    ...x,
    perguntas: x.perguntas.filter((_, j) => j !== i),
    regras: x.regras.filter((r) => r.pergunta_ordem !== i + 1).map((r) => ({ ...r, pergunta_ordem: r.pergunta_ordem > i + 1 ? r.pergunta_ordem - 1 : r.pergunta_ordem })),
  }));

  async function salvar() {
    const problema = validarFormulario(f) ?? validarCampos(f.perguntas);
    if (problema) {
      setErro(problema);
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      const id = await salvarFormulario(f, !!advogados && f.advogado_id !== inicial.advogado_id);
      setF((x) => ({ ...x, id }));
      setSlugManual(true);
      onSalvo(f.status === "no_ar" ? "Formulário salvo e no ar." : "Formulário salvo.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setSalvando(false);
    }
  }

  async function gravarToken(valor: string) {
    setSalvandoToken(true);
    setErro(null);
    try {
      setToken({ escopo: chaveToken, status: await definirTokenCapi(escopoToken, valor) });
      setNovoToken("");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível salvar o token.");
    } finally {
      setSalvandoToken(false);
    }
  }

  const regrasPossiveis = f.perguntas.map((p, i) => ({ ordem: i + 1, p }));

  // v18/v19: modelos de um clique. Formulário já salvo mantém endereço, título e status.
  function aplicarPreset(nome: string, modelo: (chave: () => string) => Partial<FormularioEdicao> & Pick<FormularioEdicao, "slug" | "titulo" | "subtitulo" | "status">) {
    const temConteudo = f.perguntas.some((p) => p.tipo !== "nome" && p.tipo !== "telefone") || f.regras.length > 0;
    if (temConteudo && !window.confirm(`Substituir as perguntas e regras atuais pelo modelo "${nome}"?`)) return;
    const m = modelo(novaChave);
    setF((x) => ({
      ...x, ...m,
      slug: x.id || slugManual ? x.slug : m.slug,
      titulo: x.titulo.trim() ? x.titulo : m.titulo,
      subtitulo: x.subtitulo.trim() ? x.subtitulo : m.subtitulo,
      status: x.id ? x.status : m.status,
    }));
    setErro(null);
  }

  return (
    <div className="fixed inset-0 z-40 flex items-stretch justify-center bg-slate-950/50 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Configurações do formulário">
      <div className="flex w-full max-w-7xl flex-col overflow-hidden bg-slate-50 shadow-2xl sm:rounded-xl">
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-slate-900">Configurações do formulário</h2>
            <p className="truncate text-xs text-slate-500">/f/{f.slug || "…"}</p>
          </div>
          <div className="flex items-center gap-2">
            {f.meta_test_event_code && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900 ring-1 ring-amber-300">
                <FlaskConical className="size-3.5" aria-hidden /> Modo teste da CAPI
              </span>
            )}
            <button type="button" onClick={() => void salvar()} disabled={salvando}
              className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
              {salvando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Save className="size-4" aria-hidden />} Salvar
            </button>
            <button type="button" onClick={onFechar} aria-label="Fechar" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100">
              <X className="size-5" />
            </button>
          </div>
        </header>
        {erro && <p role="alert" className="border-b border-red-200 bg-red-50 px-5 py-2 text-sm text-red-800">{erro}</p>}

        <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_420px]">
          <div className="flex min-h-0 flex-col">
            <div role="tablist" aria-label="Seções" className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3">
              {ABAS.map((a) => (
                <button key={a.valor} type="button" role="tab" aria-selected={aba === a.valor} onClick={() => setAba(a.valor)}
                  className={`-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium ${aba === a.valor ? "border-navy-700 text-navy-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
                  {a.label}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
              {aba === "geral" && (
                <>
                  <Campo label="Título">
                    <input className={campo} value={f.titulo} maxLength={120} onChange={(e) => {
                      const titulo = e.target.value;
                      setF((x) => ({ ...x, titulo, slug: slugManual ? x.slug : slugDe(titulo) }));
                    }} />
                  </Campo>
                  <Campo label="Subtítulo"><textarea className={campo} rows={2} maxLength={300} value={f.subtitulo} onChange={(e) => muda("subtitulo", e.target.value)} /></Campo>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Campo label="Endereço (slug)" ajuda="Letras minúsculas, números e hífens.">
                      <input className={campo} value={f.slug} maxLength={60} onChange={(e) => { setSlugManual(true); muda("slug", slugDe(e.target.value)); }} />
                    </Campo>
                    <Campo label="Texto do botão inicial"><input className={campo} value={f.texto_botao} maxLength={40} onChange={(e) => muda("texto_botao", e.target.value)} /></Campo>
                    <Campo label="Status">
                      <select className={campo} value={f.status} onChange={(e) => muda("status", e.target.value as StatusFormulario)}>
                        {(Object.keys(STATUS_FORMULARIO_INFO) as StatusFormulario[]).map((s) => <option key={s} value={s}>{STATUS_FORMULARIO_INFO[s].label}</option>)}
                      </select>
                    </Campo>
                    {advogados && (
                      <Campo label="Advogado padrão (opcional)" ajuda="Sem link individual (?adv=), o lead qualificado vai direto para ele, sem rodízio.">
                        <select className={campo} value={f.advogado_id ?? ""} onChange={(e) => muda("advogado_id", e.target.value || null)}>
                          <option value="">Nenhum (fila da área)</option>
                          {advogados.map((a) => <option key={a.id} value={a.id}>{a.nome}</option>)}
                        </select>
                      </Campo>
                    )}
                    <Campo label="Área jurídica do lead" ajuda="Sem advogado (padrão ou ?adv=), a ficha entra sem responsável nesta área.">
                      <select className={campo} value={f.area_juridica} onChange={(e) => muda("area_juridica", e.target.value)}>
                        {Object.entries(AREAS_JURIDICAS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </Campo>
                  </div>
                  {advogados && f.slug && (
                    <div className="rounded-lg bg-white p-3 text-xs text-slate-600 ring-1 ring-slate-200">
                      <p className="font-medium text-slate-800">Links individuais (o lead vai direto para o advogado)</p>
                      <ul className="mt-1.5 space-y-1">
                        {advogados.filter((a) => a.slug).map((a) => (
                          <li key={a.id} className="truncate"><span className="text-slate-500">{a.nome}:</span> <code className="text-slate-700">/f/{f.slug}?adv={a.slug}</code></li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}

              {aba === "aparencia" && (
                <>
                  <fieldset>
                    <legend className={rotulo}>Cor de destaque</legend>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {CORES_DESTAQUE.map((c) => (
                        <button key={c} type="button" onClick={() => muda("cor", c)} aria-label={`Cor ${c}`} aria-pressed={f.cor === c}
                          className={`size-9 rounded-full ring-offset-2 ${f.cor === c ? "ring-2 ring-slate-900" : ""}`} style={{ backgroundColor: c }} />
                      ))}
                    </div>
                  </fieldset>
                  <Campo label="Tema">
                    <select className={campo} value={f.tema} onChange={(e) => muda("tema", e.target.value === "escuro" ? "escuro" : "claro")}>
                      <option value="claro">Claro</option><option value="escuro">Escuro</option>
                    </select>
                  </Campo>
                </>
              )}

              {aba === "perguntas" && (
                <>
                  {MODELOS.map((m) => (
                    <div key={m.nome} className="flex flex-col gap-3 rounded-xl border border-navy-100 bg-navy-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 text-sm text-slate-700">
                        <p className="font-medium text-navy-950">Modelo: {m.nome}</p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {m.descricao}
                          {m.link && <code className="ml-1 break-all rounded bg-white px-1 text-slate-700">{m.link}</code>}
                        </p>
                      </div>
                      <button type="button" onClick={() => aplicarPreset(m.nome, m.modelo)} aria-label={`Usar modelo ${m.nome}`}
                        className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50">
                        <ListChecks className="size-4" aria-hidden /> Usar modelo
                      </button>
                    </div>
                  ))}
                  {f.perguntas.map((p, i) => (
                    <div key={p.chave} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="flex items-start gap-3">
                        <span className="mt-2 text-sm font-semibold tabular-nums text-slate-400">{i + 1}</span>
                        <div className="flex-1 space-y-3">
                          <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
                            <input className={campo} value={p.texto_pergunta} maxLength={300} aria-label={`Texto da pergunta ${i + 1}`}
                              onChange={(e) => mudaPergunta(i, { texto_pergunta: e.target.value })} />
                            <select className={campo} value={p.tipo} aria-label={`Tipo da pergunta ${i + 1}`} onChange={(e) => {
                              const tipo = e.target.value as TipoPergunta;
                              mudaPergunta(i, { tipo, opcoes: tipo === "multipla_escolha" && p.opcoes.length < 2
                                ? [{ rotulo: "Sim", pontos: 1, desqualifica: false }, { rotulo: "Não", pontos: 0, desqualifica: false }] : p.opcoes,
                                campo: tipo === "nome" || tipo === "telefone" ? null : p.campo });
                            }}>
                              {TIPOS_PERGUNTA.map((t) => <option key={t} value={t}>{TIPO_LABEL[t]}</option>)}
                            </select>
                          </div>
                          {p.tipo !== "nome" && p.tipo !== "telefone" && (
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                              <Interruptor checked={p.obrigatoria} onChange={(v) => mudaPergunta(i, { obrigatoria: v })} label="Obrigatória" />
                              <label className="flex items-center gap-2 text-sm text-slate-700" title="Grava a resposta como dado estruturado do lead (Jornada do lead e classificação automática)">
                                <span className="shrink-0">Salvar como</span>
                                <select className={`${campo} sm:w-64`} value={p.campo ?? ""} aria-label={`Salvar a resposta da pergunta ${i + 1} como`}
                                  onChange={(e) => mudaPergunta(i, { campo: isCampoSalvarComo(e.target.value) ? e.target.value : null })}>
                                  <option value="">Só no resumo da ficha</option>
                                  {CAMPOS_SALVAR_COMO.filter((c) => CAMPO_INFO[c].tipos.includes(p.tipo) || c === p.campo).map((c) => (
                                    <option key={c} value={c}>{CAMPO_INFO[c].label}</option>
                                  ))}
                                </select>
                              </label>
                            </div>
                          )}
                          {p.tipo === "multipla_escolha" && (
                            <div className="space-y-2">
                              {p.opcoes.map((o, k) => (
                                <div key={k} className="grid grid-cols-[1fr_80px_auto_auto] items-center gap-2">
                                  <input className={campo} value={o.rotulo} maxLength={120} aria-label={`Opção ${k + 1}`}
                                    onChange={(e) => mudaPergunta(i, { opcoes: p.opcoes.map((x, m) => (m === k ? { ...x, rotulo: e.target.value } : x)) })} />
                                  <input className={campo} type="number" value={o.pontos} aria-label={`Pontos da opção ${k + 1}`} min={-999} max={999}
                                    onChange={(e) => mudaPergunta(i, { opcoes: p.opcoes.map((x, m) => (m === k ? { ...x, pontos: Math.trunc(e.target.valueAsNumber || 0) } : x)) })} />
                                  <label className="flex items-center gap-1 text-xs text-slate-600" title="Escolher esta opção desqualifica o lead">
                                    <input type="checkbox" checked={o.desqualifica} className="size-4 rounded border-slate-300"
                                      onChange={(e) => mudaPergunta(i, { opcoes: p.opcoes.map((x, m) => (m === k ? { ...x, desqualifica: e.target.checked } : x)) })} />
                                    Desqualifica
                                  </label>
                                  <button type="button" aria-label={`Remover opção ${k + 1}`} disabled={p.opcoes.length <= 2}
                                    onClick={() => mudaPergunta(i, { opcoes: p.opcoes.filter((_, m) => m !== k) })} className="rounded p-1.5 text-slate-400 hover:text-red-600 disabled:opacity-30">
                                    <Trash2 className="size-4" />
                                  </button>
                                </div>
                              ))}
                              {p.opcoes.length < 12 && (
                                <button type="button" onClick={() => mudaPergunta(i, { opcoes: [...p.opcoes, { rotulo: "", pontos: 0, desqualifica: false }] })}
                                  className="text-xs font-medium text-navy-700 hover:text-navy-900">+ Opção</button>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-col gap-1">
                          <button type="button" aria-label="Subir" onClick={() => moverPergunta(i, -1)} disabled={i === 0} className="rounded p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"><ArrowUp className="size-4" /></button>
                          <button type="button" aria-label="Descer" onClick={() => moverPergunta(i, 1)} disabled={i === f.perguntas.length - 1} className="rounded p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"><ArrowDown className="size-4" /></button>
                          <button type="button" aria-label="Remover pergunta" onClick={() => removerPergunta(i)} disabled={f.perguntas.length <= 1} className="rounded p-1 text-slate-400 hover:text-red-600 disabled:opacity-30"><Trash2 className="size-4" /></button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {f.perguntas.length < 30 && (
                    <button type="button" onClick={() => setF((x) => ({ ...x, perguntas: [...x.perguntas, { chave: novaChave(), texto_pergunta: "", tipo: "texto_curto", obrigatoria: true, opcoes: [] }] }))}
                      className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50">
                      <Plus className="size-4" aria-hidden /> Adicionar pergunta
                    </button>
                  )}
                </>
              )}

              {aba === "qualificacao" && (
                <>
                  <p className="text-sm text-slate-600">
                    Ordem: <strong>desqualificar</strong> vence tudo (opção marcada ou regra); depois, uma regra <strong>qualificar</strong>;
                    por fim, a soma dos pontos das opções precisa chegar à pontuação mínima.
                  </p>
                  <Campo label="Pontuação mínima para qualificar">
                    <input className={`${campo} max-w-[140px]`} type="number" min={-100} max={1000} value={f.pontuacao_minima}
                      onChange={(e) => muda("pontuacao_minima", Math.trunc(e.target.valueAsNumber || 0))} />
                  </Campo>
                  <div className="space-y-2">
                    {f.regras.map((r, i) => (
                      <div key={r.chave} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-[1.4fr_120px_1fr_140px_auto]">
                        <select className={campo} value={r.pergunta_ordem} aria-label="Pergunta" onChange={(e) => setF((x) => ({ ...x, regras: x.regras.map((y, j) => (j === i ? { ...y, pergunta_ordem: Number(e.target.value) } : y)) }))}>
                          {regrasPossiveis.map(({ ordem, p }) => <option key={ordem} value={ordem}>{ordem}. {p.texto_pergunta || TIPO_LABEL[p.tipo]}</option>)}
                        </select>
                        <select className={campo} value={r.operador} aria-label="Condição" onChange={(e) => setF((x) => ({ ...x, regras: x.regras.map((y, j) => (j === i ? { ...y, operador: e.target.value as typeof r.operador } : y)) }))}>
                          <option value="igual">é igual a</option><option value="diferente">é diferente de</option><option value="contem">contém</option>
                        </select>
                        <input className={campo} value={r.valor} maxLength={120} aria-label="Valor" onChange={(e) => setF((x) => ({ ...x, regras: x.regras.map((y, j) => (j === i ? { ...y, valor: e.target.value } : y)) }))} />
                        <select className={campo} value={r.acao} aria-label="Ação" onChange={(e) => setF((x) => ({ ...x, regras: x.regras.map((y, j) => (j === i ? { ...y, acao: e.target.value === "qualificar" ? "qualificar" : "desqualificar" } : y)) }))}>
                          <option value="qualificar">qualifica</option><option value="desqualificar">desqualifica</option>
                        </select>
                        <button type="button" aria-label="Remover regra" onClick={() => setF((x) => ({ ...x, regras: x.regras.filter((_, j) => j !== i) }))} className="rounded p-2 text-slate-400 hover:text-red-600"><Trash2 className="size-4" /></button>
                      </div>
                    ))}
                    <button type="button" onClick={() => setF((x) => ({ ...x, regras: [...x.regras, { chave: novaChave(), pergunta_ordem: 1, operador: "igual", valor: "", acao: "desqualificar" }] }))}
                      className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-navy-800 ring-1 ring-inset ring-navy-200 hover:bg-navy-50">
                      <Plus className="size-4" aria-hidden /> Adicionar regra
                    </button>
                  </div>
                </>
              )}

              {aba === "comportamento" && (
                <>
                  <Interruptor checked={f.redirecionar_whatsapp_apenas_qualificados} onChange={(v) => muda("redirecionar_whatsapp_apenas_qualificados", v)}
                    label="Levar ao WhatsApp só quem for qualificado" />
                  <Campo label="WhatsApp do escritório (opcional)" ajuda="Vazio = número padrão do escritório (secret WHATSAPP_ESCRITORIO).">
                    <input className={campo} inputMode="tel" value={f.whatsapp_destino} onChange={(e) => muda("whatsapp_destino", e.target.value)} placeholder="55 66 99999-0000" />
                  </Campo>
                  <Campo label="Mensagem para quem foi qualificado"><textarea className={campo} rows={2} maxLength={300} value={f.mensagem_sucesso} onChange={(e) => muda("mensagem_sucesso", e.target.value)} /></Campo>
                  <Campo label="Mensagem de encerramento (não qualificado)"><textarea className={campo} rows={3} maxLength={500} value={f.mensagem_desqualificado} onChange={(e) => muda("mensagem_desqualificado", e.target.value)} /></Campo>
                </>
              )}

              {aba === "notificacoes" && (
                <>
                  <Campo label="Texto que o lead envia no WhatsApp" ajuda="Variáveis: {nome} e {ref}. O código {ref} liga a conversa do bot a este lead.">
                    <textarea className={campo} rows={3} maxLength={500} value={f.mensagem_whatsapp_template} onChange={(e) => muda("mensagem_whatsapp_template", e.target.value)} />
                  </Campo>
                  <p className="rounded-lg bg-white p-3 text-sm text-slate-600 ring-1 ring-slate-200">
                    Lead qualificado entra na fila do CRM como ficha <strong>sem responsável</strong> da área escolhida: os titulares da área e os sócios
                    veem e assumem. Quando ele chama no WhatsApp, o bot continua na mesma ficha.
                  </p>
                </>
              )}

              {aba === "integracoes" && (
                <>
                  <fieldset className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                    <legend className="px-1 text-sm font-semibold text-slate-900">Meta Pixel e Conversions API</legend>
                    <Interruptor checked={f.usar_pixel_global} onChange={(v) => muda("usar_pixel_global", v)} label="Usar o pixel global (aba Integrações do marketing)" />
                    {!f.usar_pixel_global && (
                      <Campo label="Pixel próprio deste formulário"><input className={campo} inputMode="numeric" value={f.meta_pixel_id} onChange={(e) => muda("meta_pixel_id", e.target.value.replace(/\D/g, ""))} /></Campo>
                    )}
                    <Campo label="Código de teste (test_event_code)" ajuda="Preenchido = eventos só aparecem em “Testar eventos” no Gerenciador de Eventos.">
                      <input className={campo} value={f.meta_test_event_code} maxLength={24} placeholder="TEST12345" onChange={(e) => muda("meta_test_event_code", e.target.value.trim())} />
                    </Campo>
                    {f.meta_test_event_code && (
                      <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <FlaskConical className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Modo teste ativo: as conversões deste formulário não contam nas campanhas. Apague o código antes de anunciar.
                      </p>
                    )}
                    <div className="rounded-lg bg-slate-50 p-3">
                      <p className="flex items-center gap-1.5 text-sm font-medium text-slate-800"><KeyRound className="size-4" aria-hidden /> Token da Conversions API ({f.usar_pixel_global ? "global" : "deste formulário"})</p>
                      {!f.usar_pixel_global && !f.id ? (
                        <p className="mt-1 text-xs text-slate-500">Salve o formulário para cadastrar o token do pixel próprio.</p>
                      ) : (
                        <>
                          <p className="mt-1 text-xs text-slate-600">
                            {statusToken?.token_configurado ? `Configurado (${statusToken.final}). O token nunca é exibido.` : "Nenhum token cadastrado."}
                          </p>
                          <div className="mt-2 flex gap-2">
                            <input type="password" autoComplete="off" className={campo} value={novoToken} placeholder="Colar novo token" onChange={(e) => setNovoToken(e.target.value)} />
                            <button type="button" disabled={salvandoToken || !novoToken} onClick={() => void gravarToken(novoToken)}
                              className="shrink-0 rounded-lg bg-navy-900 px-3 text-sm font-semibold text-white disabled:opacity-50">Salvar</button>
                            {statusToken?.token_configurado && (
                              <button type="button" disabled={salvandoToken} onClick={() => void gravarToken("")} className="shrink-0 rounded-lg px-3 text-sm text-red-700 ring-1 ring-inset ring-red-200">Remover</button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </fieldset>
                  <fieldset className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                    <legend className="px-1 text-sm font-semibold text-slate-900">Google Sheets</legend>
                    <Interruptor checked={f.google_sheets_ativo} onChange={(v) => muda("google_sheets_ativo", v)} label="Enviar leads qualificados para uma planilha" />
                    {f.google_sheets_ativo && (
                      <Campo label="URL do Web App do Apps Script" ajuda="Só https://script.google.com/macros/s/…/exec. Vão nome, telefone, status e UTMs; as respostas não.">
                        <input className={campo} value={f.google_sheets_webhook_url} onChange={(e) => muda("google_sheets_webhook_url", e.target.value.trim())} />
                      </Campo>
                    )}
                  </fieldset>
                </>
              )}
            </div>
          </div>

          <aside aria-label="Prévia ao vivo" className="hidden min-h-0 flex-col border-l border-slate-200 bg-slate-100 lg:flex">
            <div className="flex items-center justify-between px-4 py-2.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Prévia ao vivo</p>
              <button type="button" onClick={() => setVersaoPrevia((v) => v + 1)} className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900">
                <RotateCcw className="size-3.5" aria-hidden /> Recomeçar
              </button>
            </div>
            <div className="mx-4 mb-4 min-h-0 flex-1 overflow-y-auto rounded-xl shadow-inner ring-1 ring-slate-300">
              <FormularioVisual key={versaoPrevia} def={definicaoDaEdicao(f)} previa
                onEnviar={async () => ({ status: "qualificado", mensagem: f.mensagem_sucesso, whatsappUrl: null })} />
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
