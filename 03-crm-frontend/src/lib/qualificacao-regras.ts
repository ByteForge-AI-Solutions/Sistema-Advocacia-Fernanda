/**
 * Qualificação estruturada e rastreamento de ponta a ponta (v18/v19): regras puras (node --test, sem
 * banco e sem import de valor). Espelho de crm_qualificacao_normalizar/crm_qualificacao_status
 * (migrações v18 e v19) e de CAMPOS_QUALIFICACAO/CAMPOS_DIAGNOSTICO da Edge (_shared/ficha-lead.ts).
 * Quem decide (status, prioridade, classificação) é o banco; aqui só se exibe o que ele gravou.
 */
import type { FormularioEdicao, PerguntaEdicao } from "./formularios-regras";

/** Campos aceitos no link da campanha (e no corpo enviado à Edge) e no "Salvar como". */
export const CAMPOS_QUALIFICACAO = [
  "idade", "razao_social", "cidade", "eh_responsavel", "nome_responsavel_terceiro", "telefone_responsavel_terceiro",
  "numero_processo", "tribunal", "exequente", "data_distribuicao", "valor_causa", "situacao_citacao",
  "conhecimento_previo", "interesse_analise", "melhor_horario",
] as const;
export type CampoQualificacao = (typeof CAMPOS_QUALIFICACAO)[number];
export function isCampoQualificacao(v: unknown): v is CampoQualificacao {
  return typeof v === "string" && (CAMPOS_QUALIFICACAO as readonly string[]).includes(v);
}

/**
 * v19: diagnóstico tributário. Só pelo "Salvar como" (resposta de pergunta) ou pelo bot; NUNCA pela
 * URL nem pelo corpo da Edge: é deles que o banco calcula a prioridade do lead.
 */
export const CAMPOS_DIAGNOSTICO = [
  "tipo_divida", "valor_divida", "regime_tributario", "situacao_divida", "maior_problema",
  "resultado_buscado", "decisor_financeiro", "prazo_resolucao",
] as const;
export const CAMPOS_SALVAR_COMO = [...CAMPOS_QUALIFICACAO, ...CAMPOS_DIAGNOSTICO] as const;
export type CampoSalvarComo = (typeof CAMPOS_SALVAR_COMO)[number];
export function isCampoSalvarComo(v: unknown): v is CampoSalvarComo {
  return typeof v === "string" && (CAMPOS_SALVAR_COMO as readonly string[]).includes(v);
}

