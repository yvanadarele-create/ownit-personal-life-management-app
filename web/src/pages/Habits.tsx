import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, DAY_NAMES, pct, scheduleLabel, fmtDate } from "../lib/api";
import { useSession } from "../lib/session";
import { ErrorBox, Meter, useLoad } from "../components/Ui";

interface Habit {
  id: string; name: string; description: string | null; category_id: string | null; schedule_type: "daily" | "days" | "weekly";
  days_of_week: number[]; weekly_target: number | null; preferred_time: string | null; reminder_enabled: boolean; reminder_time: string | null;
  status: "active" | "paused"; start_date: string; goalIds: string[]; streak: { current: number; best: number; unit: string };
  consistency30: number | null; totalCompletions: number; week: { done: number; target: number } | null;
}
interface Category { id: string; name: string; color: string }

export function Habits() {
  const { me } = useSession();
  const { data, error } = useLoad(() => Promise.all([api.get<{ habits: Habit[] }>("/habits"), api.get<Category[]>("/categories")]));
  const [showCats, setShowCats] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <p className="muted">Loading…</p>;
  const [{ habits }, cats] = data;
  const active = habits.filter((h) => h.status === "active");
  const paused = habits.filter((h) => h.status === "paused");
  const limit = me?.entitlement.limits.maxActiveHabits;
  const cat = (id: string | null) => cats.find((c) => c.id === id);
  const row = (h: Habit) => (
    <li key={h.id}>
      <Link to={`/habits/${h.id}`} className="habit-item" style={{ textDecoration: "none", color: "inherit" }}>
        <span className="dot" style={{ background: cat(h.category_id)?.color ?? "#C9C2B3", width: 12, height: 12 }} />
        <div className="body">
          <div className="name">{h.name}</div>
          <div className="meta"><span>{scheduleLabel(h)}</span>{cat(h.category_id) && <span>{cat(h.category_id)!.name}</span>}
            <span>{h.streak.current} {h.streak.unit} streak · best {h.streak.best}</span></div>
        </div>
        <div style={{ width: 90, textAlign: "right" }}><div className="small muted">30 days</div><strong>{pct(h.consistency30)}</strong></div>
      </Link>
    </li>
  );
  return (
    <>
      <div className="spread"><h1>Habits</h1><Link className="btn" to="/habits/new">New habit</Link></div>
      {limit != null && <p className="small muted">{active.length} of {limit} active habits on the free plan. <Link to="/settings/billing">Premium is unlimited.</Link></p>}
      <div className="panel">{active.length ? <ul className="list">{active.map(row)}</ul> : <div className="empty"><p className="muted">No active habits yet.</p><Link className="btn" to="/habits/new">Create one</Link></div>}</div>
      {paused.length > 0 && <><h2>Paused</h2><p className="small muted">Paused days never count as missed.</p><div className="panel"><ul className="list">{paused.map(row)}</ul></div></>}
      <button className="btn ghost" onClick={() => setShowCats(!showCats)} aria-expanded={showCats}>{showCats ? "Hide" : "Manage"} life areas</button>
      {showCats && <Categories />}
    </>
  );
}

function Categories() {
  const { data, error, reload } = useLoad(() => api.get<Category[]>("/categories"));
  const [name, setName] = useState(""), [color, setColor] = useState("#4B2386");
  const [err, setErr] = useState<unknown>(null);
  const add = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    try { await api.post("/categories", { name, color }); setName(""); reload(); } catch (x) { setErr(x); }
  };
  return (
    <div className="panel">
      <h2>Life areas</h2>
      <ErrorBox error={error || err} />
      <ul className="list">{data?.map((c) => (
        <li key={c.id} className="spread" style={{ padding: "10px 0" }}>
          <span><span className="dot" style={{ background: c.color, marginRight: 10 }} />{c.name}</span>
          <button className="btn ghost small" onClick={async () => { if (confirm(`Delete "${c.name}"? Habits in it stay, uncategorised.`)) { await api.del(`/categories/${c.id}`); reload(); } }}>Delete</button>
        </li>))}</ul>
      <form className="row" onSubmit={add} style={{ marginTop: 12 }}>
        <input className="input" style={{ flex: 1 }} required maxLength={60} placeholder="New area, e.g. Family" value={name} onChange={(e) => setName(e.target.value)} aria-label="Area name" />
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Area colour" style={{ width: 48, height: 44, border: 0, background: "none" }} />
        <button className="btn secondary">Add area</button>
      </form>
    </div>
  );
}

