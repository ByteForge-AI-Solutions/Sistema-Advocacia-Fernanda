"use client";

import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { CircleAlert, CircleCheck, FileSpreadsheet, LoaderCircle, Play, Upload } from "lucide-react";
import { importarLeadsOutbound, lerPlanilha } from "@/lib/outbound";
import {
  CAMPO_LEAD_LABEL,
  MAX_LINHAS_PLANILHA,
  TIPO_VARIAVEL_LABEL,
  chaveExtra,
  colunaSensivel,
  detectarColunas,
  detectarColunasVariaveis,
  exigenciasDaCampanha,
  fmtNum,
  formatarTelefone,
  lerMapeamentoCampanha,
  prepararLeads,
  tituloTemplate,
  type CampanhaOutbound,
  type CampoLead,
  type MapeamentoColunas,
  type ResultadoImportacao,
  type TemplateCatalogo,
} from "@/lib/outbound-regras";
import { campoOutbound } from "./nova-campanha-form";

const LINHAS_PREVIA = 50;

/**
 * Importação de leads: a planilha (.csv/.xlsx) é lida e limpa no navegador (telefones em E.164,
 * duplicados e inválidos fora) e só os leads válidos vão para o Motor, em lotes de até 1.000.
 * v23: as colunas pedidas seguem exatamente as variáveis do template da campanha; linha sem valor para
 * uma variável obrigatória fica de fora (o Motor falharia o envio dela).
 */
