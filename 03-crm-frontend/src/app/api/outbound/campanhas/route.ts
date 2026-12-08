import { apenas, autenticar, chamarMotor, lerCorpo, respostaErro } from "@/lib/outbound-servidor";

// Chaves aceitas pelo Motor (novaCampanhaSchema / atualizarCampanhaSchema). O Motor valida tipos e
// limites; handoff_automatico fica no padrão do Motor (true), senão o lead que responde não chega à fila.
const CRIAR = ["nome", "template_nome", "template_idioma", "variaveis_mapeamento", "limite_diario", "lote_por_minuto",
  "horario_inicio", "horario_fim", "dias_semana"] as const;
const ATUALIZAR = ["id", "acao", "limite_diario", "lote_por_minuto"] as const;

/** Cria campanha (POST /campanhas). Nasce em rascunho; o disparo começa com PATCH acao=iniciar. */
export async function POST(req: Request) {
  try {
    await autenticar(req);
    return await chamarMotor("POST", "/campanhas", apenas(await lerCorpo(req), CRIAR));
  } catch (e) {
    return respostaErro(e);
  }
}

/** Inicia, pausa ou conclui a campanha (PATCH /campanhas). */
export async function PATCH(req: Request) {
  try {
    await autenticar(req);
    return await chamarMotor("PATCH", "/campanhas", apenas(await lerCorpo(req), ATUALIZAR));
  } catch (e) {
    return respostaErro(e);
  }
}
