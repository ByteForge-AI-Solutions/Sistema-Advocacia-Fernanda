"use client";

import { useEffect, useState } from "react";
import { Check, Copy, MessageCircle } from "lucide-react";

/** "+55 (66) 98111-2233"; outro formato aparece como veio. */
export function formatarTelefone(t: string | null | undefined): string {
  const d = (t ?? "").replace(/\D/g, "");
  const m = d.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : t || "—";
}

/** Link wa.me só para número brasileiro completo (55 + DDD + número). */
function linkWhats(t: string | null | undefined): string | null {
  const d = (t ?? "").replace(/\D/g, "");
  return /^55[1-9][0-9]9?[0-9]{8}$/.test(d) ? `https://wa.me/${d}` : null;
}

/**
 * Telefone com ações de toque (celular): abrir no WhatsApp e copiar. Áreas de toque de 40 px.
 * Abre o WhatsApp de quem está usando o CRM (wa.me), sem enviar nada sozinho.
 */
export function TelefoneAcoes({ telefone }: { telefone: string | null | undefined }) {
  const [copiado, setCopiado] = useState(false);
  const link = linkWhats(telefone);

  useEffect(() => {
    if (!copiado) return;
    const t = setTimeout(() => setCopiado(false), 1500);
    return () => clearTimeout(t);
  }, [copiado]);

  if (!telefone || !telefone.replace(/\D/g, "")) return <span className="text-sm text-slate-400">Sem telefone</span>;
  const botao = "inline-flex size-10 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset transition";
  return (
    <span className="flex items-center gap-1.5">
      <span className="min-w-0 truncate text-sm tabular-nums text-slate-700">{formatarTelefone(telefone)}</span>
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${formatarTelefone(telefone)} no WhatsApp`}
          className={`${botao} text-emerald-700 ring-emerald-200 hover:bg-emerald-50`}>
          <MessageCircle className="size-4" aria-hidden />
        </a>
      )}
      <button type="button" aria-label={copiado ? "Telefone copiado" : "Copiar telefone"}
        onClick={() => void navigator.clipboard?.writeText(telefone.replace(/\D/g, "")).then(() => setCopiado(true), () => {})}
        className={`${botao} text-slate-600 ring-slate-200 hover:bg-slate-50`}>
        {copiado ? <Check className="size-4 text-emerald-600" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      </button>
    </span>
  );
}
