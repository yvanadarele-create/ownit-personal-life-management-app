import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, pct, fmtDate } from "../lib/api";
import { useSession } from "../lib/session";
import { ErrorBox, Meter, useLoad } from "../components/Ui";

export function Goals() {
  const { me } = useSession();
  const { data, error, reload } = useLoad(() => Promise.all([api.get("/goals"), api.get("/habits")]));
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ title: "", description: "", targetDate: "", habitIds: [] as string[] });
  const [err, setErr] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    try { await api.post("/goals", { ...f, description: f.description || null, targetDate: f.targetDate || null }); setF({ title: "", description: "", targetDate: "", habitIds: [] }); setOpen(false); reload(); }
    catch (x) { setErr(x); }
  };
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); reload(); } catch (x) { setErr(x); } };
  if (error) return <ErrorBox error={error} />;
  if (!data) return <p className="muted">Loading…</p>;
  const [goals, { habits }] = data;
  const limit = me?.entitlement.limits.maxActiveGoals;
  return (
    <>
      <div className="spread"><h1>Goals</h1><button className="btn" onClick={() => setOpen(!open)}>{open ? "Close" : "New goal"}</button></div>
      <p className="muted">Goals are where you're going. Habits are how you get there. Link them to see how today's actions add up.</p>
      {limit != null && <p className="small muted">Free plan: up to {limit} active goals. <Link to="/settings/billing">Premium is unlimited.</Link></p>}
      <ErrorBox error={err} />
      {open && (
        <form className="panel" onSubmit={submit}>
          <div className="field"><label htmlFor="gt">Goal</label><input id="gt" className="input" required maxLength={120} placeholder="Improve my physical fitness" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <div className="field"><label htmlFor="gd">Why it matters (optional)</label><textarea id="gd" className="input" maxLength={1000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          <div className="field"><label htmlFor="gdt">Target date (optional)</label><input id="gdt" type="date" className="input" style={{ maxWidth: 200 }} value={f.targetDate} onChange={(e) => setF({ ...f, targetDate: e.target.value })} /></div>
          <span className="label">Habits that move it forward</span>
          <div className="chips" style={{ margin: "8px 0 14px" }}>{habits.map((h: any) => <button type="button" key={h.id} className="chip" aria-pressed={f.habitIds.includes(h.id)}
            onClick={() => setF({ ...f, habitIds: f.habitIds.includes(h.id) ? f.habitIds.filter((x) => x !== h.id) : [...f.habitIds, h.id] })}>{h.name}</button>)}
            {!habits.length && <span className="muted small">Create habits first, then link them here.</span>}</div>
          <button className="btn">Create goal</button>
        </form>
      )}
      {goals.length === 0 && !open && <div className="panel empty"><h2>Name something bigger</h2><p className="muted" style={{ margin: "0 auto 14px" }}>A goal gives your habits a reason.</p><button className="btn" onClick={() => setOpen(true)}>Create a goal</button></div>}
      {goals.map((g: any) => (
        <div key={g.id} className="panel" style={{ opacity: g.status === "archived" ? 0.6 : 1 }}>
          <div className="spread"><h2 style={{ marginBottom: 0 }}>{g.title}</h2>{g.status !== "active" && <span className={`pill ${g.status === "achieved" ? "lime" : ""}`}>{g.status === "achieved" ? "Achieved" : "Archived"}</span>}</div>
          {g.description && <p className="muted" style={{ marginTop: 6 }}>{g.description}</p>}
          {g.target_date && <p className="small muted">Target: {fmtDate(g.target_date, { day: "numeric", month: "long", year: "numeric" })}</p>}
          {g.habits.length ? (
            <>
              <div className="spread small" style={{ marginTop: 10 }}><span>Linked habits kept, last 30 days</span><strong>{pct(g.consistency30)}</strong></div>
              <Meter value={g.consistency30} label={`${g.title} consistency`} />
              <p className="small muted" style={{ marginTop: 6 }}>Since you set this goal: {g.sinceStart.achieved} of {g.sinceStart.expected} scheduled actions done.</p>
              <ul className="list">{g.habits.map((h: any) => (
                <li key={h.id} className="spread" style={{ padding: "8px 0" }}><Link to={`/habits/${h.id}`} style={{ color: "inherit" }}>{h.name}</Link><span className="small muted">{pct(h.rate30)} · {h.streak.current} {h.streak.unit} streak</span></li>))}</ul>
            </>
          ) : <p className="small muted">No habits linked yet. Edit a habit to link it to this goal.</p>}
          <div className="row" style={{ marginTop: 10 }}>
            {g.status === "active" && <button className="btn secondary" onClick={() => act(() => api.patch(`/goals/${g.id}`, { status: "achieved" }))}>Mark achieved</button>}
            {g.status === "active" ? <button className="btn ghost" onClick={() => act(() => api.patch(`/goals/${g.id}`, { status: "archived" }))}>Archive</button>
              : <button className="btn ghost" onClick={() => act(() => api.patch(`/goals/${g.id}`, { status: "active" }))}>Reactivate</button>}
            <button className="btn ghost" style={{ color: "var(--danger)" }} onClick={() => confirm("Delete this goal? Linked habits are kept.") && act(() => api.del(`/goals/${g.id}`))}>Delete</button>
          </div>
        </div>
      ))}
    </>
  );
}