export function HabitEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const [cats, setCats] = useState<Category[]>([]);
  const [goals, setGoals] = useState<{ id: string; title: string; status: string }[]>([]);
  const [f, setF] = useState({
    name: "", description: "", categoryId: "", scheduleType: "daily" as "daily" | "days" | "weekly", daysOfWeek: [1, 2, 3, 4, 5] as number[],
    weeklyTarget: 3, preferredTime: "", reminderEnabled: false, reminderTime: "", goalIds: [] as string[],
  });
  const [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<Category[]>("/categories").then(setCats);
    api.get("/goals").then((g) => setGoals(g.filter((x: any) => x.status === "active")));
    if (id) api.get<{ habits: Habit[] }>("/habits").then(({ habits }) => {
      const h = habits.find((x) => x.id === id); if (!h) return;
      setF({ name: h.name, description: h.description ?? "", categoryId: h.category_id ?? "", scheduleType: h.schedule_type,
        daysOfWeek: h.days_of_week.length ? h.days_of_week : [1, 2, 3, 4, 5], weeklyTarget: h.weekly_target ?? 3,
        preferredTime: h.preferred_time ?? "", reminderEnabled: h.reminder_enabled, reminderTime: h.reminder_time ?? "", goalIds: h.goalIds });
    });
  }, [id]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    const schedule = f.scheduleType === "daily" ? { scheduleType: "daily" } : f.scheduleType === "days" ? { scheduleType: "days", daysOfWeek: f.daysOfWeek } : { scheduleType: "weekly", weeklyTarget: f.weeklyTarget };
    const body = { name: f.name, description: f.description || null, categoryId: f.categoryId || null, schedule,
      preferredTime: f.preferredTime || null, reminderEnabled: f.reminderEnabled && !!(f.reminderTime || f.preferredTime), reminderTime: f.reminderTime || f.preferredTime || null, goalIds: f.goalIds };
    try {
      const r = id ? await api.patch(`/habits/${id}`, body) : await api.post("/habits", body);
      nav(id ? `/habits/${id}` : "/", { replace: true }); void r;
    } catch (x) { setError(x); setBusy(false); }
  };
  const toggleDay = (d: number) => setF({ ...f, daysOfWeek: f.daysOfWeek.includes(d) ? f.daysOfWeek.filter((x) => x !== d) : [...f.daysOfWeek, d].sort() });
  return (
    <form onSubmit={submit}>
      <h1>{id ? "Edit habit" : "New habit"}</h1>
      <ErrorBox error={error} />
      <div className="panel">
        <div className="field"><label htmlFor="n">Habit</label><input id="n" className="input" required maxLength={80} placeholder="e.g. Walk 30 minutes" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="d">Why it matters (optional)</label><textarea id="d" className="input" maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        <div className="field"><label htmlFor="c">Life area</label>
          <select id="c" className="input" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
            <option value="">None</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      </div>
      <div className="panel">
        <span className="label">How often</span>
        <div className="seg" role="group" aria-label="Frequency" style={{ margin: "8px 0 14px", flexWrap: "wrap" }}>
          <button type="button" aria-pressed={f.scheduleType === "daily"} onClick={() => setF({ ...f, scheduleType: "daily" })}>Every day</button>
          <button type="button" aria-pressed={f.scheduleType === "days"} onClick={() => setF({ ...f, scheduleType: "days" })}>Specific days</button>
          <button type="button" aria-pressed={f.scheduleType === "weekly"} onClick={() => setF({ ...f, scheduleType: "weekly" })}>Times per week</button>
        </div>
        {f.scheduleType === "days" && <div className="days" role="group" aria-label="Days">{DAY_NAMES.map((n, i) => <button type="button" key={n} className="chip" aria-pressed={f.daysOfWeek.includes(i + 1)} onClick={() => toggleDay(i + 1)}>{n}</button>)}</div>}
        {f.scheduleType === "weekly" && (
          <div className="field"><label htmlFor="wt">Times per week, on any days</label>
            <div className="chips" id="wt">{[2, 3, 4, 5].map((n) => <button type="button" key={n} className="chip" aria-pressed={f.weeklyTarget === n} onClick={() => setF({ ...f, weeklyTarget: n })}>{n}×</button>)}
              {[1, 6].map((n) => <button type="button" key={n} className="chip" aria-pressed={f.weeklyTarget === n} onClick={() => setF({ ...f, weeklyTarget: n })}>{n}×</button>)}</div>
            <span className="hint">It stays on your Today list until you've hit the week's target.</span></div>
        )}
        <div className="field" style={{ marginTop: 14 }}><label htmlFor="pt">Preferred time (optional)</label><input id="pt" type="time" className="input" style={{ maxWidth: 180 }} value={f.preferredTime} onChange={(e) => setF({ ...f, preferredTime: e.target.value })} /></div>
        <label className="row" style={{ marginBottom: 10 }}><input type="checkbox" checked={f.reminderEnabled} onChange={(e) => setF({ ...f, reminderEnabled: e.target.checked })} /> Remind me if it isn't done</label>
        {f.reminderEnabled && <div className="field"><label htmlFor="rt">Reminder time</label><input id="rt" type="time" className="input" style={{ maxWidth: 180 }} required value={f.reminderTime || f.preferredTime} onChange={(e) => setF({ ...f, reminderTime: e.target.value })} /><span className="hint">In your time zone. Enable notifications on this device in Settings.</span></div>}
      </div>
      {goals.length > 0 && (
        <div className="panel"><span className="label">Contributes to goals</span>
          <div className="chips" style={{ marginTop: 8 }}>{goals.map((g) => <button type="button" key={g.id} className="chip" aria-pressed={f.goalIds.includes(g.id)}
            onClick={() => setF({ ...f, goalIds: f.goalIds.includes(g.id) ? f.goalIds.filter((x) => x !== g.id) : [...f.goalIds, g.id] })}>{g.title}</button>)}</div></div>
      )}
      <div className="row"><button className="btn" disabled={busy}>{busy ? "Saving…" : id ? "Save changes" : "Create habit"}</button><button type="button" className="btn ghost" onClick={() => nav(-1)}>Cancel</button></div>
    </form>
  );
}

