/**
 * Qualificação estruturada e rastreamento de ponta a ponta (v18): regras puras (node --test, sem
 * banco e sem import de valor). Espelho de crm_qualificacao_normalizar/crm_qualificacao_status
 * (migração v18) e de CAMPOS_QUALIFICACAO da Edge (_shared/ficha-lead.ts); quem decide é o banco.
 */
import type { FormularioEdicao, PerguntaEdicao } from "./formularios-regras";

export const CAMPOS_QUALIFICACAO = [
  "idade", "razao_social", "cidade", "eh_responsavel", "nome_responsavel_terceiro", "telefone_responsavel_terceiro",
  "numero_processo", "tribunal", "exequente", "data_distribuicao", "valor_causa", "situacao_citacao",
  "conhecimento_previo", "interesse_analise", "melhor_horario",
] as const;
export type CampoQualificacao = (typeof CAMPOS_QUALIFICACAO)[number];
export function isCampoQualificacao(v: unknown): v is CampoQualificacao {
  return typeof v === "string" && (CAMPOS_QUALIFICACAO as readonly string[]).includes(v);
}

type Grupo = "perfil" | "processo" | "qualificacao";
/** Rótulo, grupo e tipos de pergunta em que o campo faz sentido ("Salvar como" no editor). */
export const CAMPO_INFO: Record<CampoQualificacao, { label: string; grupo: Grupo; tipos: readonly string[] }> = {
  idade: { label: "Idade", grupo: "perfil", tipos: ["texto_curto"] },
  razao_social: { label: "Razão social", grupo: "perfil", tipos: ["texto_curto"] },
  cidade: { label: "Cidade", grupo: "perfil", tipos: ["texto_curto", "multipla_escolha"] },
  eh_responsavel: { label: "É o responsável?", grupo: "qualificacao", tipos: ["multipla_escolha"] },
  nome_responsavel_terceiro: { label: "Nome do responsável indicado", grupo: "qualificacao", tipos: ["texto_curto"] },
  telefone_responsavel_terceiro: { label: "Telefone do responsável indicado", grupo: "qualificacao", tipos: ["texto_curto"] },
  numero_processo: { label: "Número do processo", grupo: "processo", tipos: ["texto_curto"] },
  tribunal: { label: "Tribunal", grupo: "processo", tipos: ["texto_curto", "multipla_escolha"] },
  exequente: { label: "Exequente", grupo: "processo", tipos: ["texto_curto", "multipla_escolha"] },
  data_distribuicao: { label: "Data de distribuição", grupo: "processo", tipos: ["texto_curto"] },
  valor_causa: { label: "Valor da causa", grupo: "processo", tipos: ["texto_curto"] },
  situacao_citacao: { label: "Situação da citação", grupo: "processo", tipos: ["texto_curto", "multipla_escolha"] },
  conhecimento_previo: { label: "Já sabia do processo?", grupo: "qualificacao", tipos: ["multipla_escolha"] },
  interesse_analise: { label: "Quer a análise?", grupo: "qualificacao", tipos: ["multipla_escolha"] },
  melhor_horario: { label: "Melhor horário", grupo: "qualificacao", tipos: ["multipla_escolha"] },
};

export type StatusQualificacao = "pendente" | "qualificado" | "indicacao_terceiro" | "sem_interesse";
export const STATUS_QUALIFICACAO_INFO: Record<StatusQualificacao, { label: string; estilo: string; descricao: string }> = {
  qualificado: { label: "Qualificado", estilo: "bg-emerald-50 text-emerald-800 ring-emerald-600/25",
    descricao: "Quer falar com especialista, aceitou a análise ou escolheu horário." },
  indicacao_terceiro: { label: "Indicou outra pessoa", estilo: "bg-sky-50 text-sky-800 ring-sky-600/25",
    descricao: "Não é o responsável e passou o contato de quem cuida do assunto." },
  sem_interesse: { label: "Sem interesse", estilo: "bg-slate-100 text-slate-700 ring-slate-500/25", descricao: "Disse que não tem interesse." },
  pendente: { label: "Pendente", estilo: "bg-amber-50 text-amber-900 ring-amber-600/25", descricao: "Ainda sem resposta suficiente." },
};
export function statusQualificacao(v: unknown): StatusQualificacao {
  return typeof v === "string" && v in STATUS_QUALIFICACAO_INFO ? (v as StatusQualificacao) : "pendente";
}

const CODIGOS: Partial<Record<CampoQualificacao, Record<string, string>>> = {
  eh_responsavel: { sim: "Sim", nao: "Não (indicou outra pessoa)", sem_interesse: "Não tem interesse" },
  conhecimento_previo: { ja_sabia: "Sim, já sabia", nao_sabia: "Não sabia", falar_especialista: "Quer falar com especialista" },
  interesse_analise: { sim: "Sim", agora_nao: "Agora não" },
  melhor_horario: { manha: "Manhã", tarde: "Tarde", agora: "Agora" },
};

/** Linhas legíveis da qualificação gravada (só campos conhecidos, na ordem da lista). */
export function linhasQualificacao(q: Record<string, unknown> | null | undefined, grupo?: Grupo): { campo: CampoQualificacao; rotulo: string; valor: string }[] {
  if (!q || typeof q !== "object") return [];
  return CAMPOS_QUALIFICACAO.filter((c) => (!grupo || CAMPO_INFO[c].grupo === grupo) && (typeof q[c] === "string" || typeof q[c] === "number"))
    .map((c) => {
      const bruto = String(q[c]);
      let valor = CODIGOS[c]?.[bruto] ?? bruto;
      if (c === "idade") valor = `${bruto} anos`;
      if (c === "telefone_responsavel_terceiro") {
        const m = bruto.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
        if (m) valor = `(${m[1]}) ${m[2]}-${m[3]}`;
      }
      return { campo: c, rotulo: CAMPO_INFO[c].label, valor };
    })
    .filter((l) => l.valor.trim() !== "");
}

