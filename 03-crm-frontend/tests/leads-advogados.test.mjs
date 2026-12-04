// Leads por advogado (v16): quem vê o quê, validação do cadastro e payload da RPC. Dados fictícios.
// Uso: node --test 03-crm-frontend/tests/leads-advogados.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatarTelefoneLead,
  linkIndividual,
  paraRpcLead,
  podeEditarLeads,
  podeVerLeadsPorAdvogado,
  taxaConversao,
  telefoneLead,
  validarNovoLead,
  veEquipeNosLeads,
} from "../src/lib/leads-advogados-regras.ts";

test("Acesso: sócio, desenvolvedor e marketing com abas; advogado só os dele; marketing só lê; estagiário fora", () => {
  assert.ok(podeVerLeadsPorAdvogado("socio") && podeVerLeadsPorAdvogado("advogado") && podeVerLeadsPorAdvogado("desenvolvedor"));
  // v18: o marketing audita a jornada (as views não trazem relato nem CPF), sem cadastrar nem mudar etapa.
  assert.ok(podeVerLeadsPorAdvogado("marketing_digital") && !podeVerLeadsPorAdvogado("estagiario"));
  assert.ok(veEquipeNosLeads("socio") && veEquipeNosLeads("desenvolvedor") && veEquipeNosLeads("marketing_digital") && !veEquipeNosLeads("advogado"));
  assert.ok(podeEditarLeads("socio") && podeEditarLeads("advogado") && podeEditarLeads("desenvolvedor"));
  assert.ok(!podeEditarLeads("marketing_digital") && !podeEditarLeads("estagiario") && !podeEditarLeads(""));
});

const BASE = { nome: "Maria Lead", telefone: "(66) 98111-2233", area: "tributario", tipoCaso: "", canal: "indicacao", campanha: "", advogadoId: null };

test("Cadastro: telefone obrigatório, área entre as 6, canal da lista e nada de CPF/CNPJ", () => {
  assert.deepEqual(validarNovoLead(BASE), {});
  assert.ok(validarNovoLead({ ...BASE, telefone: "" }).telefone);
  assert.ok(validarNovoLead({ ...BASE, area: "penal" }).area);
  assert.ok(validarNovoLead({ ...BASE, canal: "tiktok" }).canal);
  assert.ok(validarNovoLead({ ...BASE, nome: "Maria 529.982.247-25" }).nome);
  assert.ok(validarNovoLead({ ...BASE, tipoCaso: "Empresa 11.222.333/0001-81" }).tipoCaso);
  assert.ok(validarNovoLead({ ...BASE, campanha: "camp<script>" }).campanha);
  assert.equal(telefoneLead("66981112233"), "5566981112233");
  assert.equal(telefoneLead("123"), null);
});

test("RPC: advogado não envia responsável; sócio envia o escolhido; campos vazios viram null", () => {
  const adv = paraRpcLead({ ...BASE, advogadoId: "x" }, false);
  assert.equal(adv.p_advogado_id, null);
  assert.equal(adv.p_telefone, "5566981112233");
  assert.equal(adv.p_tipo_caso, null);
  assert.equal(adv.p_utm_campaign, null);
  assert.deepEqual(Object.keys(adv).sort(), ["p_advogado_id", "p_area", "p_canal", "p_nome_cliente", "p_telefone", "p_tipo_caso", "p_utm_campaign", "p_utm_source"]);
  assert.equal(paraRpcLead({ ...BASE, advogadoId: "abc" }, true).p_advogado_id, "abc");
});

test("Métricas e exibição: taxa com 1 casa, telefone formatado e link individual validado", () => {
  assert.equal(taxaConversao({ total: 3, convertidos: 1 }), 33.3);
  assert.equal(taxaConversao({ total: 0, convertidos: 0 }), 0);
  assert.equal(formatarTelefoneLead("5566981112233"), "+55 (66) 98111-2233");
  assert.equal(linkIndividual("https://crm.exemplo.com.br", "divida-receita", "caio-pereira-melo"), "https://crm.exemplo.com.br/f/divida-receita?adv=caio-pereira-melo");
  assert.equal(linkIndividual("https://crm.exemplo.com.br", "divida-receita", "../admin"), null);
  assert.equal(linkIndividual("https://crm.exemplo.com.br", "divida-receita", null), null);
});
