import { supabase } from "@/lib/supabase/client";
import { ehTipoCasoOutbound, type TipoCasoOutbound } from "@/lib/outbound-regras";

/**
 * Tipo de caso da ficha (`fichas_clientes.tipo_caso`, migração v24): vem da campanha de Prospecção
 * Outbound (o CRM põe o tipo em cada lead e o Motor o devolve no aviso de resposta) ou da reunião marcada
 * pela IA. Só o servidor grava (fora do GRANT de UPDATE); este módulo só LÊ.
 *
 * Consulta à parte (como `origem-ficha.ts`): sem a v24 (42703), a fila segue sem o selo.
 */
const LOTE = 150;

export async function buscarTiposCaso(fichaIds: string[]): Promise<Map<string, TipoCasoOutbound> | null> {
  const tipos = new Map<string, TipoCasoOutbound>();
  for (let i = 0; i < fichaIds.length; i += LOTE) {
    const { data, error } = await supabase
      .from("fichas_clientes")
      .select("id,tipo_caso")
      .in("id", fichaIds.slice(i, i + LOTE))
      .not("tipo_caso", "is", null)
      .overrideTypes<{ id: string; tipo_caso: string | null }[], { merge: false }>();
    if (error) {
      if (error.code !== "42703") console.error("Erro ao carregar o tipo de caso das fichas:", error.code);
      return null;
    }
    for (const f of data ?? []) if (ehTipoCasoOutbound(f.tipo_caso)) tipos.set(f.id, f.tipo_caso);
  }
  return tipos;
}
