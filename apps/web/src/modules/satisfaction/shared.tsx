import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthProvider";
import { EmptyState, LoadingState, Notice, Table } from "../../shared/ui";
import { errorText, SatisfactionError, type Event } from "./api";
import { formatTimestamp } from "./format";
import { indicatorLabel, stateLabel } from "./model";
import { useVoteName } from "./votes";

type LoadResult<T> = { key: string; revision: number; data?: T; error?: unknown };
// `merge` impede que uma recarga iniciada antes de um salvamento desfaça o que já foi confirmado.
export function useData<T>(key: string, load: (signal: AbortSignal) => Promise<T>, poll = 0, merge?: (previous: T, next: T) => T) {
  const { refresh } = useAuth();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<LoadResult<T>>();
  const latest = useRef(load);
  latest.current = load;
  const merged = useRef(merge);
  merged.current = merge;
  const current = key;
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function run() {
      try {
        const data = await latest.current(controller.signal);
        if (!controller.signal.aborted) setResult(previous => ({ key: current, revision,
          data: merged.current && previous?.key === current && previous.data !== undefined ? merged.current(previous.data, data) : data,
        }));
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof SatisfactionError && (error.kind === "session" || error.kind === "access")) refresh();
        const recoverable = error instanceof SatisfactionError && error.kind === "network";
        setResult(previous => ({
          key: current, revision, error, data: recoverable && previous?.key === current ? previous.data : undefined,
        }));
      }
      if (poll && !controller.signal.aborted) timer = window.setTimeout(checkVisible, poll);
    }
    function checkVisible() {
      if (controller.signal.aborted) return;
      if (document.visibilityState === "visible") void run();
      else timer = window.setTimeout(checkVisible, poll);
    }
    void run();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [current, poll, refresh, revision]);
  const matched = result?.key === current ? result : undefined;
  return {
    data: matched?.data, error: matched?.error, loading: !matched,
    reload: () => setRevision(n => n + 1),
    refreshing: !!matched && matched.revision !== revision,
    update: (change: (data: T) => T) => setResult(previous => previous?.key === current && previous.data !== undefined
      ? { ...previous, data: change(previous.data) } : previous),
  };
}

export function Result<T>({ query, label, children }: {
  query: ReturnType<typeof useData<T>>; label: string; children: (data: T) => ReactNode;
}) {
  if (query.loading) return <LoadingState label={label}/>;
  return <>
    {query.error && <Notice error>{errorText(query.error)} <button type="button" onClick={query.reload}>Tentar novamente</button></Notice>}
    {query.data !== undefined && children(query.data)}
  </>;
}

export function Missing({ to }: { to: string }) {
  return <EmptyState title="Registro indisponível" actions={<Link className="button-link" to={to}>Voltar</Link>}>
    Confira o endereço ou solicite acesso à unidade responsável.
  </EmptyState>;
}

export function NavRow({ links, label }: { links: { to: string; text: string }[]; label: string }) {
  const { pathname, state } = useLocation();
  return <nav className="sat-nav" aria-label={label}>
    {links.map(link => <Link key={link.to} to={link.to} state={state} aria-current={pathname === link.to ? "page" : undefined}>{link.text}</Link>)}
  </nav>;
}

export function PageButtons({ previous, next }: { previous?: () => void; next?: () => void }) {
  if (!previous && !next) return null;
  return <div className="actions sat-pages">
    <button type="button" disabled={!previous} onClick={previous}>Anterior</button>
    <button type="button" disabled={!next} onClick={next}>Próxima página</button>
  </div>;
}

export function History({ events }: { events: Event[] }) {
  const voteLabel = useVoteName();
  if (!events.length) return <p className="muted">Nenhum evento registrado.</p>;
  return <Table headers={["Data", "Decisão", "Autoria"]}>
    {events.map(event => <tr key={event.id ?? `${event.indicator ?? ""}:${event.version}`}>
      <td>{formatTimestamp(event.occurred_at ?? event.decided_at ?? null)}</td>
      <td>{event.indicator && <>{indicatorLabel(event.indicator)} · </>}{stateLabel(event.action ?? event.state)}
        {event.final_option && <> · {voteLabel(event.final_option)}</>}
        <p className="sat-text">{event.reason ?? event.justification ?? event.body}</p>
      </td>
      <td className="sat-identifier">{event.actor_id}</td>
    </tr>)}
  </Table>;
}

export function useOperation() {
  const { refresh } = useAuth();
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function run(operation: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await operation();
    } catch (failure) {
      if (failure instanceof SatisfactionError && (failure.kind === "session" || failure.kind === "access")) refresh();
      setError(failure);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, clearError: () => setError(undefined) };
}

export function OperationError({ error, reload }: { error: unknown; reload?: () => void }) {
  if (!error) return null;
  return <Notice error>{errorText(error)}
    {reload && error instanceof SatisfactionError && error.kind === "conflict" &&
      <> <button type="button" onClick={reload}>Recarregar estado atual</button></>}
  </Notice>;
}
