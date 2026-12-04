"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, CircleAlert, LoaderCircle, UsersRound } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { AvisosReuniao, Bloqueios, PreferenciasNotificacao, StatusAoVivo } from "@/components/disponibilidade/bloqueios-avisos";
import { GradeSemanal } from "@/components/disponibilidade/grade-semanal";
import { Toast } from "@/components/toast";
import { buscarEquipeVisivel, ehSocio, rotuloMembro, type MembroEquipe } from "@/lib/advogados";
import { carregarGrade, carregarPreferencias, type Grade, type Preferencias } from "@/lib/disponibilidade-grade";

/**
 * Minha disponibilidade & notificações (v15). Cada titular cuida da própria grade, bloqueios e
 * WhatsApp de aviso; o sócio escolhe qualquer pessoa da equipe no topo. Estagiário vê a grade
 * (só leitura) e cadastra o próprio WhatsApp. As permissões são do banco (RLS + RPC); a tela espelha.
 */
export default function DisponibilidadePage() {
  const { perfil } = useAuth();
  const [equipe, setEquipe] = useState<MembroEquipe[]>([]);
  const [alvo, setAlvo] = useState<string | null>(null);
  const [dados, setDados] = useState<{ alvo: string; versao: number; grade: Grade | null; prefs: Preferencias | null; erro: string | null } | null>(null);
  const [versao, setVersao] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const fecharAviso = useCallback(() => setAviso(null), []);
  const advogadoId = alvo ?? perfil?.id ?? null;

  useEffect(() => {
    if (!perfil) return;
    let atual = true;
    buscarEquipeVisivel(perfil).then((m) => atual && setEquipe(m), () => atual && setEquipe([]));
    return () => {
      atual = false;
    };
  }, [perfil]);

  useEffect(() => {
    if (!advogadoId) return;
    let atual = true;
    Promise.all([carregarGrade(advogadoId), carregarPreferencias(advogadoId)]).then(
      ([grade, prefs]) => atual && setDados({ alvo: advogadoId, versao, grade, prefs, erro: null }),
      (e: unknown) => atual && setDados({ alvo: advogadoId, versao, grade: null, prefs: null, erro: e instanceof Error ? e.message : "Erro ao carregar." }),
    );
    return () => {
      atual = false;
    };
  }, [advogadoId, versao]);

  if (!perfil || !advogadoId) return null;
  const membro = equipe.find((m) => m.id === advogadoId);
  const proprio = advogadoId === perfil.id;
  // Espelho das políticas: grade/bloqueios = o próprio titular/sócio/desenvolvedor ou o sócio para a equipe.
  const podeEditarGrade = (proprio && ["advogado", "socio", "desenvolvedor"].includes(perfil.cargo)) || (!proprio && ehSocio(perfil));
  const podeEditarPrefs = (proprio && perfil.cargo !== "marketing_digital") || (!proprio && ehSocio(perfil));
  const carregando = !dados || dados.alvo !== advogadoId || dados.versao !== versao;
  const chave = `${advogadoId}:${versao}`;

  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-navy-950">
            <CalendarClock className="size-6 text-navy-700" aria-hidden /> Disponibilidade &amp; notificações
          </h1>
          <p className="mt-1 text-sm text-slate-500">{proprio ? "Seus dias, horários, almoço, bloqueios e avisos de reunião." : `Grade de ${membro?.nome ?? "membro da equipe"}.`}</p>
        </div>
        <StatusAoVivo advogadoId={advogadoId} />
      </div>

      {equipe.length > 1 && (
        <div className="mt-5 flex items-center gap-2">
          <UsersRound className="size-4 text-slate-400" aria-hidden />
          <label htmlFor="alvo" className="text-sm text-slate-600">{ehSocio(perfil) ? "Advogado(a):" : "Equipe:"}</label>
          <select id="alvo" value={advogadoId} onChange={(e) => setAlvo(e.target.value)}
            className="rounded-lg border-0 bg-white py-1.5 pl-3 pr-8 text-sm text-slate-700 ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-navy-500">
            {equipe.map((m) => <option key={m.id} value={m.id}>{rotuloMembro(m, perfil.id)}</option>)}
          </select>
        </div>
      )}

      <div className="mt-6 space-y-6">
        {carregando ? (
          <div className="flex justify-center py-16" role="status"><LoaderCircle className="size-6 animate-spin text-navy-700" aria-hidden /><span className="sr-only">Carregando…</span></div>
        ) : dados.erro || !dados.grade || !dados.prefs ? (
          <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {dados.erro ?? "Não foi possível carregar."}
          </p>
        ) : (
          <>
            <GradeSemanal key={`g:${chave}`} advogadoId={advogadoId} inicial={dados.grade} podeEditar={podeEditarGrade}
              onSalvo={(m) => { setAviso(m); setVersao((v) => v + 1); }} />
            <div className="grid gap-6 lg:grid-cols-2">
              <Bloqueios key={`b:${advogadoId}`} advogadoId={advogadoId} podeEditar={podeEditarGrade} onAviso={setAviso} />
              <PreferenciasNotificacao key={`p:${chave}`} advogadoId={advogadoId} inicial={dados.prefs} podeEditar={podeEditarPrefs} onAviso={setAviso} />
            </div>
            <AvisosReuniao key={`a:${advogadoId}`} advogadoId={advogadoId} onAviso={setAviso} />
          </>
        )}
      </div>
      {aviso && <Toast mensagem={aviso} onFechar={fecharAviso} />}
    </main>
  );
}
