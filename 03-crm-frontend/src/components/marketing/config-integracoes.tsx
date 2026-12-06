"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CircleAlert, CircleCheck, KeyRound, LoaderCircle, RefreshCw, Save } from "lucide-react";
import { carregarIntegracao, salvarIntegracao, statusConexoes, type StatusConexoes } from "@/lib/marketing";
import { validarIntegracao, type IntegracaoForm } from "@/lib/marketing-regras";

const campo =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-navy-500 focus:ring-2 focus:ring-navy-500/20";

const VAZIO: IntegracaoForm = {
  meta_pixel_id: "", meta_waba_id: "", meta_ativo: false, google_customer_id: "", google_conversion_action_id: "",
  google_conversion_action_lead_id: "", google_ativo: false, enviar_valor: false,
};

function SituacaoConexao({ nome, s }: { nome: string; s: StatusConexoes["meta"] | undefined }) {
  if (!s) return null;
  const pronto = s.ativo && s.idsConfigurados && s.secretsFaltando.length === 0;
  return (
    <p className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${pronto ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
      {pronto ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
      <span>
        {pronto
          ? `${nome}: pronto para enviar.`
          : !s.ativo
            ? `${nome}: desligado nesta tela. Os eventos ficam como "Sem configuração" e podem ser reprocessados depois.`
            : s.secretsFaltando.length
              ? `${nome}: faltam os secrets ${s.secretsFaltando.join(", ")} na Edge Function (supabase secrets set ...).`
              : `${nome}: preencha os ids abaixo.`}
      </span>
    </p>
  );
}

/** Configuração não secreta das integrações (sócio e marketing). Tokens nunca passam por aqui. */
export function ConfigIntegracoes({ onAviso }: { onAviso: (m: string) => void }) {
  const [form, setForm] = useState<IntegracaoForm>(VAZIO);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [conexao, setConexao] = useState<StatusConexoes | null>(null);
  const [erroConexao, setErroConexao] = useState<string | null>(null);
  const [verificando, setVerificando] = useState(true);

  // Só altera o estado quando a resposta chega (nada síncrono dentro do efeito).
  const acompanharStatus = useCallback((p: Promise<StatusConexoes>) => {
    p.then(
      (s) => {
        setConexao(s);
        setErroConexao(null);
        setVerificando(false);
      },
      (e: unknown) => {
        setErroConexao(e instanceof Error ? e.message : "Não foi possível verificar.");
        setVerificando(false);
      },
    );
  }, []);
  const verificar = () => {
    setVerificando(true);
    acompanharStatus(statusConexoes());
  };

  useEffect(() => {
    let atual = true;
    carregarIntegracao().then(
      (c) => {
        if (!atual) return;
        if (c) setForm(c);
        setCarregando(false);
      },
      (e: unknown) => {
        if (!atual) return;
        setErro(e instanceof Error ? e.message : "Erro ao carregar.");
        setCarregando(false);
      },
    );
    acompanharStatus(statusConexoes());
    return () => {
      atual = false;
    };
  }, [acompanharStatus]);

  const muda = <K extends keyof IntegracaoForm>(k: K, v: IntegracaoForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function salvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const v = validarIntegracao(form);
    if ("erro" in v) {
      setErro(v.erro);
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      await salvarIntegracao(v.dados);
      onAviso("Configuração salva.");
      verificar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível salvar.");
    } finally {
      setSalvando(false);
    }
  }

  if (carregando) {
    return (
      <div className="flex justify-center py-10" role="status">
        <LoaderCircle className="size-5 animate-spin text-navy-700" aria-hidden />
        <span className="sr-only">Carregando configuração…</span>
      </div>
    );
  }

  return (
    <form onSubmit={salvar} className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <fieldset className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <legend className="px-1 text-sm font-semibold text-slate-900">Meta Ads (Conversions API)</legend>
          <div className="mt-2 grid gap-3">
            <label className="text-sm text-slate-600">
              ID do conjunto de dados (pixel)
              <input className={`${campo} mt-1`} inputMode="numeric" value={form.meta_pixel_id} onChange={(e) => muda("meta_pixel_id", e.target.value)} />
            </label>
            <label className="text-sm text-slate-600">
              ID da conta do WhatsApp Business (WABA)
              <input className={`${campo} mt-1`} inputMode="numeric" value={form.meta_waba_id} onChange={(e) => muda("meta_waba_id", e.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.meta_ativo} onChange={(e) => muda("meta_ativo", e.target.checked)} className="size-4 rounded border-slate-300" />
              Enviar conversões para a Meta
            </label>
          </div>
          <SituacaoConexao nome="Meta" s={conexao?.meta} />
        </fieldset>

        <fieldset className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <legend className="px-1 text-sm font-semibold text-slate-900">Google Ads (conversões offline)</legend>
          <div className="mt-2 grid gap-3">
            <label className="text-sm text-slate-600">
              ID da conta (123-456-7890)
              <input className={`${campo} mt-1`} inputMode="numeric" value={form.google_customer_id} onChange={(e) => muda("google_customer_id", e.target.value)} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm text-slate-600">
                Ação de conversão: contrato
                <input className={`${campo} mt-1`} inputMode="numeric" value={form.google_conversion_action_id} onChange={(e) => muda("google_conversion_action_id", e.target.value)} />
              </label>
              <label className="text-sm text-slate-600">
                Ação de conversão: lead (opcional)
                <input className={`${campo} mt-1`} inputMode="numeric" value={form.google_conversion_action_lead_id} onChange={(e) => muda("google_conversion_action_lead_id", e.target.value)} />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.google_ativo} onChange={(e) => muda("google_ativo", e.target.checked)} className="size-4 rounded border-slate-300" />
              Enviar conversões para o Google
            </label>
          </div>
          <SituacaoConexao nome="Google" s={conexao?.google} />
        </fieldset>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={form.enviar_valor} onChange={(e) => muda("enviar_valor", e.target.checked)} className="mt-0.5 size-4 rounded border-slate-300" />
          <span>
            Enviar o valor do contrato fechado junto com a conversão
            <span className="mt-0.5 block text-xs text-slate-500">
              Desligado, as plataformas recebem só o evento. Nunca são enviados nome, telefone, CPF/CNPJ, área ou relato do caso.
            </span>
          </span>
        </label>
        {conexao && !conexao.agendadorConfigurado && (
          <p className="mt-3 flex items-start gap-2 text-xs text-amber-800">
            <KeyRound className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            O envio automático precisa do secret ADS_DISPARO_TOKEN (32 caracteres ou mais) e de um agendamento (cron). Até lá, use &quot;Processar agora&quot;.
          </p>
        )}
      </div>

      {(erro || erroConexao) && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {erro ?? erroConexao}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={verificar} disabled={verificando}
          className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-slate-50 disabled:opacity-60">
          <RefreshCw className={`size-4 ${verificando ? "animate-spin" : ""}`} aria-hidden /> Verificar conexão
        </button>
        <button type="submit" disabled={salvando}
          className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-navy-800 disabled:opacity-60">
          {salvando ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Save className="size-4" aria-hidden />} Salvar
        </button>
      </div>
    </form>
  );
}
