import { normalizarTelefoneE164, resumirHistoricoMotor } from "@/lib/outbound-regras";
import { ErroRota, autenticar, chamarMotorJson, exigirProspeccao, respostaErro, respostaJson } from "@/lib/outbound-servidor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Conversa de um lead no Motor (GET /historico?telefone= ou ?lead_id=): mensagens com autor (lead, IA,
 * operador, campanha, cadência, CRM), cadência de follow-up e resumo da qualificação da IA. A resposta
 * passa por resumirHistoricoMotor: dados_extras, wamid e ids internos não chegam ao navegador.
 */
export async function GET(req: Request) {
  try {
    exigirProspeccao("leitura");
    await autenticar(req);
    const p = new URL(req.url).searchParams;
    const chaves = [...new Set(p.keys())];
    if (chaves.some((k) => k !== "telefone" && k !== "lead_id") || chaves.length !== 1) {
      throw new ErroRota(422, "validacao", "Informe só o telefone ou só o lead_id.");
    }
    const busca = new URLSearchParams();
    if (p.has("lead_id")) {
      const id = p.get("lead_id") ?? "";
      if (!UUID.test(id)) throw new ErroRota(422, "validacao", "lead_id inválido.");
      busca.set("lead_id", id);
    } else {
      const tel = normalizarTelefoneE164(p.get("telefone"));
      if (!tel.ok) throw new ErroRota(422, "validacao", "Telefone inválido.");
      busca.set("telefone", tel.telefone);
    }
    const { status, json } = await chamarMotorJson("GET", `/historico?${busca}`);
    if (status !== 200) return respostaJson(json, status);
    const historico = resumirHistoricoMotor(json);
    if (!historico) throw new ErroRota(502, "motor_indisponivel", "Resposta inesperada do Motor.");
    return respostaJson(historico);
  } catch (e) {
    return respostaErro(e);
  }
}
