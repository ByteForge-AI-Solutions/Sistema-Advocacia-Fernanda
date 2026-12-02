// Regras puras da v14 (construtor de formulários) e da v15 (grade, almoço, bloqueios). Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/formularios-disponibilidade.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { formularioVazio, paraRpc, slugDe, telefoneValido, validarFormulario, conversao } from "../src/lib/formularios-regras.ts";
import {
  copiarParaDiasUteis,
  diasParaRpc,
  gradePadrao,
  localValido,
  normalizarWhatsapp,
  periodoDiaInteiro,
  validarDia,
  validarGrade,
} from "../src/lib/disponibilidade-regras.ts";

test("Formulário: slug, validação espelhando o banco e payload exato da RPC", () => {
  assert.equal(slugDe("Dívida com a Receita? Fale já!"), "divida-com-a-receita-fale-ja");
  const f = { ...formularioVazio(), titulo: "Teste de campanha", slug: "teste-campanha" };
  assert.equal(validarFormulario(f), null);
  assert.match(validarFormulario({ ...f, status: "no_ar", perguntas: f.perguntas.filter((p) => p.tipo !== "telefone") }), /nome e de telefone/);
  assert.match(validarFormulario({ ...f, google_sheets_ativo: true, google_sheets_webhook_url: "https://evil.example/exec" }), /Apps Script/);
  assert.match(validarFormulario({ ...f, meta_test_event_code: "abc" }), /TEST/);
  assert.match(validarFormulario({ ...f, usar_pixel_global: false, meta_pixel_id: "" }), /Pixel próprio/);
  const rpc = paraRpc({ ...f, regras: [{ chave: "r", pergunta_ordem: 1, operador: "igual", valor: " Sim ", acao: "qualificar" }] });
  assert.deepEqual(Object.keys(rpc).sort(), ["p_form", "p_id", "p_perguntas", "p_regras"]);
  assert.ok(!("criado_por" in rpc.p_form) && !("id" in rpc.p_form), "o navegador não envia autoria nem id dentro do formulário");
  assert.deepEqual(rpc.p_perguntas.map((p) => p.ordem), [1, 2]);
  assert.equal(rpc.p_regras[0].valor, "Sim");
  assert.equal(rpc.p_form.meta_pixel_id, "", "pixel global não grava pixel próprio");
  assert.equal(conversao(1, 0), null);
  assert.equal(conversao(1, 4), 0.25);
  assert.ok(telefoneValido("(66) 99876-5432") && telefoneValido("5566998765432") && !telefoneValido("6633334444"));
});

test("Grade: padrão seg–sex, copiar para os dias úteis e almoço livre por dia", () => {
  const g = gradePadrao();
  assert.deepEqual(g.filter((d) => d.ativo).map((d) => d.dia_semana), [1, 2, 3, 4, 5]);
  const comAlmoco = g.map((d) => (d.dia_semana === 1 ? { ...d, hora_inicio: "09:00", tem_pausa_almoco: true, almoco_inicio: "12:30", almoco_fim: "13:30" } : d));
  const copiada = copiarParaDiasUteis(comAlmoco, 1);
  assert.ok([2, 3, 4, 5].every((dia) => {
    const d = copiada.find((x) => x.dia_semana === dia);
    return d.hora_inicio === "09:00" && d.tem_pausa_almoco && d.almoco_inicio === "12:30";
  }));
  assert.equal(copiada.find((x) => x.dia_semana === 6).ativo, false, "sábado não é dia útil: não muda");
  assert.equal(validarDia({ ...g[0], tem_pausa_almoco: true, almoco_inicio: "07:00", almoco_fim: "08:30" }), "O almoço precisa estar dentro do expediente.");
  assert.equal(validarDia({ ...g[0], hora_fim: "07:00" }), "A saída precisa ser depois da entrada.");
  assert.match(validarGrade([{ ...g[0], tem_pausa_almoco: true, almoco_inicio: "13:00", almoco_fim: "12:00" }]), /^Segunda-feira: /);
  const rpc = diasParaRpc([g[0], { ...g[1], tem_pausa_almoco: true }]);
  assert.equal(rpc[0].almoco_inicio, null, "sem pausa, o almoço não vai");
  assert.equal(rpc[1].almoco_inicio, "12:00");
});

test("Notificações e bloqueios: WhatsApp normalizado, link só https e dia inteiro", () => {
  assert.equal(normalizarWhatsapp("(66) 99900-1122"), "5566999001122");
  assert.equal(normalizarWhatsapp("123"), null);
  assert.ok(localValido("Rua das Flores, 10") && localValido("https://meet.google.com/abc"));
  assert.ok(!localValido("javascript:alert(1)") && !localValido("http://inseguro.example") && !localValido("<script>"));
  const p = periodoDiaInteiro("2026-12-14", "2026-12-15");
  assert.equal(p.fim.getTime() - p.inicio.getTime(), 2 * 86_400_000);
  assert.equal(periodoDiaInteiro("2026-12-15", "2026-12-14"), null);
});
