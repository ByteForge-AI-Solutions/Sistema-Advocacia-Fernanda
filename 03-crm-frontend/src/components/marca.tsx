import Image from "next/image";

/**
 * Logotipo oficial da Dias e Fernandes Advogados, vetor extraído de "Logotipo 7.pdf"
 * (cores convertidas de FOGRA39 para sRGB). Arquivos em public/:
 *  - logo-dias-fernandes-completo.svg: monograma + nome em dourado e claro, para FUNDO ESCURO;
 *  - logo-dias-fernandes-claro.svg: a mesma arte em azul-marinho e dourado fechado, para FUNDO CLARO;
 *  - logo-df-simbolo.svg: só o monograma "dF" no disco azul-marinho (menu, favicon, ícones).
 * SVG local: o next/image serve sem otimização (não precisa de dangerouslyAllowSVG) e a CSP já
 * libera img-src 'self'.
 */
export const LOGO_COMPLETO_FUNDO_ESCURO = "/logo-dias-fernandes-completo.svg";
export const LOGO_COMPLETO_FUNDO_CLARO = "/logo-dias-fernandes-claro.svg";
export const LOGO_SIMBOLO = "/logo-df-simbolo.svg";
export const NOME_ESCRITORIO = "Dias e Fernandes Advogados";

/** Proporção do viewBox do logotipo completo (583,25 × 296,68). */
const COMPLETO_L = 583;
const COMPLETO_A = 297;

/**
 * Logotipo completo. `claro` = para fundo escuro (texto claro), mantendo a API antiga do componente.
 * A altura vem do `className` (largura automática pela proporção).
 */
export function Marca({
  claro = false,
  className = "h-20 w-auto",
  preload = false,
}: {
  claro?: boolean;
  className?: string;
  preload?: boolean;
}) {
  return (
    <Image
      src={claro ? LOGO_COMPLETO_FUNDO_ESCURO : LOGO_COMPLETO_FUNDO_CLARO}
      alt={NOME_ESCRITORIO}
      width={COMPLETO_L}
      height={COMPLETO_A}
      preload={preload}
      className={className}
    />
  );
}

/** Só o monograma "dF" (disco azul-marinho próprio: tem contraste em qualquer fundo). */
export function SimboloDF({ className = "size-10", decorativo = true }: { className?: string; decorativo?: boolean }) {
  return (
    <Image
      src={LOGO_SIMBOLO}
      alt={decorativo ? "" : NOME_ESCRITORIO}
      aria-hidden={decorativo || undefined}
      width={200}
      height={200}
      className={`shrink-0 ${className}`}
    />
  );
}
