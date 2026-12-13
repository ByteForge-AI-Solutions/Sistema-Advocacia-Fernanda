import { MAX_LEADS_POR_LOTE, injetarTipoCaso, type TipoCasoOutbound } from "@/lib/outbound-regras";
import { ErroRota, apenas, autenticar, chamarMotor, exigirProspeccao, lerCorpo, respostaErro, tiposCasoDasCampanhas, tokenDe } from "@/lib/outbound-servidor";

const CHAVES_LEAD = ["nome", "telefone", "empresa", "segmento", "dados_extras"] as const;

/**
 * Envia um lote de até 1.000 leads para a fila de disparo da campanha (POST /importar-lote).
 * v24: cada lead leva em dados_extras o tipo de caso da campanha (e a área), lidos do CRM, não do
 * navegador. O Motor os devolve no aviso de resposta e à IA: a ficha nasce na área certa, com o selo.
 */
export async function POST(req: Request) {
  try {
    exigirProspeccao("escrita");
    await autenticar(req);
    const corpo = await lerCorpo(req);
    const leads = corpo.leads;
    if (!Array.isArray(leads) || leads.length === 0 || leads.length > MAX_LEADS_POR_LOTE) {
      throw new ErroRota(422, "validacao", `Envie de 1 a ${MAX_LEADS_POR_LOTE} leads por lote.`);
    }
    const campanhaId = typeof corpo.campanha_id === "string" ? corpo.campanha_id : "";
    const tipo = ((await tiposCasoDasCampanhas(tokenDe(req), [campanhaId]).catch(() => new Map<string, string>())).get(campanhaId) ?? null) as TipoCasoOutbound | null;
    return await chamarMotor("POST", "/importar-lote", {
      campanha_id: corpo.campanha_id,
      // Item que não é objeto segue como veio: o Motor o conta em "invalidos" sem derrubar o lote.
      leads: injetarTipoCaso(leads.map((l) => (l && typeof l === "object" && !Array.isArray(l) ? apenas(l as Record<string, unknown>, CHAVES_LEAD) : l)), tipo),
    });
  } catch (e) {
    return respostaErro(e);
  }
}
