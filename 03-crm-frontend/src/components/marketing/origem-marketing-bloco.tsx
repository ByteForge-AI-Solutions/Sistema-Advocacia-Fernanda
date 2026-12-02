"use client";

import { useEffect, useState } from "react";
import { Megaphone } from "lucide-react";
import { buscarOrigemMarketing, type OrigemMarketing } from "@/lib/marketing";
import { CANAL_INFO, EVENTO_LABEL, PLATAFORMA_LABEL, STATUS_ENVIO_INFO } from "@/lib/marketing-regras";

/**
 * Origem de marketing da ficha (v13), discreta, no painel do atendimento. Lida pelo RLS (quem vê
 * a ficha vê a origem dela). Sem a v13 ou sem registro, o bloco não aparece.
 */
export function OrigemMarketingBloco({ fichaId }: { fichaId: string }) {
  const [origem, setOrigem] = useState<{ fichaId: string; dados: OrigemMarketing | null } | null>(null);

  useEffect(() => {
    let atual = true;
    buscarOrigemMarketing(fichaId).then(
      (dados) => atual && setOrigem({ fichaId, dados }),
      () => atual && setOrigem({ fichaId, dados: null }),
    );
    return () => {
      atual = false;
    };
  }, [fichaId]);

  const o = origem?.fichaId === fichaId ? origem.dados : null;
  if (!o) return null;
  const campanha = o.utm_campaign ?? o.ad_headline;

  return (
    <section className="border-b border-slate-100 px-4 py-4">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
        <Megaphone className="size-3.5" aria-hidden />
        Origem de marketing
      </h3>
      <p className="text-sm text-slate-800" title={CANAL_INFO[o.canal].descricao}>
        {CANAL_INFO[o.canal].label}
        {campanha ? <span className="text-slate-500"> · {campanha}</span> : null}
      </p>
      {o.disparos.length > 0 && (
        <ul className="mt-2 space-y-1">
          {o.disparos.map((d) => (
            <li key={`${d.plataforma}-${d.evento}`} className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-600">
                {PLATAFORMA_LABEL[d.plataforma] ?? d.plataforma} · {EVENTO_LABEL[d.evento] ?? d.evento}
              </span>
              <span className={`rounded-full px-2 py-0.5 font-medium ring-1 ring-inset ${STATUS_ENVIO_INFO[d.status_envio].estilo}`}>
                {STATUS_ENVIO_INFO[d.status_envio].label}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