type Grupo = "perfil" | "processo" | "qualificacao" | "diagnostico";
/** Rótulo, grupo e tipos de pergunta em que o campo faz sentido ("Salvar como" no editor). */
export const CAMPO_INFO: Record<CampoSalvarComo, { label: string; grupo: Grupo; tipos: readonly string[] }> = {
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
  tipo_divida: { label: "Tipo de dívida", grupo: "diagnostico", tipos: ["multipla_escolha"] },
  valor_divida: { label: "Valor aproximado", grupo: "diagnostico", tipos: ["multipla_escolha"] },
  regime_tributario: { label: "Regime tributário", grupo: "diagnostico", tipos: ["multipla_escolha"] },
  situacao_divida: { label: "Situação atual", grupo: "diagnostico", tipos: ["multipla_escolha"] },
  maior_problema: { label: "Maior problema", grupo: "diagnostico", tipos: ["multipla_escolha"] },
  resultado_buscado: { label: "Resultado buscado", grupo: "diagnostico", tipos: ["multipla_escolha"] },
  decisor_financeiro: { label: "Quem decide", grupo: "diagnostico", tipos: ["multipla_escolha"] },
  prazo_resolucao: { label: "Quando pretende resolver", grupo: "diagnostico", tipos: ["multipla_escolha"] },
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
/** v19: no diagnóstico tributário o status vem de "quem decide" e "quando pretende resolver". */
export const STATUS_DIAGNOSTICO_DESCRICAO: Record<StatusQualificacao, string> = {
  qualificado: "Decide sobre a dívida (sozinho, com sócios ou com o contador) e pretende resolver.",
  indicacao_terceiro: "Não é quem decide sobre a dívida da empresa.",
  sem_interesse: "Disse que não tem interesse.",
  pendente: "Está apenas pesquisando.",
};
export function statusQualificacao(v: unknown): StatusQualificacao {
  return typeof v === "string" && v in STATUS_QUALIFICACAO_INFO ? (v as StatusQualificacao) : "pendente";
}

/**
 * Código gravado -> texto legível. Os do diagnóstico (v19) são iguais aos de crm_diagnostico_rotulo
 * no banco (o check_integration confere).
 */
export const CODIGOS: Partial<Record<CampoSalvarComo, Record<string, string>>> = {
  eh_responsavel: { sim: "Sim", nao: "Não (indicou outra pessoa)", sem_interesse: "Não tem interesse" },
  conhecimento_previo: { ja_sabia: "Sim, já sabia", nao_sabia: "Não sabia", falar_especialista: "Quer falar com especialista" },
  interesse_analise: { sim: "Sim", agora_nao: "Agora não" },
  melhor_horario: { manha: "Manhã", tarde: "Tarde", agora: "Agora" },
  tipo_divida: {
    federal: "Impostos federais — Receita Federal ou PGFN", estadual: "ICMS ou outros impostos estaduais",
    municipal: "Impostos municipais", diversas: "Dívidas tributárias de diferentes naturezas", nao_sabe: "Não sabe informar",
  },
  valor_divida: {
    ate_50k: "Até R$ 50 mil", de_50k_100k: "De R$ 50 mil a R$ 100 mil", de_100k_300k: "De R$ 100 mil a R$ 300 mil",
    de_300k_500k: "De R$ 300 mil a R$ 500 mil", de_500k_1m: "De R$ 500 mil a R$ 1 milhão", acima_1m: "Acima de R$ 1 milhão",
  },
  regime_tributario: { simples: "Simples Nacional", presumido: "Lucro Presumido", real: "Lucro Real", nao_sabe: "Não sabe informar" },
  situacao_divida: {
    atrasados: "Impostos atrasados", divida_ativa: "Inscrita em dívida ativa", parcelamento_alto: "Parcelamento com prestações elevadas",
    execucao_fiscal: "Execução fiscal ou citação judicial", bloqueio_penhora: "Contas bloqueadas ou bens penhorados",
  },
  maior_problema: {
    fluxo_caixa: "Comprometimento do fluxo de caixa", juros_multas: "Dívida crescendo com juros e multas",
    risco_bloqueio: "Risco de bloqueio de contas e bens", certidao: "Dificuldade para emitir certidão negativa",
    exclusao_simples: "Risco de exclusão do Simples Nacional",
  },
  resultado_buscado: {
    reduzir_divida: "Reduzir o valor total da dívida", reduzir_parcelas: "Diminuir o valor das parcelas",
    regularizar: "Regularizar a situação fiscal da empresa",
    proteger_patrimonio: "Proteger o patrimônio dentro das alternativas legais disponíveis",
    regularidade_licitacao: "Obter regularidade fiscal para licitações ou crédito",
  },
  decisor_financeiro: {
    proprietario: "É o proprietário e responsável pela decisão", socios: "Decide em conjunto com os sócios",
    contador: "Precisa consultar o contador ou responsável financeiro", nao_responsavel: "Não é responsável pela decisão",
  },
  prazo_resolucao: { imediato: "Imediatamente", em_30_dias: "Nos próximos 30 dias", em_90_dias: "Nos próximos 90 dias", pesquisando: "Está apenas pesquisando" },
};

/** Linhas legíveis da qualificação gravada (só campos conhecidos, na ordem da lista). */
export function linhasQualificacao(q: Record<string, unknown> | null | undefined, grupo?: Grupo): { campo: CampoSalvarComo; rotulo: string; valor: string }[] {
  if (!q || typeof q !== "object") return [];
  return CAMPOS_SALVAR_COMO.filter((c) => (!grupo || CAMPO_INFO[c].grupo === grupo) && (typeof q[c] === "string" || typeof q[c] === "number"))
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

export type PrioridadeDiagnostico = "alta" | "media" | "baixa";
export const PRIORIDADE_DIAGNOSTICO_INFO: Record<PrioridadeDiagnostico, { label: string; estilo: string }> = {
  alta: { label: "Alta prioridade", estilo: "bg-red-50 text-red-800 ring-red-600/25" },
  media: { label: "Média prioridade", estilo: "bg-amber-50 text-amber-900 ring-amber-600/25" },
  baixa: { label: "Baixa prioridade", estilo: "bg-slate-100 text-slate-700 ring-slate-500/25" },
};

/**
 * Selo da classificação automática (v19), exatamente como o banco gravou em qualificacao_dados
 * (crm_diagnostico_classificar). Sem diagnóstico: null.
 */
export function classificacaoDiagnostico(q: Record<string, unknown> | null | undefined): { texto: string; prioridade: PrioridadeDiagnostico } | null {
  if (!q || typeof q !== "object") return null;
  const texto = typeof q.classificacao_diagnostico === "string" ? q.classificacao_diagnostico.trim() : "";
  const p = q.prioridade_diagnostico;
  if (!texto || (p !== "alta" && p !== "media" && p !== "baixa")) return null;
  return { texto, prioridade: p };
}

/** Erro do "Salvar como" no editor (o banco confere de novo: perguntas_campo_valido + índice único). */
export function validarCampos(perguntas: Pick<PerguntaEdicao, "tipo" | "campo">[]): string | null {
  const usados = new Set<string>();
  for (const [i, p] of perguntas.entries()) {
    if (!p.campo) continue;
    if (!isCampoSalvarComo(p.campo)) return `Pergunta ${i + 1}: campo de qualificação inválido.`;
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

/**
 * v19: as 8 perguntas oficiais do "Diagnóstico de Dívidas Tributárias", na ordem do escritório. Os
 * textos são iguais aos do formulário /f/diagnostico-divida-tributaria criado pela migração v19
 * (o check_integration confere). As opções viram códigos no banco (crm_diagnostico_codigo).
 */
export const DIAGNOSTICO_TRIBUTARIO: readonly { campo: (typeof CAMPOS_DIAGNOSTICO)[number]; texto: string; opcoes: readonly string[] }[] = [
  { campo: "tipo_divida", texto: "Qual é o tipo de dívida da sua empresa?", opcoes: [
    "Impostos federais — Receita Federal ou PGFN.", "ICMS ou outros impostos estaduais.", "Impostos municipais.",
    "Dívidas tributárias de diferentes naturezas.", "Não sei informar."] },
  { campo: "valor_divida", texto: "Qual é o valor aproximado da dívida tributária?", opcoes: [
    "Até R$ 50 mil.", "De R$ 50 mil a R$ 100 mil.", "De R$ 100 mil a R$ 300 mil.", "De R$ 300 mil a R$ 500 mil.",
    "De R$ 500 mil a R$ 1 milhão.", "Acima de R$ 1 milhão."] },
  { campo: "regime_tributario", texto: "Qual é o regime tributário da empresa?", opcoes: [
    "Simples Nacional.", "Lucro Presumido.", "Lucro Real.", "Não sei informar."] },
  { campo: "situacao_divida", texto: "Qual é a situação atual da dívida?", opcoes: [
    "Impostos atrasados.", "Inscrita em dívida ativa.", "Parcelamento com prestações elevadas.",
    "Execução fiscal ou citação judicial.", "Contas bloqueadas ou bens penhorados."] },
  { campo: "maior_problema", texto: "Qual é o maior problema causado por essa dívida?", opcoes: [
    "Comprometimento do fluxo de caixa.", "Dívida crescendo com juros e multas.", "Risco de bloqueio de contas e bens.",
    "Dificuldade para emitir certidão negativa.", "Risco de exclusão do Simples Nacional."] },
  { campo: "resultado_buscado", texto: "Qual resultado você busca?", opcoes: [
    "Reduzir o valor total da dívida.", "Diminuir o valor das parcelas.", "Regularizar a situação fiscal da empresa.",
    "Proteger o patrimônio dentro das alternativas legais disponíveis.", "Obter regularidade fiscal para licitações ou crédito."] },
  { campo: "decisor_financeiro", texto: "Quem toma as decisões financeiras da empresa?", opcoes: [
    "Eu sou o proprietário e responsável pela decisão.", "Decido em conjunto com meus sócios.",
    "Preciso consultar o contador ou responsável financeiro.", "Não sou responsável pela decisão."] },
  { campo: "prazo_resolucao", texto: "Quando pretende resolver essa situação?", opcoes: [
    "Imediatamente.", "Nos próximos 30 dias.", "Nos próximos 90 dias.", "Estou apenas pesquisando."] },
];

/**
 * Preset "Diagnóstico de Dívidas Tributárias (8 perguntas)": as 8 perguntas obrigatórias, cada uma
 * salva no seu campo, e nome + WhatsApp no fim. Nenhuma opção desqualifica: todo lead vira ficha e o
 * banco classifica (status, prioridade e selo). Endereço próprio para não colidir com o formulário
 * oficial (/f/diagnostico-divida-tributaria). Texto sóbrio (OAB): sem promessa de resultado.
 */
export function presetDiagnosticoTributario(chave: () => string): Pick<FormularioEdicao,
  "titulo" | "slug" | "subtitulo" | "area_juridica" | "status" | "pontuacao_minima" | "mensagem_sucesso" | "perguntas" | "regras"> {
  return {
    titulo: "Sua empresa possui dívidas tributárias?",
    slug: "diagnostico-tributario-campanha",
    subtitulo: "Identifique possíveis alternativas jurídicas para regularizar os débitos tributários da sua empresa, avaliar descontos e condições de pagamento.",
    area_juridica: "tributario",
    status: "rascunho",
    pontuacao_minima: 0,
    mensagem_sucesso: "Obrigado! Um advogado da área tributária vai analisar suas respostas e continuar pelo WhatsApp.",
    perguntas: [
      ...DIAGNOSTICO_TRIBUTARIO.map((d): PerguntaEdicao => ({
        chave: chave(), texto_pergunta: d.texto, tipo: "multipla_escolha", obrigatoria: true, campo: d.campo,
        opcoes: d.opcoes.map((rotulo) => ({ rotulo, pontos: 0, desqualifica: false })),
      })),
      { chave: chave(), texto_pergunta: "Qual é o seu nome?", tipo: "nome", obrigatoria: true, opcoes: [], campo: null },
      { chave: chave(), texto_pergunta: "Qual é o seu WhatsApp?", tipo: "telefone", obrigatoria: true, opcoes: [], campo: null },
    ],
    regras: [],
  };
}