/** Erro do "Salvar como" no editor (o banco confere de novo: perguntas_campo_valido + índice único). */
export function validarCampos(perguntas: Pick<PerguntaEdicao, "tipo" | "campo">[]): string | null {
  const usados = new Set<string>();
  for (const [i, p] of perguntas.entries()) {
    if (!p.campo) continue;
    if (!isCampoQualificacao(p.campo)) return `Pergunta ${i + 1}: campo de qualificação inválido.`;
    if (p.tipo === "nome" || p.tipo === "telefone") return `Pergunta ${i + 1}: nome e telefone já são salvos; não use "Salvar como".`;
    if (usados.has(p.campo)) return `Pergunta ${i + 1}: "${CAMPO_INFO[p.campo].label}" já está em outra pergunta.`;
    usados.add(p.campo);
  }
  return null;
}

/**
 * Parâmetros de qualificação do link da campanha (ex.: /f/execucao-fiscal?razao_social=...&numero_processo=...).
 * Só campos conhecidos, até 200 caracteres, sem < >. O resto da URL é ignorado.
 */
export function qualificacaoDaUrl(busca: string): Record<string, string> {
  const q = new URLSearchParams(busca);
  const saida: Record<string, string> = {};
  for (const k of CAMPOS_QUALIFICACAO) {
    const v = q.get(k)?.trim();
    if (v && v.length <= 200 && !/[<>\u0000-\u001F\u007F]/.test(v)) saida[k] = v;
  }
  return saida;
}

/**
 * A mesma busca sem os parâmetros de qualificação: a página troca a URL (history.replaceState) ANTES
 * de carregar o Pixel, para dado do lead (razão social, processo) não ir à Meta no endereço da página.
 */
export function buscaSemQualificacao(busca: string): string {
  const q = new URLSearchParams(busca);
  for (const k of CAMPOS_QUALIFICACAO) q.delete(k);
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** ?ficha=<uuid> (link direto, dentro do CRM): abre a jornada do lead. */
export function fichaDaUrl(busca: string): string | null {
  const v = new URLSearchParams(busca).get("ficha");
  return v && UUID.test(v) ? v : null;
}

/**
 * Preset "Qualificação — Execução Fiscal" (um clique no editor). Os dados do processo chegam pelo
 * link da campanha (qualificacaoDaUrl); o formulário pergunta só o que o lead sabe responder.
 * Texto sóbrio (OAB): sem valores, percentuais nem promessa de resultado.
 */
export function presetExecucaoFiscal(chave: () => string): Pick<FormularioEdicao,
  "titulo" | "slug" | "subtitulo" | "area_juridica" | "status" | "pontuacao_minima" | "mensagem_sucesso" | "mensagem_desqualificado" | "perguntas" | "regras"> {
  const p = (texto_pergunta: string, tipo: PerguntaEdicao["tipo"], campo: CampoQualificacao | null, obrigatoria: boolean,
    opcoes: string[] = [], desqualifica: string[] = []): PerguntaEdicao => ({
    chave: chave(), texto_pergunta, tipo, obrigatoria, campo,
    opcoes: opcoes.map((rotulo) => ({ rotulo, pontos: 0, desqualifica: desqualifica.includes(rotulo) })),
  });
  return {
    titulo: "Qualificação — Execução Fiscal",
    slug: "qualificacao-execucao-fiscal",
    subtitulo: "Responda em 1 minuto. Um advogado da área vai entender a situação da empresa.",
    area_juridica: "tributario",
    status: "rascunho",
    pontuacao_minima: 0,
    mensagem_sucesso: "Obrigado! Um advogado da área vai falar com você no horário escolhido.",
    mensagem_desqualificado: "Entendido, obrigado pelo retorno. Não vamos mais enviar mensagens sobre esse assunto.",
    perguntas: [
      p("Qual é o seu nome?", "nome", null, true),
      p("Qual é o seu WhatsApp?", "telefone", null, true),
      p("Qual é a razão social da empresa?", "texto_curto", "razao_social", true),
      p("Qual a sua idade?", "texto_curto", "idade", false),
      p("Você é o responsável pela empresa?", "multipla_escolha", "eh_responsavel", true,
        ["Sou o responsável", "Não sou o responsável", "Não tenho interesse"], ["Não tenho interesse"]),
      p("Se não for o responsável: nome de quem cuida desse assunto", "texto_curto", "nome_responsavel_terceiro", false),
      p("E o telefone dessa pessoa (com DDD)", "texto_curto", "telefone_responsavel_terceiro", false),
      p("A empresa já sabia do processo de execução fiscal?", "multipla_escolha", "conhecimento_previo", true,
        ["Sim, já sabia", "Não sabia", "Falar com especialista"]),
      p("Quer uma análise inicial do processo, sem compromisso?", "multipla_escolha", "interesse_analise", true, ["Sim, quero", "Agora não"]),
      p("Qual o melhor horário para o contato?", "multipla_escolha", "melhor_horario", false, ["Manhã", "Tarde", "Agora"]),
    ],
    regras: [],
  };
}
