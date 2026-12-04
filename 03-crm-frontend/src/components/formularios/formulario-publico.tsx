"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { FormularioVisual } from "@/components/formularios/formulario-visual";
import { advogadoDaUrl, carregarPublico, enviarRespostas, novaSessao, origemDaUrl, registrarProgresso, registrarVisita } from "@/lib/formularios";
import type { DefinicaoPublica } from "@/lib/formularios-regras";
import { carregarPixel, lerFbp, rastrearLead } from "@/lib/meta-pixel";
import { buscaSemQualificacao, qualificacaoDaUrl } from "@/lib/qualificacao-regras";

/**
 * Página pública do formulário (v14). Sem login: tudo passa pela Edge submeter-formulario-campanha.
 * Conta a visita ao abrir, o progresso a cada pergunta (só a etapa) e envia as respostas no fim.
 * v18: dados de qualificação do link da campanha (razão social, processo...) são lidos e TIRADOS da
 * URL antes do Pixel carregar (não vão à Meta no endereço da página); seguem só no envio final.
 */
export function FormularioPublico({ slug }: { slug: string }) {
  const [estado, setEstado] = useState<{ slug: string; def: DefinicaoPublica | null; erro: string | null } | null>(null);
  const sessao = useRef<string | null>(null);
  const qualificacao = useRef<Record<string, string> | null>(null);

  useEffect(() => {
    let atual = true;
    const chave = `formulario:${slug}`;
    sessao.current = sessionStorage.getItem(chave) ?? novaSessao();
    sessionStorage.setItem(chave, sessao.current);
    if (qualificacao.current === null) {
      qualificacao.current = qualificacaoDaUrl(window.location.search);
      if (Object.keys(qualificacao.current).length) {
        window.history.replaceState(window.history.state, "", `${window.location.pathname}${buscaSemQualificacao(window.location.search)}${window.location.hash}`);
      }
    }
    carregarPublico(slug).then(
      (def) => {
        if (!atual) return;
        setEstado({ slug, def, erro: null });
        if (def.meta_pixel_id) carregarPixel(def.meta_pixel_id);
        void registrarVisita(slug, sessao.current!, origemDaUrl(window.location.search)).catch(() => {});
      },
      () => atual && setEstado({ slug, def: null, erro: "Formulário não encontrado ou fora do ar." }),
    );
    return () => {
      atual = false;
    };
  }, [slug]);

  const e = estado?.slug === slug ? estado : null;
  if (!e) {
    return (
      <main className="flex min-h-dvh items-center justify-center" role="status">
        <LoaderCircle className="size-6 animate-spin text-slate-500" aria-hidden />
        <span className="sr-only">Carregando…</span>
      </main>
    );
  }
  if (!e.def) {
    return <main className="flex min-h-dvh items-center justify-center px-6 text-center text-slate-600">{e.erro}</main>;
  }
  return (
    <main className="flex min-h-dvh flex-col">
      <FormularioVisual
        def={e.def}
        onIniciar={() => void registrarProgresso(sessao.current!, 1).catch(() => {})}
        onAvancar={(etapa) => void registrarProgresso(sessao.current!, etapa).catch(() => {})}
        onEnviar={async (respostas) => {
          const r = await enviarRespostas(sessao.current!, respostas, lerFbp(), advogadoDaUrl(window.location.search), qualificacao.current);
          if (r.status === "qualificado" && r.eventId) rastrearLead(r.eventId);
          sessionStorage.removeItem(`formulario:${slug}`);
          return r;
        }}
      />
    </main>
  );
}
