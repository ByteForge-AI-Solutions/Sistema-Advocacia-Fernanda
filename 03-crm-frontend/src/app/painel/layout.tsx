"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { Sidebar } from "@/components/painel/sidebar";
import { ROTA_MARKETING, ehMarketing, rotaPermitidaMarketing } from "@/lib/marketing-regras";

/** Área logada: protege todas as rotas /painel/* e exibe o menu lateral. */
export default function PainelLayout({ children }: LayoutProps<"/painel">) {
  const router = useRouter();
  const pathname = usePathname();
  const { estado, perfil, sair } = useAuth();
  // v13: marketing digital só usa o módulo de marketing. A tela das demais rotas nem é montada
  // (o RLS já não entrega dado jurídico a esse cargo; isto evita telas vazias e chamadas inúteis).
  const foraDoMarketing = !!perfil && ehMarketing(perfil.cargo) && !rotaPermitidaMarketing(pathname);

  useEffect(() => {
    if (estado === "deslogado") router.replace("/login");
    else if (foraDoMarketing) router.replace(ROTA_MARKETING);
  }, [estado, foraDoMarketing, router]);

  if (estado !== "autenticado" || !perfil || foraDoMarketing) {
    return (
      <div className="flex flex-1 items-center justify-center" role="status">
        <LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden />
        <span className="sr-only">Carregando…</span>
      </div>
    );
  }

  return (
    // overflow-x-clip (e não hidden): corta o vazamento lateral no celular sem criar um contêiner de
    // rolagem, o que quebraria o cabeçalho sticky.
    <div className="flex min-h-dvh flex-1 flex-col overflow-x-clip">
      <Sidebar perfil={perfil} onSair={() => void sair()} />
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">{children}</div>
    </div>
  );
}
