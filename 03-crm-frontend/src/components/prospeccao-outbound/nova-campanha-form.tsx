"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { criarCampanhaOutbound } from "@/lib/outbound";
import {
  IDIOMAS_TEMPLATE,
  TIPO_VARIAVEL_LABEL,
  montarMapeamento,
  validarNovaCampanha,
  type CampanhaOutbound,
  type NovaCampanha,
  type TipoVariavel,
  type VariavelTemplate,
} from "@/lib/outbound-regras";

export const campoOutbound =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20";

const INICIAL = { nome: "", template_nome: "", template_idioma: "pt_BR", limite_diario: 250, lote_por_minuto: 15 };

/**
 * Nova campanha no Motor Outbound. O template precisa estar APROVADO na Meta (WhatsApp Manager) com o
 * mesmo nome e idioma; {{1}}, {{2}}… são preenchidos, na ordem, pelas variáveis daqui.
 */
export function NovaCampanhaForm({ onCriada }: { onCriada: (c: CampanhaOutbound) => void }) {
  const [dados, setDados] = useState(INICIAL);
  const [variaveis, setVariaveis] = useState<VariavelTemplate[]>([{ tipo: "primeiro_nome", valor: "" }]);
  const [erros, setErros] = useState<Partial<Record<keyof NovaCampanha, string>>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const mudarVariavel = (i: number, v: Partial<VariavelTemplate>) =>
    setVariaveis((lista) => lista.map((x, j) => (j === i ? { ...x, ...v, ...(v.tipo ? { valor: "" } : {}) } : x)));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setErro(null);
    const mapa = montarMapeamento(variaveis);
    if (!mapa.ok) {
      setErro(mapa.erro);
      return;
    }
    const campanha: NovaCampanha = {
      nome: dados.nome.trim(),
      template_nome: dados.template_nome.trim(),
      template_idioma: dados.template_idioma,
      variaveis_mapeamento: mapa.mapeamento,
      limite_diario: dados.limite_diario,
      lote_por_minuto: dados.lote_por_minuto,
    };
    const problemas = validarNovaCampanha(campanha);
    setErros(problemas);
    if (Object.keys(problemas).length) return;
    setSalvando(true);
    try {
      onCriada(await criarCampanhaOutbound(campanha));
      setDados(INICIAL);
      setVariaveis([{ tipo: "primeiro_nome", valor: "" }]);
    } catch (e2) {
      setErro(e2 instanceof Error ? e2.message : "Falha ao criar a campanha.");
    } finally {
      setSalvando(false);
    }
  };

  const msg = (k: keyof NovaCampanha) => erros[k] && <span className="mt-1 block text-xs font-normal text-red-700">{erros[k]}</span>;

  return (
    <section aria-labelledby="titulo-nova-campanha" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="titulo-nova-campanha" className="text-base font-semibold text-slate-900">Nova campanha</h2>
      <p className="mt-1 text-xs text-slate-500">
        Use um template de marketing já aprovado na Meta. A campanha nasce em rascunho: importe os leads e depois inicie o disparo.
      </p>
      <form onSubmit={enviar} noValidate className="mt-4 space-y-4">
        <label className="block text-xs font-medium text-slate-600">
          Nome da campanha
          <input value={dados.nome} maxLength={120} onChange={(e) => setDados((d) => ({ ...d, nome: e.target.value }))}
            className={`${campoOutbound} mt-1`} placeholder="Ex.: Execução fiscal — dezembro" aria-invalid={!!erros.nome} />
          {msg("nome")}
        </label>
        <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
          <label className="block text-xs font-medium text-slate-600">
            Nome do template aprovado na Meta
            <input value={dados.template_nome} maxLength={512} spellCheck={false} autoCapitalize="none"
              onChange={(e) => setDados((d) => ({ ...d, template_nome: e.target.value }))}
              className={`${campoOutbound} mt-1 font-mono`} placeholder="ex.: prospeccao_execucao_fiscal" aria-invalid={!!erros.template_nome} />
            {msg("template_nome")}
          </label>
          <label className="block text-xs font-medium text-slate-600">
            Idioma
            <select value={dados.template_idioma} onChange={(e) => setDados((d) => ({ ...d, template_idioma: e.target.value }))} className={`${campoOutbound} mt-1`}>
              {IDIOMAS_TEMPLATE.map((i) => <option key={i} value={i}>{i}</option>)}
            </select>
            {msg("template_idioma")}
          </label>
        </div>

        <fieldset>
          <legend className="text-xs font-medium text-slate-600">Variáveis do template</legend>
          <ul className="mt-2 space-y-2">
            {variaveis.map((v, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <span className="w-12 shrink-0 font-mono text-sm text-slate-500">{`{{${i + 1}}}`}</span>
                <select aria-label={`Valor da variável ${i + 1}`} value={v.tipo} onChange={(e) => mudarVariavel(i, { tipo: e.target.value as TipoVariavel })}
                  className={`${campoOutbound} w-auto flex-1`}>
                  {(Object.keys(TIPO_VARIAVEL_LABEL) as TipoVariavel[]).map((t) => <option key={t} value={t}>{TIPO_VARIAVEL_LABEL[t]}</option>)}
                </select>
                {(v.tipo === "extra" || v.tipo === "fixo") && (
                  <input aria-label={v.tipo === "extra" ? `Coluna extra da variável ${i + 1}` : `Texto fixo da variável ${i + 1}`}
                    value={v.valor} maxLength={v.tipo === "extra" ? 64 : 200} onChange={(e) => mudarVariavel(i, { valor: e.target.value })}
                    placeholder={v.tipo === "extra" ? "chave, ex.: cidade" : "texto"} className={`${campoOutbound} w-auto flex-1`} />
                )}
                <button type="button" onClick={() => setVariaveis((l) => l.filter((_, j) => j !== i))} aria-label={`Remover variável ${i + 1}`}
                  className="flex size-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-red-700">
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          {variaveis.length < 20 && (
            <button type="button" onClick={() => setVariaveis((l) => [...l, { tipo: "empresa", valor: "" }])}
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-navy-800 ring-1 ring-inset ring-slate-200 hover:bg-slate-50">
              <Plus className="size-4" aria-hidden /> Adicionar variável
            </button>
          )}
          <p className="mt-2 text-xs text-slate-500">
            Template sem variáveis: remova todas. &quot;Coluna extra&quot; usa a chave mostrada na importação (ex.: a coluna &quot;Cidade&quot; vira <code>cidade</code>).
          </p>
        </fieldset>

        <details className="rounded-lg bg-slate-50 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-slate-600">Cadência de envio</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-600">
              Limite por dia
              <input type="number" min={1} max={100000} value={dados.limite_diario}
                onChange={(e) => setDados((d) => ({ ...d, limite_diario: Math.trunc(Number(e.target.value)) }))} className={`${campoOutbound} mt-1`} />
              {msg("limite_diario")}
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Envios por minuto
              <input type="number" min={1} max={120} value={dados.lote_por_minuto}
                onChange={(e) => setDados((d) => ({ ...d, lote_por_minuto: Math.trunc(Number(e.target.value)) }))} className={`${campoOutbound} mt-1`} />
              {msg("lote_por_minuto")}
            </label>
          </div>
          <p className="mt-2 text-xs text-slate-500">Envios só de segunda a sexta, das 8h30 às 18h (horário de Cuiabá), como o Motor define por padrão.</p>
        </details>

        {erro && (
          <p role="alert" className="flex items-start gap-2 text-sm text-red-700">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erro}
          </p>
        )}
        <button type="submit" disabled={salvando}
          className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
          {salvando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
          Criar campanha
        </button>
      </form>
    </section>
  );
}
