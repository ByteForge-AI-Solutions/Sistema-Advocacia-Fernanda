// Suspensão da aba "Prospecção" (Motor Outbound): executa os handlers REAIS das rotas /api/outbound com
// fetch simulado (Supabase e Motor falsos, nada sai para a rede) e confere menu, página e mensagens.
// Dados fictícios. Uso: node --test 03-crm-frontend/tests/prospeccao-suspensa.test.mjs
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// Resolve "@/..." como o tsconfig do CRM (src/...), para importar as rotas sem o Next.
const SRC = new URL("../src/", import.meta.url).href;
register(
  "data:text/javascript," +
    encodeURIComponent(`
      import { existsSync } from "node:fs";
      import { fileURLToPath } from "node:url";
      const SRC = ${JSON.stringify(SRC)};
      export async function resolve(spec, ctx, next) {
        if (spec.startsWith("@/")) {
          for (const ext of [".ts", ".tsx", "/index.ts"]) {
            const url = new URL(spec.slice(2) + ext, SRC);
            if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
          }
        }
        return next(spec, ctx);
      }
    `),
  import.meta.url,
);

const { lerModoAba, bloqueioProspeccao, abaNoMenu, MENSAGEM_PROSPECCAO_SUSPENSA } = await import("../src/lib/prospeccao-controle.ts");
const { mensagemErro } = await import("../src/lib/outbound-regras.ts");
const rota = (r) => import(pathToFileURL(fileURLToPath(new URL(`../src/app/api/outbound/${r}/route.ts`, import.meta.url))).href);
const R = {
  resumo: await rota("resumo"),
  templates: await rota("templates"),
  historico: await rota("historico"),
  campanhas: await rota("campanhas"),
  importar: await rota("importar-lote"),
  enviar: await rota("templates/enviar"),
  horarios: await rota("horarios-disponiveis"),
  agendar: await rota("agendar-reuniao"),
};

const SUPA = "https://crm-ficticio.supabase.co";
const MOTOR = "https://motor-ficticio.supabase.co/functions/v1/api-crm-bridge";
const TEL = "5565999990001"; // fictício
const CAMP = "11111111-1111-4111-8111-111111111111";
// JWT de formato válido (assinatura falsa: quem confere é o PostgREST simulado abaixo).
const jwt = (sub) => ["eyJhbGciOiJIUzI1NiJ9", Buffer.from(JSON.stringify({ sub })).toString("base64url"), "assinatura"].join(".");
const TOKENS = { socio: jwt("socio-1"), advogado: jwt("advogado-1"), estagiario: jwt("estagiario-1") };
const CARGO_DO_TOKEN = new Map(Object.entries(TOKENS).map(([cargo, t]) => [t, cargo]));

let chamadas = [];
let respostaMotor = () => ({ status: 200, corpo: { ok: true } });
const fetchOriginal = globalThis.fetch;
const ENV = { ...process.env };

globalThis.fetch = async (entrada, init = {}) => {
  const url = typeof entrada === "string" ? entrada : entrada.url;
  const metodo = (init.method ?? (typeof entrada === "string" ? "GET" : entrada.method) ?? "GET").toUpperCase();
  const cab = new Headers(init.headers ?? (typeof entrada === "string" ? undefined : entrada.headers));
  chamadas.push({ url, metodo });
  const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
  if (url.startsWith(`${SUPA}/rest/v1/rpc/crm_cargo_atual`)) {
    const cargo = CARGO_DO_TOKEN.get((cab.get("authorization") ?? "").replace(/^Bearer /, ""));
    return cargo ? json(cargo) : json({ message: "JWT inválido" }, 401);
  }
  if (url.startsWith(`${SUPA}/rest/v1/`)) return json([]);
  if (url.startsWith(`${SUPA}/functions/v1/outbound-agenda`)) return json({ ok: true, horarios: [] });
  if (url.startsWith(MOTOR)) {
    const r = respostaMotor(metodo, url.slice(MOTOR.length));
    return json(r.corpo, r.status);
  }
  throw new Error(`rede inesperada no teste: ${metodo} ${url}`);
};

after(() => {
  globalThis.fetch = fetchOriginal;
});

