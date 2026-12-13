import { autenticar, chamarMotor, exigirProspeccao, respostaErro } from "@/lib/outbound-servidor";

/** Catálogo dos 9 templates aprovados na Meta (GET /templates do Motor): categoria, uso, descrição e variáveis. */
export async function GET(req: Request) {
  try {
    exigirProspeccao("leitura");
    await autenticar(req);
    return await chamarMotor("GET", "/templates");
  } catch (e) {
    return respostaErro(e);
  }
}
