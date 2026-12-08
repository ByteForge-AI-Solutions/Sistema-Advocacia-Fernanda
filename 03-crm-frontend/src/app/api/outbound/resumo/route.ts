import { autenticar, chamarMotor, respostaErro } from "@/lib/outbound-servidor";

/** Métricas e campanhas do escritório no Motor Outbound (GET /resumo). */
export async function GET(req: Request) {
  try {
    await autenticar(req);
    return await chamarMotor("GET", "/resumo");
  } catch (e) {
    return respostaErro(e);
  }
}
