import { Suspense } from "react";
import { FormularioPublico } from "@/components/formularios/formulario-publico";

/**
 * Formulário externo de campanha (v14), público. Com Cache Components, o slug é dado de
 * execução: o acesso fica dentro de <Suspense> (ver docs de rotas dinâmicas do Next 16).
 */
export default function FormularioPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<main className="min-h-screen" aria-busy="true" />}>
      {params.then(({ slug }) => (
        <FormularioPublico slug={slug} />
      ))}
    </Suspense>
  );
}