beforeEach(() => {
  chamadas = [];
  respostaMotor = (metodo, caminho) =>
    caminho === "/resumo"
      ? { status: 200, corpo: { organizacao: { whatsapp_configurado: true, crm_configurado: true }, metricas: {}, campanhas: [] } }
      : caminho.startsWith("/historico")
        ? { status: 200, corpo: { lead: { id: "lead-ficticio", nome: "Lead Sintético" }, atendimento: {}, cadencia: {}, mensagens: [] } }
        : { status: 200, corpo: { ok: true } };
  process.env = { ...ENV, NEXT_PUBLIC_SUPABASE_URL: SUPA, NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-ficticia", MOTOR_OUTBOUND_URL: MOTOR, OUTBOUND_API_KEY: "mob_ficticia_chave" };
  delete process.env.NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA;
});

const req = (metodo, caminho, { token, corpo } = {}) =>
  new Request(`https://crm-ficticio.vercel.app/api/outbound/${caminho}`, {
    method: metodo,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(corpo ? { "content-type": "application/json" } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });

// Todas as operações da aba, como a tela (ou um script com a sessão) as chama.
const OPERACOES = [
  ["consultar resumo", "leitura", () => R.resumo.GET(req("GET", "resumo", { token: T }))],
  ["consultar catálogo", "leitura", () => R.templates.GET(req("GET", "templates", { token: T }))],
  ["consultar histórico", "leitura", () => R.historico.GET(req("GET", `historico?telefone=${TEL}`, { token: T }))],
  ["criar campanha", "escrita", () => R.campanhas.POST(req("POST", "campanhas", { token: T, corpo: { nome: "Teste sintético", template_nome: "prospeccao_v1", tipo_caso: "trabalhista" } }))],
  ["ativar campanha", "escrita", () => R.campanhas.PATCH(req("PATCH", "campanhas", { token: T, corpo: { id: CAMP, acao: "iniciar" } }))],
  ["retomar/alterar campanha", "escrita", () => R.campanhas.PATCH(req("PATCH", "campanhas", { token: T, corpo: { id: CAMP, limite_diario: 10 } }))],
  ["importar leads", "escrita", () => R.importar.POST(req("POST", "importar-lote", { token: T, corpo: { campanha_id: CAMP, leads: [{ nome: "Lead Sintético", telefone: TEL }] } }))],
  ["template avulso", "escrita", () => R.enviar.POST(req("POST", "templates/enviar", { token: T, corpo: { template: "prospeccao_v1", telefone: TEL, variaveis: {} } }))],
];
let T = null;

const corpoDe = async (r) => ({ status: r.status, corpo: await r.json() });

test("variável da aba: só 'somente_leitura' e 'liberada' exatos abrem; o resto (inclusive ausente) é suspensa", () => {
  for (const v of [undefined, null, "", " ", "suspensa", "sim", "true", "1", "LIBERADA", "Liberada", "liberado", "somente-leitura"]) {
    assert.equal(lerModoAba(v), "suspensa", String(v));
  }
  assert.equal(lerModoAba("somente_leitura"), "somente_leitura");
  assert.equal(lerModoAba(" liberada "), "liberada");
  assert.equal(abaNoMenu("suspensa"), false);
  assert.equal(abaNoMenu("somente_leitura"), true);
  assert.equal(bloqueioProspeccao("somente_leitura", "leitura"), null);
  assert.equal(bloqueioProspeccao("liberada", "escrita"), null);
});

for (const [perfil, token] of [["sócio", TOKENS.socio], ["advogado", TOKENS.advogado], ["sem sessão", null]]) {
  test(`aba suspensa (padrão do deploy), ${perfil}: toda operação recebe 423 sem autenticar nem tocar o Motor`, async () => {
    T = token;
    for (const [nome, , chamar] of OPERACOES) {
      const { status, corpo } = await corpoDe(await chamar());
      assert.equal(status, 423, nome);
      assert.equal(corpo.erro.codigo, "prospeccao_suspensa", nome);
    }
    assert.deepEqual(chamadas, [], "nenhuma chamada de rede (nem Supabase, nem Motor)");
  });
}

test("aba suspensa: a tela que já estava aberta recebe a mensagem de suspensão", async () => {
  T = TOKENS.socio;
  const r = await R.importar.POST(req("POST", "importar-lote", { token: T, corpo: { campanha_id: CAMP, leads: [] } }));
  assert.equal(mensagemErro(r.status, await r.json()), "Prospecção temporariamente suspensa.");
  assert.equal(chamadas.length, 0);
});

test("reabertura futura em somente leitura: consultas passam; cadastro, importação, campanha e envio continuam com 423", async () => {
  process.env.NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA = "somente_leitura";
  for (const token of [TOKENS.socio, TOKENS.advogado]) {
    T = token;
    for (const [nome, tipo, chamar] of OPERACOES) {
      chamadas = [];
      const { status, corpo } = await corpoDe(await chamar());
      if (tipo === "leitura") {
        assert.equal(status, 200, nome);
        assert.ok(chamadas.some((c) => c.url.startsWith(MOTOR) && c.metodo === "GET"), `${nome}: lê do Motor`);
        assert.ok(chamadas.every((c) => !c.url.startsWith(MOTOR) || c.metodo === "GET"), `${nome}: só GET no Motor`);
      } else {
        assert.equal(status, 423, nome);
        assert.equal(corpo.erro.codigo, "prospeccao_somente_leitura", nome);
        assert.deepEqual(chamadas, [], `${nome}: nada sai do CRM`);
      }
    }
  }
});

test("somente leitura: sessão e cargo continuam conferidos nas consultas (estagiário 403, sem sessão 401)", async () => {
  process.env.NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA = "somente_leitura";
  assert.equal((await R.resumo.GET(req("GET", "resumo", { token: TOKENS.estagiario }))).status, 403);
  assert.equal((await R.resumo.GET(req("GET", "resumo"))).status, 401);
  assert.ok(chamadas.every((c) => !c.url.startsWith(MOTOR)), "Motor não consultado sem cargo válido");
});

test("aba liberada no CRM não libera envio: o Motor (trava 005) ainda recusa e o 423 dele chega à tela", async () => {
  process.env.NEXT_PUBLIC_PROSPECCAO_OUTBOUND_ABA = "liberada";
  respostaMotor = (metodo, caminho) =>
    caminho === "/templates/enviar"
      ? { status: 423, corpo: { erro: { codigo: "envios_suspensos", mensagem: "Prospecção suspensa" } } }
      : { status: 423, corpo: { erro: { codigo: "operacoes_suspensas", mensagem: "Prospecção suspensa" } } };
  T = TOKENS.socio;
  for (const [nome, tipo, chamar] of OPERACOES.filter(([, t]) => t === "escrita")) {
    const r = await chamar();
    const corpo = await r.json();
    assert.equal(r.status, 423, nome);
    assert.equal(corpo.erro.codigo, nome === "template avulso" ? "envios_suspensos" : "operacoes_suspensas", `${nome} (${tipo})`);
    assert.match(mensagemErro(r.status, corpo), /suspensa no Motor/);
  }
});

test("agenda da Cláudia (receptivo) não é afetada pela suspensão: horários e reunião seguem para a Edge", async () => {
  const h = await R.horarios.GET(new Request("https://crm-ficticio.vercel.app/api/outbound/horarios-disponiveis?area_caso=trabalhista", {
    headers: { "x-outbound-webhook-token": "x".repeat(40) },
  }));
  assert.equal(h.status, 200);
  const a = await R.agendar.POST(new Request("https://crm-ficticio.vercel.app/api/outbound/agendar-reuniao", {
    method: "POST",
    headers: { "x-outbound-webhook-token": "x".repeat(40), "content-type": "application/json" },
    body: JSON.stringify({ telefone: TEL, nome: "Lead Sintético", data_hora_inicio: "2026-12-20T10:00:00-03:00" }),
  }));
  assert.equal(a.status, 200);
  assert.equal(chamadas.filter((c) => c.url.startsWith(`${SUPA}/functions/v1/outbound-agenda`)).length, 2);
  assert.ok(chamadas.every((c) => !c.url.startsWith(MOTOR)));
});

test("menu e página: item fora do menu e página sem formulários enquanto suspensa", () => {
  const ler = (p) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
  const pagina = ler("app/painel/prospeccao/outbound/page.tsx");
  assert.ok(pagina.includes('MODO === "suspensa"') && pagina.includes("MENSAGEM_PROSPECCAO_SUSPENSA"));
  // A página não importa formulário, tabela nem cliente do Motor: a tela só entra pelo dynamic(), fora do modo suspenso.
  for (const proibido of ["nova-campanha-form", "importar-planilha", "enviar-template-individual", "tabela-campanhas", "@/lib/outbound\""]) {
    assert.ok(!pagina.includes(proibido), proibido);
  }
  assert.match(pagina, /MODO === "suspensa"\s*\?\s*null\s*:\s*dynamic\(\(\) => import\("@\/components\/prospeccao-outbound\/tela-prospeccao-outbound"\)/);
  const menu = ler("components/painel/sidebar.tsx");
  assert.match(menu, /\.\.\.\(abaNoMenu\(modoAbaProspeccao\(\)\)\s*\?\s*\[\{ href: "\/painel\/prospeccao\/outbound"/);
  assert.ok(menu.includes('{ href: "/painel/prospeccao", label: "Prospecção (CNPJ)"'), "a aba Prospecção (CNPJ) fica como está");
  assert.equal(MENSAGEM_PROSPECCAO_SUSPENSA, "Prospecção temporariamente suspensa");
});

test("rotas: a trava vem antes de autenticar em toda rota da prospecção e não existe nas rotas da agenda", () => {
  const ler = (r) => readFileSync(fileURLToPath(new URL(`../src/app/api/outbound/${r}/route.ts`, import.meta.url)), "utf8");
  const tipos = { resumo: "leitura", templates: "leitura", historico: "leitura", campanhas: "escrita", "importar-lote": "escrita", "templates/enviar": "escrita" };
  for (const [r, tipo] of Object.entries(tipos)) {
    const t = ler(r);
    const funcoes = t.split("export async function").slice(1);
    assert.ok(funcoes.length >= 1, r);
    for (const f of funcoes) {
      assert.ok(f.includes(`exigirProspeccao("${tipo}")`), `${r}: exigirProspeccao("${tipo}")`);
      assert.ok(f.indexOf("exigirProspeccao(") < f.indexOf("await autenticar(req)"), `${r}: trava antes da sessão`);
    }
  }
  for (const r of ["horarios-disponiveis", "agendar-reuniao"]) assert.ok(!ler(r).includes("exigirProspeccao"), r);
  assert.ok(existsSync(fileURLToPath(new URL("../src/components/prospeccao-outbound/tela-prospeccao-outbound.tsx", import.meta.url))));
});