export function HabitDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data, error, reload } = useLoad(() => api.get(`/habits/${id}/history?days=90`), [id]);
  const [err, setErr] = useState<unknown>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <p className="muted">Loading…</p>;
  const h = data.habit;
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); reload(); } catch (e) { setErr(e); } };
  const toggle = (d: { date: string; status: string | null }) => act(() => d.status === "done" ? api.del(`/habits/${id}/logs/${d.date}`) : api.put(`/habits/${id}/logs/${d.date}`, { status: "done" }));
  const recent = data.days.slice(-8).reverse();
  return (
    <>
      <Link to="/habits" className="small">All habits</Link>
      <div className="spread"><h1>{h.name}</h1><Link className="btn secondary" to={`/habits/${id}/edit`}>Edit</Link></div>
      {h.description && <p className="muted">{h.description}</p>}
      <p className="small muted">{scheduleLabel(h)}{h.status === "paused" && " · paused"} · since {fmtDate(h.start_date, { day: "numeric", month: "short", year: "numeric" })}</p>
      <ErrorBox error={err} />
      <div className="stat-row">
        <div className="stat"><div className="v">{data.streak.current}</div><div className="k">current streak ({data.streak.unit})</div></div>
        <div className="stat"><div className="v">{data.streak.best}</div><div className="k">personal record</div></div>
        <div className="stat"><div className="v">{pct(data.stats.rate)}</div><div className="k">kept, last {data.days.length} days</div></div>
        <div className="stat"><div className="v">{data.stats.achieved + data.stats.extra}</div><div className="k">completions in this window</div></div>
      </div>
      <div className="panel">
        <h2>History</h2>
        <div className="heat" aria-label="Completion history, oldest first">
          {data.days.map((d: any) => <span key={d.date} title={`${d.date}: ${d.status ?? (d.due ? "not done" : "not scheduled")}`} className={d.status ?? (d.due ? "due" : "off")} />)}
        </div>
        <div className="legend"><span><i style={{ background: "var(--lime)" }} />Done</span><span><i style={{ background: "#F6E9E9" }} />Due, not done</span><span><i style={{ background: "var(--purple-soft)" }} />Rest day</span><span><i style={{ borderStyle: "dashed" }} />Not scheduled</span></div>
        {data.limitedByPlan && <p className="small muted" style={{ marginTop: 10 }}>Free plan shows the last {data.days.length} days. <Link to="/settings/billing">Premium shows your full history.</Link></p>}
        <Meter value={data.stats.rate} label="Consistency" />
      </div>
      <div className="panel">
        <h2>Fix the last week</h2>
        <p className="small muted">Forgot to check something off? You can update the last 7 days.</p>
        <ul className="list">{recent.map((d: any) => (
          <li key={d.date} className="spread" style={{ padding: "8px 0" }}>
            <span>{fmtDate(d.date, { weekday: "short", day: "numeric", month: "short" })} {!d.due && <span className="small muted">· not scheduled</span>}</span>
            <button className={`btn ${d.status === "done" ? "lime" : "secondary"}`} onClick={() => toggle(d)} disabled={h.status === "paused" && !d.status}>{d.status === "done" ? "Done" : d.status === "skipped" ? "Rest day" : "Mark done"}</button>
          </li>))}</ul>
      </div>
      <div className="row">
        {h.status === "active"
          ? <button className="btn secondary" onClick={() => act(() => api.post(`/habits/${id}/pause`))}>Pause habit</button>
          : <button className="btn" onClick={() => act(() => api.post(`/habits/${id}/resume`))}>Resume habit</button>}
        <Link className="btn secondary" to={`/progress#challenge-${id}`}>Start a challenge</Link>
        <button className="btn ghost" style={{ color: "var(--danger)" }} onClick={async () => {
          if (confirm(`Delete "${h.name}" and its history? This can't be undone. Pausing keeps your history.`)) { await api.del(`/habits/${id}`); nav("/habits", { replace: true }); }
        }}>Delete</button>
      </div>
    </>
  );
}
