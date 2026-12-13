import { contemDocumentoPessoal } from "@/lib/documento-regras";
import { validarEnvioTemplate } from "@/lib/outbound-regras";
import {
  ErroRota,
  autenticar,
  chamarMotor,
  contatoBloqueadoNoCrm,
  exigirProspeccao,
  lerCorpo,
  registrarEnvio,
  respostaErro,
  tokenDe,
} from "@/lib/outbound-servidor";

/**
 * Envio individual de um template do catálogo (POST /templates/enviar do Motor): confirmação de reunião,
 * lembretes, reagendamento etc. Corpo estrito { template, telefone, variaveis }; o CRM manda sempre o
 * telefone (nunca lead_id). Bloqueia "Não contatar" do CRM antes de tocar o Motor; o Motor bloqueia o
 * opt-out do WhatsApp e confere as variáveis do template.
 */
export async function POST(req: Request) {
  try {
    exigirProspeccao("escrita");
    await autenticar(req);
    const token = tokenDe(req);
    const v = validarEnvioTemplate(await lerCorpo(req), { contemDocumento: contemDocumentoPessoal });
    if (!v.ok) throw new ErroRota(422, "validacao", Object.values(v.erros).filter(Boolean).join(" "));
    if (await contatoBloqueadoNoCrm(token, v.envio.telefone)) throw new ErroRota(409, "nao_contatar", "Contato marcado como Não contatar.");
    registrarEnvio(token);
    return await chamarMotor("POST", "/templates/enviar", v.envio);
  } catch (e) {
    return respostaErro(e);
  }
}
