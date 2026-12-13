"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarClock,
  CalendarDays,
  ChartNoAxesColumn,
  Gavel,
  Inbox,
  Landmark,
  LogOut,
  Megaphone,
  Menu,
  MessageCircle,
  Send,
  Target,
  SquareKanban,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { SimboloDF } from "@/components/marca";
import { CARGO_LABEL, type Advogado } from "@/lib/advogados";
import { CARGO_MARKETING, ehMarketing } from "@/lib/marketing-regras";
import { abaNoMenu, modoAbaProspeccao } from "@/lib/prospeccao-controle";

interface ItemMenu {
  href: string;
  label: string;
  icone: LucideIcon;
  /**
   * Se definido, o item só aparece para estes cargos (o servidor também nega aos demais).
   */
  cargos?: string[];
}

/** Menu em seções. Para adicionar uma página, inclua o item na seção adequada. */
const SECOES: { titulo: string; itens: ItemMenu[] }[] = [
  {
    titulo: "Atendimento",
    itens: [
      { href: "/painel", label: "Fila de fichas", icone: Inbox },
      // Inbox omnichannel (antes "Conversas do bot"): bot + equipe no WhatsApp.
      { href: "/painel/atendimentos", label: "Atendimentos", icone: MessageCircle },
      // v20: Kanban estilo Projuris. Marketing digital só lê o quadro comercial (as RPCs recusam escrita).
      { href: "/painel/kanban", label: "Kanban", icone: SquareKanban, cargos: ["socio", "advogado", "estagiario", "desenvolvedor", CARGO_MARKETING] },
    ],
  },
  {
    titulo: "Agenda e prazos",
    itens: [
      { href: "/painel/agenda", label: "Agenda", icone: CalendarDays },
      { href: "/painel/processos", label: "Processos e prazos", icone: Gavel },
      { href: "/painel/disponibilidade", label: "Disponibilidade", icone: CalendarClock },
    ],
  },
  {
    titulo: "Gestão",
    itens: [
      { href: "/painel/financeiro", label: "Financeiro", icone: Wallet },
      { href: "/painel/dashboard", label: "Indicadores", icone: ChartNoAxesColumn },
      // v22: prospecção ativa no WhatsApp (Motor Outbound). Só sócios e titulares (as rotas /api/outbound conferem).
      // Fora do menu enquanto a aba estiver suspensa (src/lib/prospeccao-controle.ts); volta em somente leitura.
      ...(abaNoMenu(modoAbaProspeccao())
        ? [{ href: "/painel/prospeccao/outbound", label: "Prospecção", icone: Send, cargos: ["socio", "advogado"] }]
        : []),
      // v11: só sócios e advogados titulares (RLS e Edge Function conferem de novo).
      { href: "/painel/prospeccao", label: "Prospecção (CNPJ)", icone: Landmark, cargos: ["socio", "advogado"] },
    ],
  },
  {
    titulo: "Marketing",
    // v13: sócios e marketing digital (RLS e RPCs conferem de novo no banco).
    itens: [
      { href: "/painel/marketing", label: "Marketing & Ads", icone: Megaphone, cargos: ["socio", CARGO_MARKETING] },
      // v16: leads próprios do advogado; sócio e desenvolvedor com abas por advogado.
      // v18: marketing digital audita a jornada (só leitura; sem relato nem CPF nas views).
      { href: "/painel/leads", label: "Leads por advogado", icone: Target, cargos: ["socio", "advogado", "desenvolvedor", CARGO_MARKETING] },
    ],
  },
];

/** Marketing digital vê SÓ os itens que o citam explicitamente (nada do atendimento jurídico). */
function secoesDo(cargo: string) {
  const visivel = (i: ItemMenu) => (ehMarketing(cargo) ? !!i.cargos?.includes(cargo) : !i.cargos || i.cargos.includes(cargo));
  return SECOES.map((s) => ({ ...s, itens: s.itens.filter(visivel) })).filter((s) => s.itens.length);
}

function iniciais(nome: string) {
  const partes = nome.trim().split(/\s+/);
  return ((partes[0]?.[0] ?? "") + (partes.length > 1 ? partes[partes.length - 1][0] : "")).toUpperCase();
}

