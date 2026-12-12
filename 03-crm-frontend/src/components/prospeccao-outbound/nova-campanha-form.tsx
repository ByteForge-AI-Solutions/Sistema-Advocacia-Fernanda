"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert, LoaderCircle, Plus, RefreshCw } from "lucide-react";
import { criarCampanhaOutbound } from "@/lib/outbound";
import {
  DIAS_SEMANA_ISO,
  DIA_SEMANA_ISO_LABEL,
  FUSO_OUTBOUND,
  JANELA_PADRAO_OUTBOUND,
  TIPOS_CASO_OUTBOUND,
  TIPO_CASO_INFO,
  TIPO_VARIAVEL_LABEL,
  descreverDias,
  montarMapeamento,
  rotuloVariavel,
  tituloTemplate,
  validarNovaCampanha,
  variaveisPadraoDoTemplate,
  type CampanhaOutbound,
  type NovaCampanha,
  type TemplateCatalogo,
  type TipoCasoOutbound,
  type TipoVariavel,
  type VariavelTemplate,
} from "@/lib/outbound-regras";
import { CatalogoTemplates } from "./catalogo-templates";

export const campoOutbound =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20";

const INICIAL = {
  nome: "",
  tipo_caso: "" as TipoCasoOutbound | "",
  limite_diario: 250,
  lote_por_minuto: 15,
  horario_inicio: JANELA_PADRAO_OUTBOUND.horario_inicio,
  horario_fim: JANELA_PADRAO_OUTBOUND.horario_fim,
  dias_semana: [...JANELA_PADRAO_OUTBOUND.dias_semana],
};

/**
 * Nova campanha no Motor Outbound (v23): o template vem do catálogo do Motor (os 9 aprovados na Meta),
 * com idioma e quantidade de variáveis do próprio template. Cada {{n}} recebe um valor do lead, uma
 * coluna da planilha ou um texto fixo.
 */
