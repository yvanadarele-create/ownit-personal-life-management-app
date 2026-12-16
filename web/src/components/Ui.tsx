import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../lib/api";
import { Crown } from "./Icons";

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  return (
    <div className="error" role="alert">
      {e.message}
      {e.status === 402 && <> <Link to="/settings/billing">See Premium</Link></>}
    </div>
  );
}

export function Toast({ children, onDone }: { children: ReactNode; onDone: () => void }) {
  useEffect(() => { const t = setTimeout(onDone, 4200); return () => clearTimeout(t); }, [onDone]);
  return <div className="toast" role="status">{children}</div>;
}

/** The OWNIT crown ring: today's honest completion. The crown fills when every committed habit is done. */
export function CrownRing({ done, total }: { done: number; total: number }) {
  const r = 56, c = 2 * Math.PI * r;
  const frac = total ? done / total : 0;
  const owned = total > 0 && done === total;
  return (
    <div className={`ring ${owned ? "owned" : ""}`} role="img" aria-label={total ? `${done} of ${total} habits done today` : "Nothing scheduled today"}>
      <svg viewBox="0 0 132 132"><circle className="track" cx="66" cy="66" r={r} strokeWidth="11" fill="none" />
        <circle className="bar" cx="66" cy="66" r={r} strokeWidth="11" fill="none" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} /></svg>
      <div className="center">
        <svg className="crown" viewBox="0 0 32 24" aria-hidden="true"><path d="M3 21 L4.5 6 L10.5 12.5 L16 3 L21.5 12.5 L27.5 6 L29 21 Z" /></svg>
        <div className="pct">{total ? `${Math.round(frac * 100)}%` : "—"}</div>
        <div className="of">{total ? `${done} of ${total}` : "free day"}</div>
      </div>
    </div>
  );
}

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const reload = async () => {
    setLoading(true);
    try { setData(await fn()); setError(null); } catch (e) { setError(e); } finally { setLoading(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, deps);
  return { data, error, loading, reload, setData };
}

export function Meter({ value, label }: { value: number | null; label: string }) {
  const v = value === null ? 0 : Math.round(value * 100);
  return <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={v} aria-label={label}><span style={{ width: `${v}%` }} /></div>;
}

export { Crown };
