import { supabase } from "@/lib/supabase/client";

/**
 * Origem da ficha, lida de `fichas_clientes.origem_cadastro` (migração v12).
 *
 * Quem decide é o servidor, nunca o navegador:
 * - `'manual_crm'` só é gravado pela RPC `crm_ficha_criar_manual` ("+ Novo atendimento");
 * - NULL é a ficha do bot (INSERT do n8n com a chave de servidor), inclusive as anteriores à v12;
 * - a coluna fica fora do GRANT de UPDATE (v9) e `authenticated` não tem INSERT (v12),
 *   então o CRM não consegue forjar nem trocar a origem.
 *
 * Este módulo só LÊ a coluna. Fica fora de `fichas.ts` (protegido por hash) e usa uma
 * consulta à parte: se a v12 não estiver aplicada (42703), a fila segue sem a etiqueta.
 */
export type OrigemFicha = "bot" | "manual" | "formulario" | "outbound";

export const ORIGEM_INFO: Record<OrigemFicha, { label: string; descricao: string }> = {
  bot: { label: "Bot", descricao: "Ficha gerada pelo bot de triagem no WhatsApp" },
  manual: { label: "Cadastro manual", descricao: "Ficha cadastrada manualmente no CRM (\"+ Novo atendimento\")" },
  formulario: { label: "Formulário", descricao: "Lead qualificado num formulário externo de campanha (v14)" },
  outbound: { label: "Prospecção Outbound", descricao: "Lead de campanha ativa no WhatsApp (Motor Outbound) que respondeu (v22)" },
};

/** Valor do banco → origem. NULL (ou valor desconhecido) é do bot; o CHECK aceita 'manual_crm', 'formulario' e 'outbound'. */
export function origemDoBanco(valor: string | null | undefined): OrigemFicha {
  if (valor === "manual_crm") return "manual";
  if (valor === "outbound") return "outbound";
  return valor === "formulario" ? "formulario" : "bot";
}

const LOTE = 150;

/**
 * Origem das fichas visíveis (o RLS de `fichas_clientes` vale aqui também).
 * Devolve `null` se a coluna não existir ou a consulta falhar: a tela esconde a etiqueta.
 */
export async function buscarOrigens(fichaIds: string[]): Promise<Map<string, OrigemFicha> | null> {
  const origens = new Map<string, OrigemFicha>();
  for (let i = 0; i < fichaIds.length; i += LOTE) {
    const { data, error } = await supabase
      .from("fichas_clientes")
      .select("id,origem_cadastro")
      .in("id", fichaIds.slice(i, i + LOTE))
      .overrideTypes<{ id: string; origem_cadastro: string | null }[], { merge: false }>();
    if (error) {
      if (error.code !== "42703") console.error("Erro ao carregar a origem das fichas:", error.code);
      return null;
    }
    for (const f of data ?? []) origens.set(f.id, origemDoBanco(f.origem_cadastro));
  }
  return origens;
}
