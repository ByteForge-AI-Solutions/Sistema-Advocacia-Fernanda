/**
 * LGPD: CPF/CNPJ em textos livres (funções puras, sem imports com "@/": usadas no navegador, nas rotas
 * do servidor e nos testes do Node). `src/lib/leads.ts` reexporta tudo daqui.
 */
export function cpfValido(d: string): boolean {
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (base: string, pesoIni: number) => {
    const soma = [...base].reduce((s, c, i) => s + Number(c) * (pesoIni - i), 0);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(d.slice(0, 9), 10) === Number(d[9]) && dv(d.slice(0, 10), 11) === Number(d[10]);
}

export function cnpjValido(d: string): boolean {
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const dv = (base: string) => {
    const pesos = base.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const r = [...base].reduce((s, c, i) => s + Number(c) * pesos[i], 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(d.slice(0, 12)) === Number(d[12]) && dv(d.slice(0, 13)) === Number(d[13]);
}

/**
 * true se o texto contém um CPF ou CNPJ válido (com ou sem pontuação).
 * Usado para barrar documentos em campos que aparecem em listas, agenda e etiquetas.
 */
export function contemDocumentoPessoal(texto: string): boolean {
  if (/\d{3}\.\d{3}\.\d{3}-\d{2}/.test(texto) || /\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/.test(texto)) return true;
  const trechos = texto.match(/[\d./-]{11,18}/g) ?? [];
  return trechos.some((t) => {
    const d = t.replace(/\D/g, "");
    return cpfValido(d) || cnpjValido(d);
  });
}
