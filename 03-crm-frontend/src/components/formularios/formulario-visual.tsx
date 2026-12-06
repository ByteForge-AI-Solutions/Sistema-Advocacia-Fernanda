"use client";

import { useState, type CSSProperties, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, CircleCheck, LoaderCircle, MessageCircle } from "lucide-react";
import { Marca, SimboloDF } from "@/components/marca";
import { telefoneValido, type DefinicaoPublica } from "@/lib/formularios-regras";

/**
 * Logotipo do escritório nos formulários públicos (credibilidade para o lead). Capa e resultado:
 * logotipo completo na versão do tema (fundo escuro → arte oficial; fundo claro → azul-marinho).
 * Perguntas: versão compacta (monograma + nome em texto), legível na tela do celular.
 */
function LogoFormulario({ escuro, compacto = false, preload = false }: { escuro: boolean; compacto?: boolean; preload?: boolean }) {
  if (compacto) {
    return (
      <div className="flex items-center justify-center gap-2">
        <SimboloDF className="size-8" />
        <span className="leading-tight">
          <span className={`block text-sm font-semibold tracking-wide ${escuro ? "text-white" : "text-navy-950"}`}>Dias e Fernandes</span>
          <span className={`block text-[10px] font-medium uppercase tracking-[0.24em] ${escuro ? "text-ouro-400" : "text-ouro-700"}`}>Advogados</span>
        </span>
      </div>
    );
  }
  return <Marca claro={escuro} preload={preload} className="h-20 w-auto sm:h-24" />;
}

export interface ResultadoVisual {
  status: "qualificado" | "desqualificado";
  mensagem: string;
  whatsappUrl: string | null;
}

/**
 * Formulário "uma pergunta por vez" (v14). O MESMO componente atende a página pública
 * (/f/[slug]) e a prévia ao vivo do construtor, então a prévia mostra o que o lead verá.
 * Validação no navegador só para guiar; quem decide é o servidor (crm_form_enviar).
 */