export function NovaCampanhaForm({ catalogo, carregandoCatalogo, erroCatalogo, onRecarregarCatalogo, onCriada }: {
  catalogo: TemplateCatalogo[];
  carregandoCatalogo: boolean;
  erroCatalogo: string | null;
  onRecarregarCatalogo: () => void;
  onCriada: (c: CampanhaOutbound) => void;
}) {
  const [dados, setDados] = useState(INICIAL);
  const [template, setTemplate] = useState<TemplateCatalogo | null>(null);
  const [variaveis, setVariaveis] = useState<VariavelTemplate[]>([]);
  const [erros, setErros] = useState<Partial<Record<keyof NovaCampanha, string>>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const escolher = (t: TemplateCatalogo) => {
    setTemplate(t);
    setVariaveis(variaveisPadraoDoTemplate(t));
    setErros((e) => ({ ...e, template_nome: undefined, variaveis_mapeamento: undefined }));
  };

  const mudarVariavel = (i: number, v: Partial<VariavelTemplate>) =>
    setVariaveis((lista) => lista.map((x, j) => (j === i ? { ...x, ...v, ...(v.tipo ? { valor: v.tipo === "extra" ? template?.variaveis[i]?.nome ?? "" : "" } : {}) } : x)));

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
      tipo_caso: dados.tipo_caso,
      template_nome: template?.nome ?? "",
      template_idioma: template?.idioma ?? "pt_BR",
      variaveis_mapeamento: mapa.mapeamento,
      limite_diario: dados.limite_diario,
      lote_por_minuto: dados.lote_por_minuto,
      horario_inicio: dados.horario_inicio.slice(0, 5),
      horario_fim: dados.horario_fim.slice(0, 5),
      dias_semana: [...dados.dias_semana].sort((a, b) => a - b),
    };
    const problemas = validarNovaCampanha(campanha, template);
    setErros(problemas);
    if (Object.keys(problemas).length) return;
    setSalvando(true);
    try {
      onCriada(await criarCampanhaOutbound(campanha));
      setDados(INICIAL);
      setTemplate(null);
      setVariaveis([]);
    } catch (e2) {
      setErro(e2 instanceof Error ? e2.message : "Falha ao criar a campanha.");
    } finally {
      setSalvando(false);
    }
  };

  const alternarDia = (dia: number) => {
    setDados((d) => ({ ...d, dias_semana: d.dias_semana.includes(dia) ? d.dias_semana.filter((x) => x !== dia) : [...d.dias_semana, dia] }));
    setErros((e) => ({ ...e, dias_semana: undefined }));
  };

  const msg = (k: keyof NovaCampanha) => erros[k] && <span className="mt-1 block text-xs font-normal text-red-700">{erros[k]}</span>;

  return (
    <section aria-labelledby="titulo-nova-campanha" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id="titulo-nova-campanha" className="text-base font-semibold text-slate-900">Nova campanha</h2>
      <p className="mt-1 text-xs text-slate-500">
        Escolha um dos templates aprovados na Meta. A campanha nasce em rascunho: importe os leads e depois inicie o disparo.
      </p>
      <form onSubmit={enviar} noValidate className="mt-4 space-y-4">
        <label className="block text-xs font-medium text-slate-600">
          Nome da campanha
          <input value={dados.nome} maxLength={120} onChange={(e) => setDados((d) => ({ ...d, nome: e.target.value }))}
            className={`${campoOutbound} mt-1`} placeholder="Ex.: Execução fiscal — dezembro" aria-invalid={!!erros.nome} />
          {msg("nome")}
        </label>

        <label className="block text-xs font-medium text-slate-600">
          Área / tipo de caso <span className="text-red-700" aria-hidden>*</span>
          <select value={dados.tipo_caso} required aria-required aria-invalid={!!erros.tipo_caso}
            onChange={(e) => {
              setDados((d) => ({ ...d, tipo_caso: e.target.value as TipoCasoOutbound | "" }));
              setErros((x) => ({ ...x, tipo_caso: undefined }));
            }}
            className={`${campoOutbound} mt-1`}>
            <option value="" disabled>Escolha a área do caso</option>
            {TIPOS_CASO_OUTBOUND.map((t) => <option key={t} value={t}>{TIPO_CASO_INFO[t].label}</option>)}
          </select>
          <span className="mt-1 block text-xs font-normal text-slate-500">
            Vai em cada lead para o Motor e para a IA; a ficha de quem responder entra nessa área, com o selo na fila.
          </span>
          {msg("tipo_caso")}
        </label>

        <div>
          <p className="text-xs font-medium text-slate-600">Template</p>
          <div className="mt-2 max-h-[28rem] overflow-y-auto overscroll-contain rounded-lg bg-slate-50 p-3 ring-1 ring-inset ring-slate-200">
            {carregandoCatalogo ? (
              <p className="flex items-center gap-2 text-sm text-slate-500" role="status">
                <LoaderCircle className="size-4 animate-spin" aria-hidden /> Carregando o catálogo do Motor…
              </p>
            ) : erroCatalogo ? (
              <div role="alert" className="text-sm text-red-700">
                <p className="flex items-start gap-2"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erroCatalogo}</p>
                <button type="button" onClick={onRecarregarCatalogo}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-white">
                  <RefreshCw className="size-3.5" aria-hidden /> Tentar de novo
                </button>
              </div>
            ) : catalogo.length === 0 ? (
              <p className="text-sm text-slate-500">O Motor não devolveu nenhum template.</p>
            ) : (
              <CatalogoTemplates templates={catalogo} selecionado={template?.nome ?? null} onSelecionar={escolher} nome="template-campanha" />
            )}
          </div>
          {msg("template_nome")}
        </div>

        {template && (
          <fieldset>
            <legend className="text-xs font-medium text-slate-600">
              Variáveis de &quot;{tituloTemplate(template)}&quot; <span className="font-normal text-slate-500">· idioma {template.idioma}</span>
            </legend>
            {variaveis.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">Este template não tem variáveis.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {variaveis.map((v, i) => {
                  const doCatalogo = template.variaveis[i];
                  return (
                    <li key={doCatalogo.nome} className="rounded-lg bg-slate-50 px-3 py-2">
                      <p className="text-xs font-medium text-slate-700">
                        {rotuloVariavel(doCatalogo)} <span className="font-normal text-slate-500">— {doCatalogo.descricao}</span>
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <select aria-label={`Valor de ${rotuloVariavel(doCatalogo)}`} value={v.tipo}
                          onChange={(e) => mudarVariavel(i, { tipo: e.target.value as TipoVariavel })} className={`${campoOutbound} w-auto flex-1`}>
                          {(Object.keys(TIPO_VARIAVEL_LABEL) as TipoVariavel[]).map((t) => <option key={t} value={t}>{TIPO_VARIAVEL_LABEL[t]}</option>)}
                        </select>
                        {(v.tipo === "extra" || v.tipo === "fixo") && (
                          <input aria-label={v.tipo === "extra" ? `Coluna da planilha para ${rotuloVariavel(doCatalogo)}` : `Texto fixo para ${rotuloVariavel(doCatalogo)}`}
                            value={v.valor} maxLength={v.tipo === "extra" ? 64 : 200} onChange={(e) => mudarVariavel(i, { valor: e.target.value })}
                            placeholder={v.tipo === "extra" ? "chave da coluna, ex.: horario" : doCatalogo.nome === "advogado" ? "ex.: Dra. Fernanda" : "texto"}
                            className={`${campoOutbound} w-auto flex-1`} />
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {msg("variaveis_mapeamento")}
            <p className="mt-2 text-xs text-slate-500">
              &quot;Coluna extra&quot; usa a chave mostrada na importação (a coluna &quot;Horário&quot; vira <code>horario</code>); a importação
              pede exatamente essas colunas e aponta as linhas sem valor.
            </p>
          </fieldset>
        )}

        <fieldset className="rounded-lg bg-slate-50 px-3 py-3">
          <legend className="sr-only">Janela de disparo</legend>
          <p className="text-xs font-medium text-slate-600" aria-hidden>
            Janela de disparo <span className="font-normal text-slate-500">· horário de Brasília ({FUSO_OUTBOUND})</span>
          </p>
          <div className="mt-2 grid gap-4 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-600">
              Início
              <input type="time" step={60} value={dados.horario_inicio} aria-invalid={!!erros.horario_inicio}
                onChange={(e) => setDados((d) => ({ ...d, horario_inicio: e.target.value }))} className={`${campoOutbound} mt-1`} />
              {msg("horario_inicio")}
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Término
              <input type="time" step={60} value={dados.horario_fim} aria-invalid={!!erros.horario_fim}
                onChange={(e) => setDados((d) => ({ ...d, horario_fim: e.target.value }))} className={`${campoOutbound} mt-1`} />
              {msg("horario_fim")}
            </label>
          </div>
          <div className="mt-3" role="group" aria-label="Dias da semana">
            <p className="text-xs font-medium text-slate-600" aria-hidden>Dias da semana</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {DIAS_SEMANA_ISO.map((dia) => {
                const marcado = dados.dias_semana.includes(dia);
                return (
                  <label key={dia} className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ring-1 ring-inset has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-navy-500 ${
                    marcado ? "bg-navy-900 text-white ring-navy-900" : "bg-white text-slate-700 ring-slate-300 hover:bg-slate-100"}`}>
                    <input type="checkbox" className="sr-only" checked={marcado} onChange={() => alternarDia(dia)} />
                    <span title={DIA_SEMANA_ISO_LABEL[dia].longo}>{DIA_SEMANA_ISO_LABEL[dia].curto}</span>
                  </label>
                );
              })}
            </div>
            {msg("dias_semana")}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Envios {descreverDias(dados.dias_semana)}, das {dados.horario_inicio || "--:--"} às {dados.horario_fim || "--:--"} no horário
            de Brasília ({FUSO_OUTBOUND}); o término é exclusivo: o último envio sai antes dele. A janela vale também para os follow-ups
            automáticos e só pode ser escolhida agora: depois de criada a campanha, o Motor não deixa alterá-la.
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
          <p className="mt-2 text-xs text-slate-500">
            Com o template de primeiro contato, o Motor envia sozinho os follow-ups de 24h, 48h, 72h e o encerramento a quem não
            responder, sempre dentro da janela de disparo acima.
          </p>
        </details>

        {erro && (
          <p role="alert" className="flex items-start gap-2 text-sm text-red-700">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {erro}
          </p>
        )}
        <button type="submit" disabled={salvando || !template}
          className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
          {salvando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
          Criar campanha
        </button>
      </form>
    </section>
  );
}
