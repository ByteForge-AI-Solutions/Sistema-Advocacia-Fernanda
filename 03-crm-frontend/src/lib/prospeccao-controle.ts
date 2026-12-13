/**
 * Suspensão da aba "Prospecção" (Motor Outbound, /painel/prospeccao/outbound). Puro: sem "@/" nem
 * dependência de framework, testável no Node.
 *
 * Controle da ABA: NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA, congelada no build pelo Next. Para trocar,
 * mude a variável na Vercel e faça um novo deploy (redeploy).
 *   - ausente, vazia ou desconhecida → "suspensa": sem item no menu, a página mostra só o aviso e as
 *     rotas /api/outbound da prospecção respondem 423 antes de autenticar ou chamar o Motor;
 *   - "somente_leitura" → menu e página voltam, só com consulta (resumo, catálogo, histórico). Criar,
 *     alterar, ativar ou retomar campanha, importar leads e enviar template continuam recusados no servidor;
 *   - "liberada" → a tela volta inteira e as rotas repassam ao Motor, que tem a SEGUNDA trava (envios e
 *     operações em controle_prospeccao, migração 005 do Motor). Abrir a aba nunca libera envio.
 *
 * Fora do escopo (nunca bloqueadas aqui): /api/outbound/horarios-disponiveis e /agendar-reuniao (agenda
 * da Cláudia no atendimento receptivo), a Edge receber-lead-outbound e a aba "Prospecção (CNPJ)".
 */

export const MODOS_ABA_PROSPECCAO = ["suspensa", "somente_leitura", "liberada"] as const;
export type ModoAbaProspeccao = (typeof MODOS_ABA_PROSPECCAO)[number];

export const MENSAGEM_PROSPECCAO_SUSPENSA = "Prospecção temporariamente suspensa";
export const STATUS_PROSPECCAO_BLOQUEADA = 423;

/** Valor da variável → modo. Só os valores exatos (minúsculos) abrem; qualquer outro vale "suspensa" (falha fechada). */
export function lerModoAba(valor: string | null | undefined): ModoAbaProspeccao {
  const v = typeof valor === "string" ? valor.trim() : "";
  return v === "somente_leitura" || v === "liberada" ? v : "suspensa";
}

/**
 * Modo deste build. Escrito com o nome literal da variável para o Next trocar pelo valor no build (navegador
 * e servidor). Função, e não constante, para os testes poderem trocar o valor entre os casos.
 */
export function modoAbaProspeccao(): ModoAbaProspeccao {
  return lerModoAba(process.env.NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA);
}

export const abaNoMenu = (modo: ModoAbaProspeccao) => modo !== "suspensa";
export const abaPermiteEscrita = (modo: ModoAbaProspeccao) => modo === "liberada";

export type TipoOperacaoProspeccao = "leitura" | "escrita";

export interface BloqueioProspeccao {
  status: number;
  codigo: "prospeccao_suspensa" | "prospeccao_somente_leitura";
  mensagem: string;
}

/** null = pode seguir; senão, o erro que a rota devolve (antes de autenticar, ler o corpo ou chamar o Motor). */
export function bloqueioProspeccao(modo: ModoAbaProspeccao, tipo: TipoOperacaoProspeccao): BloqueioProspeccao | null {
  if (modo === "suspensa") {
    return { status: STATUS_PROSPECCAO_BLOQUEADA, codigo: "prospeccao_suspensa", mensagem: `${MENSAGEM_PROSPECCAO_SUSPENSA}.` };
  }
  if (tipo === "escrita" && !abaPermiteEscrita(modo)) {
    return {
      status: STATUS_PROSPECCAO_BLOQUEADA,
      codigo: "prospeccao_somente_leitura",
      mensagem: "Prospecção em modo somente leitura: cadastro, importação, alterações de campanha e envios estão bloqueados.",
    };
  }
  return null;
}
