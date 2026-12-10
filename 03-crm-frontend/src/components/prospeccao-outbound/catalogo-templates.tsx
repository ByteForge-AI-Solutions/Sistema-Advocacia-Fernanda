"use client";

import { CircleCheck, Clock } from "lucide-react";
import {
  CATEGORIA_TEMPLATE_INFO,
  USO_TEMPLATE_INFO,
  rotuloVariavel,
  tituloTemplate,
  type TemplateCatalogo,
  type UsoTemplate,
} from "@/lib/outbound-regras";

/**
 * Catálogo visual dos templates aprovados na Meta (GET /templates do Motor), agrupado por uso:
 * categoria (Marketing/Utilidade), o que cada modelo faz e as variáveis {{1}}…{{n}} que ele exige.
 * Grupo de rádio acessível: setas do teclado trocam a escolha.
 */
export function CatalogoTemplates({ templates, selecionado, onSelecionar, nome, colunas = 1, desabilitado = false }: {
  templates: TemplateCatalogo[];
  selecionado: string | null;
  onSelecionar: (t: TemplateCatalogo) => void;
  nome: string; // name do grupo de rádio (único na página)
  colunas?: 1 | 2 | 3;
  desabilitado?: boolean;
}) {
  const grupos = (Object.keys(USO_TEMPLATE_INFO) as UsoTemplate[])
    .map((uso) => ({ uso, itens: templates.filter((t) => t.uso === uso) }))
    .filter((g) => g.itens.length > 0);
  const grade = colunas === 3 ? "sm:grid-cols-2 xl:grid-cols-3" : colunas === 2 ? "sm:grid-cols-2" : "";

  return (
    <div className="space-y-4">
      {grupos.map(({ uso, itens }) => (
        <fieldset key={uso}>
          <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500">{USO_TEMPLATE_INFO[uso].label}</legend>
          <p className="text-xs text-slate-500">{USO_TEMPLATE_INFO[uso].descricao}</p>
          <div className={`mt-2 grid gap-2 ${grade}`}>
            {itens.map((t) => {
              const ativo = t.nome === selecionado;
              const cat = CATEGORIA_TEMPLATE_INFO[t.categoria];
              return (
                <label key={t.nome}
                  className={`relative flex cursor-pointer flex-col rounded-lg border p-3 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-navy-500/40 ${
                    ativo ? "border-navy-600 bg-navy-50/60 ring-1 ring-navy-600" : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                  } ${desabilitado ? "pointer-events-none opacity-60" : ""}`}>
                  <input type="radio" name={nome} value={t.nome} checked={ativo} disabled={desabilitado}
                    onChange={() => onSelecionar(t)} className="sr-only" />
                  <span className="flex items-start justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                      {ativo && <CircleCheck className="size-4 shrink-0 text-navy-700" aria-hidden />}
                      {tituloTemplate(t)}
                    </span>
                    <span title={cat.descricao} className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${cat.classe}`}>{cat.label}</span>
                  </span>
                  <span className="mt-1 text-xs text-slate-600">{t.descricao}</span>
                  {t.cadencia && (
                    <span className="mt-1 flex items-center gap-1 text-[11px] text-slate-500">
                      <Clock className="size-3" aria-hidden /> Etapa {t.cadencia.etapa} da cadência · {t.cadencia.horas_apos_contato}h após o 1º contato
                    </span>
                  )}
                  <span className="mt-2 flex flex-wrap gap-1">
                    {t.variaveis.length ? t.variaveis.map((v) => (
                      <span key={v.nome} title={v.descricao} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-700">
                        {rotuloVariavel(v)}
                      </span>
                    )) : <span className="text-[11px] text-slate-400">Sem variáveis</span>}
                  </span>
                  <span className="mt-1.5 font-mono text-[10px] text-slate-400">{t.nome} · {t.idioma}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
