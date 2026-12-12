/**
 * Aviso de reunião no WhatsApp pessoal do advogado (v15): montagem pura (testável sem rede).
 * Conteúdo pedido pelo escritório: saudação, QUANDO (data, dia da semana e horário), CLIENTE
 * (nome e telefone), ÁREA/ASSUNTO e ONDE (canal + link ou endereço). O relato do caso não vai.
 * v24: reunião marcada pela IA da prospecção outbound traz também a EMPRESA (junto do cliente) e o TIPO
 * DE CASO (junto da área). Continuam 5 variáveis: o template aprovado na Meta não muda.
 * v25: reunião marcada pela Cláudia (agendado_pela_ia) mostra o horário de Cuiabá (o que o cliente
 * ouviu), com o de Brasília entre parênteses quando diferente, e ONDE = WhatsApp com a instrução de o
 * advogado chamar o cliente no horário; a preferência de canal do advogado não vale para ela.
 */

export interface DadosAviso {
  advogado_nome: string;
  inicio: string;
  fim: string | null;
  cliente_nome: string | null;
  cliente_telefone: string | null;
  area: string | null;
  canal: string | null;
  local_ou_link: string | null;
  /** v24 (crm_notificacoes_retirar): só nas reuniões da prospecção outbound. */
  empresa?: string | null;
  tipo_caso?: string | null;
  /** v25 (crm_notificacoes_retirar): reunião marcada pela IA da prospecção (Cláudia). */
  agendado_pela_ia?: boolean | null;
}

const AREAS: Record<string, string> = {
  trabalhista: "Direito do Trabalho",
  empresarial: "Direito Empresarial",
  civil: "Direito Civil",
  cartorario_reurb: "Cartorário / REURB",
  previdenciario: "Direito Previdenciário",
  tributario: "Direito Tributário",
};

// Mesmos rótulos de TIPO_CASO_INFO (CRM) e do CHECK da v24.
const TIPOS_CASO: Record<string, string> = {
  tributario_execucao_fiscal: "Tributário / Execução Fiscal",
  trabalhista: "Trabalhista",
  civel: "Cível",
  previdenciario: "Previdenciário",
  empresarial: "Empresarial",
  cartorario_reurb: "Cartorário / REURB",
  outro: "Outro",
};

const CANAIS: Record<string, string> = {
  whatsapp: "WhatsApp",
  google_meet: "Google Meet / Videoconferência",
  presencial: "Presencial no escritório",
  telefone: "Ligação telefônica",
};

const TZ = "America/Sao_Paulo";
/** Fuso em que a Cláudia combina a reunião com o cliente (o do Motor Outbound). */
const TZ_CUIABA = "America/Cuiaba";

/** ONDE das reuniões da Cláudia: sempre WhatsApp, com a instrução para o advogado. */
export const ONDE_REUNIAO_IA = "WhatsApp — entre em contato com o cliente pelo WhatsApp no horário agendado";

/** Texto de linha única, sem quebra nem caractere de controle (vira variável de template). */
export function limpar(v: string | null | undefined, max = 200): string {
  return (v ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function formatarTelefone(t: string | null): string {
  const d = (t ?? "").replace(/\D/g, "");
  const m = d.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : "não informado";
}

function dataNoFuso(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: tz, weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
}
function horaNoFuso(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}
function intervalo(ini: Date, fim: Date | null, tz: string): string {
  return fim ? `das ${horaNoFuso(ini, tz)} às ${horaNoFuso(fim, tz)}` : `às ${horaNoFuso(ini, tz)}`;
}

export function quando(inicioIso: string, fimIso: string | null): string {
  const ini = new Date(inicioIso);
  return `${dataNoFuso(ini, TZ)}, ${intervalo(ini, fimIso ? new Date(fimIso) : null, TZ)}`;
}

/**
 * v25: QUANDO das reuniões da Cláudia. Horário de Cuiabá primeiro (o combinado com o cliente) e o de
 * Brasília entre parênteses quando diferente (com a data, se mudar o dia). Só formata: o instante
 * gravado no banco não muda.
 */
export function quandoCuiaba(inicioIso: string, fimIso: string | null): string {
  const ini = new Date(inicioIso);
  const fim = fimIso ? new Date(fimIso) : null;
  const dataCuiaba = dataNoFuso(ini, TZ_CUIABA);
  const cuiaba = intervalo(ini, fim, TZ_CUIABA);
  const brasilia = intervalo(ini, fim, TZ);
  const base = `${dataCuiaba}, ${cuiaba}, horário de Cuiabá`;
  if (brasilia === cuiaba) return base;
  const dataBrasilia = dataNoFuso(ini, TZ);
  return `${base} (${dataBrasilia === dataCuiaba ? "" : `${dataBrasilia}, `}${brasilia} no horário de Brasília)`;
}

export function onde(canal: string | null, local: string | null): string {
  const c = CANAIS[canal ?? ""] ?? "A combinar";
  const l = limpar(local, 300);
  return l ? `${c} — ${l}` : c;
}

/** As 5 variáveis do template aprovado na Meta, na ordem {{1}}..{{5}}. */
export function variaveisAviso(d: DadosAviso): string[] {
  const primeiroNome = limpar(d.advogado_nome, 80).split(" ")[0] || "Dr(a).";
  const empresa = limpar(d.empresa, 120);
  const tipo = TIPOS_CASO[d.tipo_caso ?? ""];
  const area = AREAS[d.area ?? ""] ?? "A definir";
  const ia = d.agendado_pela_ia === true;
  return [
    primeiroNome,
    ia ? quandoCuiaba(d.inicio, d.fim) : quando(d.inicio, d.fim),
    `${limpar(d.cliente_nome, 120) || "Cliente"}${empresa ? ` (${empresa})` : ""} — ${formatarTelefone(d.cliente_telefone)}`,
    tipo && tipo !== "Outro" ? `${area} — ${tipo}` : area,
    ia ? ONDE_REUNIAO_IA : onde(d.canal, d.local_ou_link),
  ];
}

export function montarMensagem(d: DadosAviso): string {
  const [nome, q, cliente, area, local] = variaveisAviso(d);
  return [
    `Olá, ${nome}! 📅 Nova reunião na sua agenda.`,
    "",
    `🗓️ Quando: ${q}`,
    `👤 Cliente: ${cliente}`,
    `⚖️ Área / assunto: ${area}`,
    `📍 Onde: ${local}`,
    "",
    "Aviso automático do CRM Dias & Fernandes.",
  ].join("\n");
}

/** Corpo da Cloud API: template aprovado (fora da janela de 24 h) ou texto (dentro dela). */
export function corpoWhatsapp(para: string, d: DadosAviso, template: string | null, idioma = "pt_BR"): Record<string, unknown> {
  if (template && /^[a-z0-9_]{1,512}$/.test(template)) {
    return {
      messaging_product: "whatsapp", to: para, type: "template",
      template: { name: template, language: { code: idioma },
        components: [{ type: "body", parameters: variaveisAviso(d).map((text) => ({ type: "text", text })) }] },
    };
  }
  return { messaging_product: "whatsapp", to: para, type: "text", text: { preview_url: false, body: montarMensagem(d) } };
}
