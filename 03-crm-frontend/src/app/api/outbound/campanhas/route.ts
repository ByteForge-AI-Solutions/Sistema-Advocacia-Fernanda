import { comJanelaPadrao, ehTipoCasoOutbound } from "@/lib/outbound-regras";
import {
  ErroRota, apenas, autenticar, chamarMotor, chamarMotorJson, exigirProspeccao, gravarTipoCasoCampanha, lerCorpo, respostaErro, respostaJson, tokenDe,
} from "@/lib/outbound-servidor";

// Chaves aceitas pelo Motor (novaCampanhaSchema / atualizarCampanhaSchema). O Motor valida tipos e
// limites; handoff_automatico fica no padrão do Motor (true), senão o lead que responde não chega à fila.
// tipo_caso (v24) NÃO vai ao Motor (o schema dele é estrito): fica no CRM, em crm_outbound_campanhas.
const CRIAR = ["nome", "template_nome", "template_idioma", "variaveis_mapeamento", "limite_diario", "lote_por_minuto",
  "horario_inicio", "horario_fim", "dias_semana"] as const;
// A janela (horário e dias) não entra: o Motor só a aceita na criação.
const ATUALIZAR = ["id", "acao", "limite_diario", "lote_por_minuto"] as const;

/**
 * Cria campanha (POST /campanhas). Nasce em rascunho; o disparo começa com PATCH acao=iniciar.
 * Sem janela no corpo, vai a do escritório: 07:00–22:00 (horário de Brasília, America/Sao_Paulo; 22:00 exclusivo),
 * dias ISO [1..7] (1 = segunda, 7 = domingo).
 * v24: exige a área / tipo de caso, gravado no CRM depois que o Motor cria a campanha.
 */
export async function POST(req: Request) {
  try {
    exigirProspeccao("escrita");
    await autenticar(req);
    const corpo = await lerCorpo(req);
    const tipo = corpo.tipo_caso;
    if (!ehTipoCasoOutbound(tipo)) throw new ErroRota(422, "validacao", "Escolha a área / tipo de caso da campanha.");
    const { status, json } = await chamarMotorJson("POST", "/campanhas", comJanelaPadrao(apenas(corpo, CRIAR)));
    const campanha = (json as { campanha?: { id?: unknown } }).campanha;
    if (status >= 300 || !campanha || typeof campanha.id !== "string") return respostaJson(json, status);
    const gravado = await gravarTipoCasoCampanha(tokenDe(req), campanha.id, tipo).catch(() => false);
    return respostaJson({
      ...json,
      campanha: { ...campanha, tipo_caso: gravado ? tipo : null },
      ...(gravado ? {} : { aviso: "Campanha criada, mas a área / tipo de caso não foi salva no CRM (a migração v24 foi aplicada?)." }),
    }, status);
  } catch (e) {
    return respostaErro(e);
  }
}

/** Inicia, pausa ou conclui a campanha (PATCH /campanhas). */
export async function PATCH(req: Request) {
  try {
    exigirProspeccao("escrita");
    await autenticar(req);
    return await chamarMotor("PATCH", "/campanhas", apenas(await lerCorpo(req), ATUALIZAR));
  } catch (e) {
    return respostaErro(e);
  }
}