/** "/painel" só fica ativo na própria rota; os demais também nas sub-rotas. */
function estaAtivo(pathname: string, href: string) {
  return href === "/painel" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

/** Item ativo = o mais específico (em /painel/prospeccao/outbound, "Prospecção", não "Prospecção (CNPJ)"). */
function itemAtivo(pathname: string, itens: ItemMenu[]): ItemMenu | undefined {
  return itens.filter((i) => estaAtivo(pathname, i.href)).sort((a, b) => b.href.length - a.href.length)[0];
}

/** Miolo do menu (seções, perfil e Sair): o mesmo na barra fixa do desktop e na gaveta do celular. */
function ConteudoMenu({ perfil, pathname, onSair, onNavegar }: {
  perfil: Advogado;
  pathname: string;
  onSair: () => void;
  onNavegar?: () => void;
}) {
  const secoes = secoesDo(perfil.cargo);
  const hrefAtivo = itemAtivo(pathname, secoes.flatMap((s) => s.itens))?.href;
  return (
    <>
      {perfil.cargo === "desenvolvedor" && (
        <p className="mx-3 mt-4 rounded-md bg-amber-400/15 px-3 py-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-amber-200 ring-1 ring-amber-300/30">
          Modo desenvolvedor
        </p>
      )}

      <nav aria-label="Menu principal" className="flex-1 space-y-6 overflow-y-auto overscroll-contain px-3 py-6">
        {secoes.map((secao) => (
          <div key={secao.titulo}>
            <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-navy-400">{secao.titulo}</p>
            <div className="space-y-0.5">
              {secao.itens.map(({ href, label, icone: Icone }) => {
                const ativo = href === hrefAtivo;
                return (
                  <Link
                    key={href}
                    href={href}
                    onClick={onNavegar}
                    aria-current={ativo ? "page" : undefined}
                    className={`flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition lg:min-h-0 ${
                      ativo ? "bg-white/10 text-white" : "text-navy-200 hover:bg-white/5 hover:text-white"
                    }`}
                  >
                    <Icone className="size-4.5" aria-hidden />
                    {label}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-white/10 p-4 pb-safe lg:pb-4">
        <div className="flex items-center gap-3">
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-semibold text-white ring-1 ring-white/20"
            aria-hidden
          >
            {iniciais(perfil.nome)}
          </span>
          <div className="min-w-0 leading-tight">
            <p className="truncate text-sm font-medium text-white">{perfil.nome}</p>
            <p className="text-xs text-navy-300">{CARGO_LABEL[perfil.cargo]}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onSair}
          className="mt-4 flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-navy-200 transition hover:bg-white/5 hover:text-white lg:min-h-0"
        >
          <LogOut className="size-4" aria-hidden />
          Sair
        </button>
      </div>
    </>
  );
}

/** Logotipo oficial no menu: monograma "dF" + nome do escritório (texto em HTML, nítido em qualquer tela). */
function Marca() {
  return (
    <>
      <SimboloDF className="size-10" />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-sm font-semibold tracking-wide text-white">Dias e Fernandes</span>
        <span className="block text-[10px] font-medium uppercase tracking-[0.24em] text-ouro-400">Advogados · CRM</span>
      </span>
    </>
  );
}

/**
 * Desktop (lg+): barra lateral fixa. Celular e tablet: cabeçalho fixo com o título da página e o
 * botão de menu, que abre uma gaveta lateral. A gaveta fecha ao tocar num link, no fundo
 * escuro, no X ou com Esc, e trava a rolagem da página enquanto está aberta.
 */
export function Sidebar({ perfil, onSair }: { perfil: Advogado; onSair: () => void }) {
  const pathname = usePathname();
  const [aberto, setAberto] = useState(false);
  const botaoFechar = useRef<HTMLButtonElement>(null);
  const botaoAbrir = useRef<HTMLButtonElement>(null);
  const titulo = itemAtivo(pathname, secoesDo(perfil.cargo).flatMap((s) => s.itens))?.label ?? "CRM";

  useEffect(() => {
    if (!aberto) return;
    const rolagemAnterior = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    botaoFechar.current?.focus();
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAberto(false);
    };
    document.addEventListener("keydown", aoTeclar);
    const abrir = botaoAbrir.current;
    return () => {
      document.body.style.overflow = rolagemAnterior;
      document.removeEventListener("keydown", aoTeclar);
      abrir?.focus();
    };
  }, [aberto]);

  const fechar = () => setAberto(false);

  return (
    <>
      {/* Desktop: barra lateral fixa */}
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-64 flex-col bg-navy-950 lg:flex">
        <div className="flex h-16 items-center gap-2.5 border-b border-white/10 px-6 text-white">
          <Marca />
        </div>
        <ConteudoMenu perfil={perfil} pathname={pathname} onSair={onSair} />
      </aside>

      {/* Celular e tablet: cabeçalho fixo com o título da página */}
      <header className="sticky top-0 z-30 bg-navy-950 pt-[env(safe-area-inset-top)] lg:hidden">
        <div className="flex h-14 items-center gap-2 px-2 sm:px-4">
          <button
            ref={botaoAbrir}
            type="button"
            onClick={() => setAberto(true)}
            aria-label="Abrir menu"
            aria-expanded={aberto}
            aria-controls="menu-gaveta"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg text-navy-100 transition hover:bg-white/10 hover:text-white"
          >
            <Menu className="size-5" aria-hidden />
          </button>
          <SimboloDF className="size-8" decorativo={false} />
          <p className="min-w-0 flex-1 truncate text-base font-semibold text-white">{titulo}</p>
          {perfil.cargo === "desenvolvedor" && (
            <span className="shrink-0 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200 ring-1 ring-amber-300/30">
              Dev
            </span>
          )}
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-semibold text-white ring-1 ring-white/20"
            aria-hidden
          >
            {iniciais(perfil.nome)}
          </span>
        </div>
      </header>

      {/* Gaveta (só abaixo de lg). Sempre no DOM para a transição; inerte quando fechada. */}
      <div className={`fixed inset-0 z-40 lg:hidden ${aberto ? "" : "pointer-events-none"}`} aria-hidden={!aberto} inert={!aberto}>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Fechar menu"
          onClick={fechar}
          className={`absolute inset-0 bg-navy-950/60 transition-opacity duration-200 motion-reduce:transition-none ${aberto ? "opacity-100" : "opacity-0"}`}
        />
        <div
          id="menu-gaveta"
          role="dialog"
          aria-modal="true"
          aria-label="Menu principal"
          className={`absolute inset-y-0 left-0 flex w-[min(18rem,85vw)] flex-col bg-navy-950 pt-[env(safe-area-inset-top)] shadow-2xl transition-transform duration-200 ease-out motion-reduce:transition-none ${
            aberto ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <div className="flex h-14 items-center gap-2.5 border-b border-white/10 pl-4 pr-2 text-white">
            <Marca />
            <button
              ref={botaoFechar}
              type="button"
              onClick={fechar}
              aria-label="Fechar menu"
              className="ml-auto flex size-11 items-center justify-center rounded-lg text-navy-200 transition hover:bg-white/10 hover:text-white"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <ConteudoMenu perfil={perfil} pathname={pathname} onSair={() => { fechar(); onSair(); }} onNavegar={fechar} />
        </div>
      </div>
    </>
  );
}
