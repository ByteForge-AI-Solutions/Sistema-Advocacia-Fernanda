import { MAX_LEADS_POR_LOTE } from "@/lib/outbound-regras";
import { ErroRota, apenas, autenticar, chamarMotor, lerCorpo, respostaErro } from "@/lib/outbound-servidor";

const CHAVES_LEAD = ["nome", "telefone", "empresa", "segmento", "dados_extras"] as const;

/** Envia um lote de até 1.000 leads para a fila de disparo da campanha (POST /importar-lote). */
export async function POST(req: Request) {
  try {
    await autenticar(req);
    const corpo = await lerCorpo(req);
    const leads = corpo.leads;
    if (!Array.isArray(leads) || leads.length === 0 || leads.length > MAX_LEADS_POR_LOTE) {
      throw new ErroRota(422, "validacao", `Envie de 1 a ${MAX_LEADS_POR_LOTE} leads por lote.`);
    }
    return await chamarMotor("POST", "/importar-lote", {
      campanha_id: corpo.campanha_id,
      // Item que não é objeto segue como veio: o Motor o conta em "invalidos" sem derrubar o lote.
      leads: leads.map((l) => (l && typeof l === "object" && !Array.isArray(l) ? apenas(l as Record<string, unknown>, CHAVES_LEAD) : l)),
    });
  } catch (e) {
    return respostaErro(e);
  }
}
