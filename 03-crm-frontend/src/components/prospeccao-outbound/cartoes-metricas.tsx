import { MessageSquareReply, Percent, Send, Users, type LucideIcon } from "lucide-react";
import { fmtNum, formatarTaxa, type MetricasOutbound } from "@/lib/outbound-regras";

function Cartao({ titulo, valor, detalhe, icone: Icone }: { titulo: string; valor: string; detalhe?: string; icone: LucideIcon }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
      <p className="flex items-center gap-2 text-sm text-slate-500">
        <Icone className="size-4 text-navy-600" aria-hidden /> {titulo}
      </p>
      <p className="mt-1 text-3xl font-semibold tabular-nums text-slate-900">{valor}</p>
      {detalhe && <p className="mt-1 text-xs text-slate-500">{detalhe}</p>}
    </div>
  );
}

/** Total de leads, enviados, respostas e taxa de resposta (somados de todas as campanhas pelo Motor). */
export function CartoesMetricas({ metricas }: { metricas: MetricasOutbound | null }) {
  const m = metricas;
  const n = (v: number | undefined) => (m ? fmtNum.format(v ?? 0) : "—");
  return (
    <section aria-label="Métricas da prospecção" className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Cartao titulo="Total de leads" valor={n(m?.total_leads)} icone={Users}
        detalhe={m ? `${fmtNum.format(m.campanhas_ativas)} de ${fmtNum.format(m.campanhas_total)} campanha(s) disparando` : undefined} />
      <Cartao titulo="Enviados" valor={n(m?.enviados)} icone={Send}
        detalhe={m ? `${fmtNum.format(m.entregues)} entregues · ${fmtNum.format(m.lidos)} lidos · ${fmtNum.format(m.falhas)} falhas` : undefined} />
      <Cartao titulo="Respostas" valor={n(m?.respondidos)} icone={MessageSquareReply}
        detalhe={m ? `${fmtNum.format(m.optouts)} pediram para sair (opt-out)` : undefined} />
      <Cartao titulo="Taxa de resposta" valor={m ? formatarTaxa(m.taxa_resposta) : "—"} icone={Percent} detalhe="Respostas ÷ enviados" />
    </section>
  );
}
