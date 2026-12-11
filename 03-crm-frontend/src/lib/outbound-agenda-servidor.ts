/**
 * Agenda da IA da Prospecção Outbound (v24): helpers das rotas /api/outbound/horarios-disponiveis e
 * /api/outbound/agendar-reuniao (SÓ SERVIDOR — não importe em componente).
 *
 * Quem chama é o Motor Outbound (agente "Cláudia"), servidor a servidor, com o cabeçalho
 * x-outbound-webhook-token = OUTBOUND_WEBHOOK_TOKEN (o MESMO secret do webhook receber-lead-outbound).
 * Estas rotas só repassam para a Edge Function `outbound-agenda`, que confere o token, aplica o limite
 * por IP e fala com o banco pela chave de servidor. Assim o Next não guarda o token nem a chave de servidor:
 * a única variável lida aqui é a URL pública do Supabase.
 */

const PRAZO_EDGE_MS = 25_000;
const MAX_CORPO_BYTES = 64 * 1024;
const TOKEN_FORMATO = /^[\x21-\x7E]{32,256}$/;
/** Só estes parâmetros seguem para a consulta de horários (a rota não é um proxy aberto). */
const PARAMETROS_HORARIOS = ["area_caso", "area", "advogado_id", "telefone", "dias", "duracao_minutos", "duracao", "por_dia"] as const;

function json(corpo: unknown, status: number, extra: Record<string, string> = {}): Response {
  return Response.json(corpo, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra } });
}

function urlEdge(): string | null {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  return base.startsWith("https://") ? `${base}/functions/v1/outbound-agenda` : null;
}

/** Monta a query só com os parâmetros conhecidos (repetidos: vale o primeiro). */
export function queryHorarios(origem: URLSearchParams): string {
  const q = new URLSearchParams();
  for (const k of PARAMETROS_HORARIOS) {
    const v = origem.get(k);
    if (v !== null && v.length <= 64) q.set(k, v);
  }
  return q.toString();
}

/**
 * Repassa para a Edge e devolve a resposta dela (status e JSON). Token com formato impossível é recusado
 * aqui mesmo (401), sem ida à Edge; o token de verdade é conferido lá, em tempo constante.
 */
export async function repassarParaAgenda(req: Request, metodo: "GET" | "POST"): Promise<Response> {
  const token = req.headers.get("x-outbound-webhook-token") ?? "";
  if (!TOKEN_FORMATO.test(token)) return json({ ok: false, mensagem: "Token inválido." }, 401);
  const destino = urlEdge();
  if (!destino) return json({ ok: false, mensagem: "Integração não configurada." }, 503);

  let corpo: string | undefined;
  let url = destino;
  if (metodo === "GET") {
    const q = queryHorarios(new URL(req.url).searchParams);
    if (q) url += `?${q}`;
  } else {
    if (Number(req.headers.get("content-length") ?? "0") > MAX_CORPO_BYTES) return json({ ok: false, mensagem: "Pedido grande demais." }, 413);
    corpo = await req.text();
    if (corpo.length > MAX_CORPO_BYTES) return json({ ok: false, mensagem: "Pedido grande demais." }, 413);
  }

  let r: Response;
  try {
    r = await fetch(url, {
      method: metodo,
      headers: { "x-outbound-webhook-token": token, ...(corpo === undefined ? {} : { "content-type": "application/json" }) },
      body: corpo,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(PRAZO_EDGE_MS),
    });
  } catch {
    return json({ ok: false, motivo: "indisponivel_temporario", mensagem: "A agenda do CRM não respondeu." }, 504);
  }
  let dados: unknown = null;
  try {
    dados = await r.json();
  } catch {
    dados = null;
  }
  if (!dados || typeof dados !== "object") {
    return json({ ok: false, motivo: "indisponivel_temporario", mensagem: `Resposta inesperada da agenda (HTTP ${r.status}).` }, 502);
  }
  const retry = r.headers.get("retry-after");
  return json(dados, r.status, retry && /^\d{1,5}$/.test(retry) ? { "retry-after": retry } : {});
}