export function ImportarPlanilha({ campanhas, catalogo, onImportado, onIniciar }: {
  campanhas: CampanhaOutbound[];
  catalogo: TemplateCatalogo[];
  onImportado: () => void;
  onIniciar: (campanha: CampanhaOutbound) => Promise<void>;
}) {
  const elegiveis = campanhas.filter((c) => c.status !== "concluida");
  const [campanhaId, setCampanhaId] = useState("");
  const [arquivo, setArquivo] = useState<string | null>(null);
  const [tabela, setTabela] = useState<string[][] | null>(null);
  const [mapa, setMapa] = useState<MapeamentoColunas>({ nome: null, telefone: null, empresa: null, segmento: null });
  // Escolhas manuais das colunas das variáveis "extras.<chave>" (o resto é detectado pelo cabeçalho).
  const [colunasEscolhidas, setColunasEscolhidas] = useState<Record<string, number | null>>({});
  const [incluirExtras, setIncluirExtras] = useState(true);
  const [soProblemas, setSoProblemas] = useState(false);
  const [lendo, setLendo] = useState(false);
  const [progresso, setProgresso] = useState<{ feitos: number; total: number } | null>(null);
  const [resultado, setResultado] = useState<{ campanha: CampanhaOutbound; r: ResultadoImportacao } | null>(null);
  const [iniciando, setIniciando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const entrada = useRef<HTMLInputElement>(null);

  const campanha = elegiveis.find((c) => c.id === campanhaId) ?? null;
  const cabecalho = useMemo(() => tabela?.[0] ?? [], [tabela]);
  const template = campanha ? catalogo.find((t) => t.nome === campanha.template_nome) ?? null : null;
  // Memos só sobre props/estado (React Compiler): a campanha é achada de novo dentro de cada um.
  const variaveisCampanha = useMemo(() => {
    const c = campanhas.find((x) => x.id === campanhaId);
    return c ? lerMapeamentoCampanha(c.variaveis_mapeamento) : [];
  }, [campanhas, campanhaId]);
  const exigencias = useMemo(() => {
    const c = campanhas.find((x) => x.id === campanhaId);
    return c ? exigenciasDaCampanha(c, catalogo) : { campos: [], extras: [] };
  }, [campanhas, campanhaId, catalogo]);
  const colunasVariaveis = useMemo(
    () => ({ ...detectarColunasVariaveis(cabecalho, exigencias), ...colunasEscolhidas }),
    [cabecalho, exigencias, colunasEscolhidas],
  );
  const preparo = useMemo(
    () => (tabela ? prepararLeads(tabela, mapa, incluirExtras, { exigencias, colunasVariaveis }) : null),
    [tabela, mapa, incluirExtras, exigencias, colunasVariaveis],
  );
  const obrigatorio = (c: CampoLead) => c === "telefone" || c === "nome" || exigencias.campos.some((x) => x.campo === c && x.obrigatorio);
  const variaveisDoCampo = (c: CampoLead) => exigencias.campos.find((x) => x.campo === c)?.variaveis ?? [];
  const enviando = progresso !== null;
  // Status atual da campanha (a lista é recarregada depois da importação).
  const campanhaDoResultado = resultado ? campanhas.find((c) => c.id === resultado.campanha.id) ?? resultado.campanha : null;

  const escolherArquivo = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setErro(null);
    setResultado(null);
    setLendo(true);
    try {
      const t = await lerPlanilha(f);
      if (t.length < 2) throw new Error("A planilha precisa de um cabeçalho e pelo menos uma linha de dados.");
      setTabela(t);
      setArquivo(f.name);
      setMapa(detectarColunas(t[0]));
      setColunasEscolhidas({});
    } catch (e2) {
      setTabela(null);
      setArquivo(null);
      setErro(e2 instanceof Error ? e2.message : "Não foi possível ler a planilha.");
    } finally {
      setLendo(false);
    }
  };

  const importar = async () => {
    if (!campanha || !preparo?.leads.length) return;
    setErro(null);
    setResultado(null);
    setProgresso({ feitos: 0, total: 1 });
    const { resultado: r, erro: falha } = await importarLeadsOutbound(campanha.id, preparo.leads, (feitos, total) => setProgresso({ feitos, total }));
    setProgresso(null);
    if (r.recebidos > 0) {
      setResultado({ campanha, r });
      onImportado();
    }
    if (falha) setErro(r.recebidos > 0 ? `${falha} Os lotes anteriores já foram aceitos; reenviar a planilha não duplica leads.` : falha);
    else {
      setTabela(null);
      setArquivo(null);
    }
  };

  const iniciar = async () => {
    if (!campanhaDoResultado) return;
    setIniciando(true);
    setErro(null);
    try {
      await onIniciar(campanhaDoResultado);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Falha ao iniciar o disparo.");
    } finally {
      setIniciando(false);
    }
  };

  const linhasPrevia = (preparo?.linhas ?? []).filter((l) => !soProblemas || l.problema).slice(0, LINHAS_PREVIA);

  return (
    <section aria-labelledby="titulo-importar" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="titulo-importar" className="text-base font-semibold text-slate-900">Importar leads e disparar</h2>
      <p className="mt-1 text-xs text-slate-500">
        Planilha .csv ou .xlsx (1ª aba), com cabeçalho, até {fmtNum.format(MAX_LINHAS_PLANILHA)} linhas. Os telefones viram 55 + DDD + número;
        fixos, inválidos e repetidos ficam de fora. O Motor ainda ignora quem já está na campanha ou pediu para não receber mensagens.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block text-xs font-medium text-slate-600">
          Campanha
          <select value={campanhaId} onChange={(e) => setCampanhaId(e.target.value)} className={`${campoOutbound} mt-1`} disabled={enviando}>
            <option value="">{elegiveis.length ? "Escolha a campanha" : "Crie uma campanha primeiro"}</option>
            {elegiveis.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </label>
        <div className="text-xs font-medium text-slate-600">
          Planilha
          <input ref={entrada} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => void escolherArquivo(e)} className="sr-only" id="arquivo-leads" disabled={lendo || enviando} />
          <button type="button" onClick={() => entrada.current?.click()} disabled={lendo || enviando}
            className="mt-1 flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-sm font-medium text-navy-800 hover:bg-slate-50 disabled:opacity-60">
            {lendo ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Upload className="size-4" aria-hidden />}
            {arquivo ? <span className="truncate">{arquivo}</span> : "Escolher arquivo"}
          </button>
        </div>
      </div>

      {preparo && tabela && (
        <>
          <fieldset className="mt-4 grid gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-4">
            <legend className="sr-only">Colunas da planilha</legend>
            {(Object.keys(CAMPO_LEAD_LABEL) as CampoLead[]).map((c) => (
              <label key={c} className="block text-xs font-medium text-slate-600">
                {CAMPO_LEAD_LABEL[c]}{obrigatorio(c) ? " *" : ""}
                {variaveisDoCampo(c).length > 0 && (
                  <span className="ml-1 font-mono text-[10px] text-navy-700">{variaveisDoCampo(c).map((n) => `{{${n}}}`).join(" ")}</span>
                )}
                <select value={mapa[c] ?? ""} disabled={enviando}
                  onChange={(e) => setMapa((m) => ({ ...m, [c]: e.target.value === "" ? null : Number(e.target.value) }))}
                  className={`${campoOutbound} mt-1`}>
                  <option value="">—</option>
                  {cabecalho.map((h, i) => <option key={i} value={i}>{h || `Coluna ${i + 1}`}</option>)}
                </select>
              </label>
            ))}
          </fieldset>

          {campanha && (
            <div className="mt-3 rounded-lg p-3 ring-1 ring-inset ring-navy-200">
              <p className="text-xs font-semibold text-navy-900">
                Variáveis do template {template ? `"${tituloTemplate(template)}"` : <code className="font-mono">{campanha.template_nome}</code>}
              </p>
              {variaveisCampanha.length === 0 ? (
                <p className="mt-1 text-xs text-slate-500">Sem variáveis: basta nome e telefone.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {variaveisCampanha.map((v) => {
                    const doCatalogo = template?.variaveis.find((x) => x.posicao === v.numero);
                    const extra = v.fonte === "extra" ? exigencias.extras.find((x) => x.chave === v.valor) : null;
                    return (
                      <li key={v.numero} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700">
                        <span className="w-10 shrink-0 font-mono text-navy-700">{`{{${v.numero}}}`}</span>
                        <span className="min-w-28">{doCatalogo?.descricao ?? "Variável"}</span>
                        <span className="text-slate-400">←</span>
                        {extra ? (
                          <select aria-label={`Coluna da planilha para {{${v.numero}}}`} value={colunasVariaveis[extra.chave] ?? ""} disabled={enviando}
                            onChange={(e) => setColunasEscolhidas((m) => ({ ...m, [extra.chave]: e.target.value === "" ? null : Number(e.target.value) }))}
                            className={`${campoOutbound} w-auto min-w-40 flex-1 py-1`}>
                            <option value="">— escolha a coluna —</option>
                            {cabecalho.map((h, i) => (
                              <option key={i} value={i} disabled={colunaSensivel(chaveExtra(h))}>{h || `Coluna ${i + 1}`}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="font-medium">
                            {v.fonte === "fixo" ? `texto fixo "${v.valor}"` : v.fonte === "desconhecida" ? v.valor : TIPO_VARIAVEL_LABEL[v.fonte]}
                            {v.fonte === "nome" || v.fonte === "primeiro_nome" || v.fonte === "empresa" || v.fonte === "segmento" ? " (coluna acima)" : ""}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={incluirExtras} onChange={(e) => setIncluirExtras(e.target.checked)} disabled={enviando} />
            <span>
              Enviar as demais colunas como dados extras (para as variáveis do template)
              {incluirExtras && preparo.colunasExtras.length > 0 && (
                <span className="mt-0.5 block text-xs text-slate-500">
                  Chaves: {preparo.colunasExtras.map((x) => x.chave).join(", ")}
                </span>
              )}
              {preparo.colunasSensiveis.length > 0 && (
                <span className="mt-0.5 block text-xs text-amber-800">
                  Não enviadas (documento pessoal, LGPD): {preparo.colunasSensiveis.join(", ")}
                </span>
              )}
            </span>
          </label>

          <dl className="mt-4 grid grid-cols-3 gap-2 text-xs">
            <div className="rounded-lg bg-emerald-50 px-3 py-2">
              <dt className="text-emerald-800">Prontos para envio</dt>
              <dd className="text-base font-semibold tabular-nums text-emerald-900">{fmtNum.format(preparo.leads.length)}</dd>
            </div>
            <div className="rounded-lg bg-red-50 px-3 py-2">
              <dt className="text-red-800">Inválidos</dt>
              <dd className="text-base font-semibold tabular-nums text-red-900">{fmtNum.format(preparo.invalidos)}</dd>
            </div>
            <div className="rounded-lg bg-slate-100 px-3 py-2">
              <dt className="text-slate-600">Repetidos</dt>
              <dd className="text-base font-semibold tabular-nums text-slate-900">{fmtNum.format(preparo.duplicados)}</dd>
            </div>
          </dl>

          <div className="mt-3 flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs text-slate-500">
              <FileSpreadsheet className="size-4" aria-hidden /> Pré-visualização ({Math.min(LINHAS_PREVIA, linhasPrevia.length)} de {fmtNum.format(preparo.linhas.length)} linhas)
            </p>
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <input type="checkbox" checked={soProblemas} onChange={(e) => setSoProblemas(e.target.checked)} /> Só com problema
            </label>
          </div>
          <div className="moldura-tabela mt-2 max-h-80 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th scope="col" className="px-3 py-2 font-medium">Linha</th>
                  <th scope="col" className="px-3 py-2 font-medium">Nome</th>
                  <th scope="col" className="px-3 py-2 font-medium">Telefone na planilha</th>
                  <th scope="col" className="px-3 py-2 font-medium">WhatsApp (E.164)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {linhasPrevia.map((l) => (
                  <tr key={l.linha} className={l.problema ? "bg-red-50/50" : undefined}>
                    <td className="px-3 py-1.5 tabular-nums text-slate-400">{l.linha}</td>
                    <td className="px-3 py-1.5 text-slate-800">{l.nome || <span className="text-slate-400">—</span>}</td>
                    <td className="px-3 py-1.5 tabular-nums text-slate-500">{l.telefoneOriginal || "—"}</td>
                    <td className="px-3 py-1.5 tabular-nums">
                      {l.problema ? <span className="text-red-700">{l.problema}</span> : <span className="text-emerald-800">{formatarTelefone(l.telefone!)}</span>}
                    </td>
                  </tr>
                ))}
                {linhasPrevia.length === 0 && (
                  <tr><td colSpan={4} className="px-3 py-6 text-center text-xs text-slate-500">Nenhuma linha com problema.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {mapa.telefone === null && <p className="mt-2 text-xs text-red-700">Escolha a coluna de telefone.</p>}
          {!campanha && <p className="mt-2 text-xs text-slate-500">Escolha a campanha para conferir as colunas que o template exige.</p>}

          <button type="button" onClick={() => void importar()} disabled={!campanha || !preparo.leads.length || enviando}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
            {enviando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Upload className="size-4" aria-hidden />}
            {enviando
              ? `Enviando lote ${Math.min(progresso!.feitos + 1, progresso!.total)} de ${progresso!.total}…`
              : `Enviar ${fmtNum.format(preparo.leads.length)} lead(s)${campanha ? ` para "${campanha.nome}"` : ""}`}
          </button>
          {!campanha && <p className="mt-1 text-xs text-slate-500">Escolha a campanha antes de enviar.</p>}
        </>
      )}

      {erro && (
        <p role="alert" className="mt-3 flex items-start gap-2 text-sm text-red-700">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erro}
        </p>
      )}

      {resultado && (
        <div role="status" className="mt-4 rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900 ring-1 ring-inset ring-emerald-200">
          <p className="flex items-center gap-2 font-semibold">
            <CircleCheck className="size-4" aria-hidden /> {fmtNum.format(resultado.r.importados)} lead(s) na fila de &quot;{resultado.campanha.nome}&quot;
          </p>
          <p className="mt-1 text-xs">
            Recebidos {fmtNum.format(resultado.r.recebidos)} · já estavam na campanha {fmtNum.format(resultado.r.detalhes_ignorados.duplicados)} ·
            opt-out {fmtNum.format(resultado.r.detalhes_ignorados.optout)} · recusados pelo Motor {fmtNum.format(resultado.r.detalhes_ignorados.invalidos)}
          </p>
          {campanhaDoResultado && campanhaDoResultado.status !== "ativa" && campanhaDoResultado.status !== "concluida" && (
            <button type="button" onClick={() => void iniciar()} disabled={iniciando}
              className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60">
              {iniciando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Play className="size-4" aria-hidden />}
              Iniciar disparo agora
            </button>
          )}
          {campanhaDoResultado?.status === "ativa" && <p className="mt-2 text-xs">A campanha já está disparando: os novos leads entram na fila.</p>}
        </div>
      )}
    </section>
  );
}
