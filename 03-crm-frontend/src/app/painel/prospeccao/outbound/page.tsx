"use client";

import dynamic from "next/dynamic";
import { CirclePause, LoaderCircle } from "lucide-react";
import { MENSAGEM_PROSPECCAO_SUSPENSA, modoAbaProspeccao } from "@/lib/prospeccao-controle";

// Modo congelado no build (NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA; sem a variável = "suspensa").
const MODO = modoAbaProspeccao();

// Com a aba suspensa, dynamic() nem é chamado: a tela, os formulários e as chamadas ao Motor não são
// baixados nem executados. Nos outros modos, a tela vem num pedaço separado (só no navegador).
const Tela =
  MODO === "suspensa"
    ? null
    : dynamic(() => import("@/components/prospeccao-outbound/tela-prospeccao-outbound"), {
        ssr: false,
        loading: () => (
          <div className="flex flex-1 justify-center py-16" role="status">
            <LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden />
            <span className="sr-only">Carregando…</span>
          </div>
        ),
      });

/**
 * Prospecção ativa no WhatsApp (Motor Outbound). Suspensa para todos os perfis até liberação expressa
 * (src/lib/prospeccao-controle.ts; procedimento de reabertura no STATUS.md).
 */
export default function ProspeccaoOutboundPage() {
  if (!Tela) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <p role="status" className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-5 text-base font-medium text-slate-800 shadow-sm">
          <CirclePause className="size-5 shrink-0 text-navy-700" aria-hidden />
          {MENSAGEM_PROSPECCAO_SUSPENSA}
        </p>
      </main>
    );
  }
  return <Tela somenteLeitura={MODO !== "liberada"} />;
}
