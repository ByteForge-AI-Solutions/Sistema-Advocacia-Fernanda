// Regras do módulo de marketing (v13): quem vê o quê e validação da configuração. Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/marketing.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROTA_MARKETING,
  ehMarketing,
  explicarErro,
  podeVerMarketing,
  rotaPermitidaMarketing,
  taxa,
  validarIntegracao,
} from "../src/lib/marketing-regras.ts";

test("Cargos: só sócio e marketing_digital abrem o módulo; marketing fica preso a ele", () => {
  assert.equal(podeVerMarketing("socio"), true);
  assert.equal(podeVerMarketing("marketing_digital"), true);
  for (const c of ["advogado", "estagiario", "desenvolvedor", "", "Marketing_Digital"]) assert.equal(podeVerMarketing(c), false, c);
  assert.equal(ehMarketing("socio"), false);
  assert.equal(rotaPermitidaMarketing(ROTA_MARKETING), true);
  // v18: a jornada dos leads (só leitura) também é do marketing.
  assert.equal(rotaPermitidaMarketing("/painel/leads"), true);
  assert.equal(rotaPermitidaMarketing("/painel/leadsx"), false);
  for (const rota of ["/painel", "/painel/atendimentos", "/painel/prospeccao", "/painel/financeiro", "/painel/marketingx"]) {
    assert.equal(rotaPermitidaMarketing(rota), false, rota);
  }
});

const BASE = {
  meta_pixel_id: "", meta_waba_id: "", meta_ativo: false, google_customer_id: "", google_conversion_action_id: "",
  google_conversion_action_lead_id: "", google_ativo: false, enviar_valor: false,
};

test("Configuração: ids só numéricos, conta do Google com ou sem traços, e plataforma só liga completa", () => {
  const ok = validarIntegracao({ ...BASE, google_customer_id: "123-456-7890", google_conversion_action_id: "555", google_ativo: true });
  assert.ok("dados" in ok);
  assert.equal(ok.dados.google_customer_id, "1234567890");
  assert.equal(ok.dados.meta_pixel_id, null, "vazio vira null");
  assert.ok("erro" in validarIntegracao({ ...BASE, meta_pixel_id: "https://evil" }));
  assert.ok("erro" in validarIntegracao({ ...BASE, google_customer_id: "123" }));
  assert.ok("erro" in validarIntegracao({ ...BASE, meta_ativo: true, meta_pixel_id: "123456789" }), "Meta sem WABA não liga");
  assert.ok("erro" in validarIntegracao({ ...BASE, google_ativo: true, google_customer_id: "1234567890" }), "Google sem ação não liga");
});

test("Taxas e mensagens: sem base mostra '—'; códigos técnicos viram texto para a equipe", () => {
  assert.equal(taxa(1, 0), null);
  assert.equal(taxa(1, 4), 0.25);
  assert.match(explicarErro("meta_http_400"), /Recusado/);
  assert.match(explicarErro("google_http_503"), /indisponível/);
  assert.match(explicarErro("meta_sem_configuracao"), /desligada|secret/);
  assert.equal(explicarErro(null), "");
});