export function FormularioVisual({
  def,
  previa = false,
  onIniciar,
  onAvancar,
  onEnviar,
}: {
  def: DefinicaoPublica;
  previa?: boolean;
  onIniciar?: () => void;
  onAvancar?: (etapa: number) => void;
  onEnviar: (respostas: Record<string, string>) => Promise<ResultadoVisual>;
}) {
  const [etapa, setEtapa] = useState(0); // 0 = capa; 1..n = perguntas
  const [respostas, setRespostas] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<ResultadoVisual | null>(null);

  const escuro = def.aparencia.tema === "escuro";
  const destaque: CSSProperties = { backgroundColor: def.aparencia.cor };
  const total = def.perguntas.length;
  const atual = etapa >= 1 ? def.perguntas[Math.min(etapa, total) - 1] : null;
  const valor = atual ? (respostas[atual.id] ?? "") : "";

  const fundo = escuro ? "bg-slate-900 text-slate-100" : "bg-white text-slate-900";
  const suave = escuro ? "text-slate-300" : "text-slate-600";
  const campo = `w-full rounded-lg border px-3 py-2.5 text-base outline-none focus:ring-2 ${
    escuro ? "border-slate-600 bg-slate-800 text-white focus:ring-white/30" : "border-slate-300 bg-white text-slate-900 focus:ring-slate-400/40"}`;

  function conferir(): string | null {
    if (!atual) return null;
    const v = valor.trim();
    if (!v) return atual.obrigatoria || atual.tipo === "nome" || atual.tipo === "telefone" ? "Responda para continuar." : null;
    if (atual.tipo === "nome" && (v.length < 2 || v.length > 120)) return "Informe seu nome.";
    if (atual.tipo === "telefone" && !telefoneValido(v)) return "Informe um celular com DDD (ex.: 66 99999-0000).";
    if (atual.tipo === "texto_curto" && v.length > 200) return "Use até 200 caracteres.";
    // v18: "Salvar como" idade / telefone de terceiro (o banco confere de novo).
    if (atual.campo === "idade" && (!/^\d{1,3}$/.test(v) || Number(v) < 14 || Number(v) > 120)) return "Informe a idade em números (ex.: 42).";
    if (atual.campo === "telefone_responsavel_terceiro" && !/^(55)?[1-9][0-9]9?[0-9]{8}$/.test(v.replace(/\D/g, ""))) return "Informe o telefone com DDD.";
    if (atual.tipo === "texto_longo" && v.length > 3000) return "Use até 3.000 caracteres.";
    return null;
  }

  async function avancar(e?: FormEvent) {
    e?.preventDefault();
    const problema = conferir();
    if (problema) {
      setErro(problema);
      return;
    }
    setErro(null);
    if (etapa < total) {
      const proxima = etapa + 1;
      setEtapa(proxima);
      onAvancar?.(proxima);
      return;
    }
    setEnviando(true);
    try {
      const limpas = Object.fromEntries(Object.entries(respostas).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
      setResultado(await onEnviar(limpas));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível enviar.");
    } finally {
      setEnviando(false);
    }
  }

  const botao = "inline-flex items-center justify-center gap-2 rounded-lg px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:opacity-90 disabled:opacity-60";

  if (resultado) {
    return (
      <div className={`flex min-h-full flex-col items-center justify-center px-6 py-12 text-center ${fundo}`} role="status" aria-live="polite">
        <div className="mb-8"><LogoFormulario escuro={escuro} /></div>
        <CircleCheck className="size-10" style={{ color: def.aparencia.cor }} aria-hidden />
        <p className="mt-4 max-w-md text-lg">{resultado.mensagem}</p>
        {resultado.whatsappUrl && (
          <a href={resultado.whatsappUrl} rel="noopener noreferrer" className={`${botao} mt-6`} style={destaque}>
            <MessageCircle className="size-5" aria-hidden /> Continuar no WhatsApp
          </a>
        )}
        {previa && <p className={`mt-6 text-xs ${suave}`}>Prévia: nada é enviado nem gravado.</p>}
      </div>
    );
  }

  if (etapa === 0) {
    return (
      <div className={`flex min-h-full flex-col items-center justify-center px-6 py-12 text-center ${fundo}`}>
        <div className="mb-8"><LogoFormulario escuro={escuro} preload={!previa} /></div>
        <h1 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">{def.titulo}</h1>
        {def.subtitulo && <p className={`mt-3 max-w-lg text-base ${suave}`}>{def.subtitulo}</p>}
        <button type="button" className={`${botao} mt-8`} style={destaque} onClick={() => { setEtapa(1); onIniciar?.(); }}>
          {def.texto_botao} <ArrowRight className="size-5" aria-hidden />
        </button>
        <p className={`mt-4 text-xs ${suave}`}>{total} pergunta{total === 1 ? "" : "s"} · menos de 2 minutos</p>
      </div>
    );
  }

  return (
    <form onSubmit={avancar} className={`flex min-h-full flex-col px-6 py-8 ${fundo}`} noValidate>
      <div className="mb-5"><LogoFormulario escuro={escuro} compacto /></div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/40" aria-hidden>
        <div className="h-full rounded-full transition-all" style={{ ...destaque, width: `${(etapa / total) * 100}%` }} />
      </div>
      <p className={`mt-3 text-xs ${suave}`}>Pergunta {etapa} de {total}</p>
      {atual && (
        <div className="mx-auto mt-8 w-full max-w-xl flex-1">
          <label htmlFor={`p-${atual.id}`} className="block text-xl font-semibold">
            {atual.texto}
            {!atual.obrigatoria && atual.tipo !== "nome" && atual.tipo !== "telefone" && <span className={`ml-2 text-sm font-normal ${suave}`}>(opcional)</span>}
          </label>
          <div className="mt-5">
            {atual.tipo === "multipla_escolha" ? (
              <div role="radiogroup" aria-labelledby={`p-${atual.id}`} className="space-y-2">
                {atual.opcoes.map((o) => {
                  const marcado = valor === o;
                  return (
                    <button key={o} type="button" role="radio" aria-checked={marcado}
                      onClick={() => setRespostas((r) => ({ ...r, [atual.id]: o }))}
                      className={`w-full rounded-lg border px-4 py-3 text-left text-base transition ${marcado ? "font-semibold text-white" : escuro ? "border-slate-600 hover:bg-slate-800" : "border-slate-300 hover:bg-slate-50"}`}
                      style={marcado ? { ...destaque, borderColor: def.aparencia.cor } : undefined}>
                      {o}
                    </button>
                  );
                })}
              </div>
            ) : atual.tipo === "texto_longo" ? (
              <textarea id={`p-${atual.id}`} rows={5} maxLength={3000} value={valor} className={campo}
                onChange={(e) => setRespostas((r) => ({ ...r, [atual.id]: e.target.value }))} />
            ) : (
              <input id={`p-${atual.id}`} value={valor} className={campo} autoFocus={!previa}
                type={atual.tipo === "telefone" || atual.campo === "telefone_responsavel_terceiro" ? "tel" : "text"}
                inputMode={atual.campo === "idade" ? "numeric" : atual.tipo === "telefone" || atual.campo === "telefone_responsavel_terceiro" ? "tel" : "text"}
                autoComplete={atual.tipo === "nome" ? "name" : atual.tipo === "telefone" ? "tel" : atual.campo === "razao_social" ? "organization" : "off"}
                maxLength={atual.campo === "idade" ? 3 : atual.tipo === "texto_curto" ? 200 : 120}
                onChange={(e) => setRespostas((r) => ({ ...r, [atual.id]: e.target.value }))} />
            )}
          </div>
          {atual.tipo === "texto_longo" && <p className={`mt-2 text-xs ${suave}`}>Não informe CPF, CNPJ nem documentos aqui.</p>}
          {erro && <p role="alert" className="mt-3 text-sm font-medium text-red-600">{erro}</p>}
          {etapa === total && (
            <p className={`mt-4 text-xs ${suave}`}>
              Ao enviar, você concorda que o escritório use estes dados só para falar com você sobre este atendimento (LGPD).
            </p>
          )}
        </div>
      )}
      <div className="mx-auto mt-8 flex w-full max-w-xl items-center justify-between">
        <button type="button" onClick={() => { setErro(null); setEtapa((x) => Math.max(1, x - 1)); }} disabled={etapa <= 1}
          className={`inline-flex items-center gap-1 text-sm ${suave} disabled:invisible`}>
          <ArrowLeft className="size-4" aria-hidden /> Voltar
        </button>
        <button type="submit" disabled={enviando} className={botao} style={destaque}>
          {enviando ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : null}
          {etapa === total ? "Enviar" : "Próxima"} {!enviando && <ArrowRight className="size-5" aria-hidden />}
        </button>
      </div>
    </form>
  );
}
