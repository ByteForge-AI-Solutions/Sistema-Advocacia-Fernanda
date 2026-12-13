import { aplicarTiposCaso } from "@/lib/outbound-regras";
import { autenticar, chamarMotorJson, exigirProspeccao, respostaErro, respostaJson, tiposCasoDasCampanhas, tokenDe } from "@/lib/outbound-servidor";

/** Métricas e campanhas do escritório no Motor Outbound (GET /resumo), com o tipo de caso do CRM (v24). */
export async function GET(req: Request) {
  try {
    exigirProspeccao("leitura");
    await autenticar(req);
    const { status, json } = await chamarMotorJson("GET", "/resumo");
    const campanhas = (json as { campanhas?: unknown }).campanhas;
    if (status >= 300 || !Array.isArray(campanhas)) return respostaJson(json, status);
    const lista = campanhas.filter((c): c is { id: string } => !!c && typeof c === "object" && typeof (c as { id?: unknown }).id === "string");
    const mapa = await tiposCasoDasCampanhas(tokenDe(req), lista.map((c) => c.id)).catch(() => new Map<string, string>());
    return respostaJson({ ...json, campanhas: aplicarTiposCaso(lista, mapa) }, status);
  } catch (e) {
    return respostaErro(e);
  }
}
