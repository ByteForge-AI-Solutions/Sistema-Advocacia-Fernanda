import { infoAutor, tituloTemplate, type MensagemHistorico } from "@/lib/outbound-regras";
import { FUSO_BRASILIA } from "@/lib/datas";

const fmtDataHora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_BRASILIA, day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

/**
 * Conversa da prospecção em balões: lead à esquerda; Cláudia (IA), equipe, campanha, follow-up e
 * templates do CRM à direita, cada um com o autor. Texto puro (React escapa; nada de HTML do Motor).
 */
export function ConversaMensagens({ mensagens }: { mensagens: MensagemHistorico[] }) {
  if (!mensagens.length) return <p className="text-xs text-slate-500">Nenhuma mensagem registrada.</p>;
  return (
    <ol className="space-y-2">
      {mensagens.map((m, i) => {
        const info = infoAutor(m.autor, m.direcao);
        const direita = info.lado === "direita";
        return (
          <li key={i} className={`flex ${direita ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ring-1 ring-inset ${info.classe} ${direita ? "rounded-tr-none" : "rounded-tl-none"}`}>
              <p className="flex flex-wrap items-baseline gap-x-2 text-[11px] font-semibold opacity-80">
                {info.label}
                {m.template_nome && <span className="font-normal">· {tituloTemplate({ nome: m.template_nome, descricao: m.template_nome })}</span>}
              </p>
              <p className="mt-0.5 whitespace-pre-line break-words">{m.conteudo}</p>
              {m.quando && !Number.isNaN(Date.parse(m.quando)) && (
                <p className="mt-1 text-right text-[10px] opacity-60"><time dateTime={m.quando}>{fmtDataHora.format(new Date(m.quando))}</time></p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
