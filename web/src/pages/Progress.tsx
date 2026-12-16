import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, pct, fmtDate, DAY_NAMES } from "../lib/api";
import { useSession } from "../lib/session";
import { ErrorBox, Meter, useLoad } from "../components/Ui";

type Range = "week" | "month" | "year";

function Bars({ days }: { days: { date: string; rate: number | null; scheduled: number; done: number }[] }) {
  return (
    <>
      <div className="bars" role="img" aria-label="Daily completion of scheduled habits">
        {days.map((d) => (
          <div key={d.date} className={`b ${d.rate === null ? "none" : d.rate < 1 ? "partial" : ""}`}
            style={{ height: d.rate === null ? undefined : `${Math.max(2, d.rate * 100)}%`, opacity: d.rate !== null && d.rate < 1 ? 0.35 + d.rate * 0.65 : undefined }}
            title={`${d.date}: ${d.rate === null ? "nothing scheduled" : `${d.done}/${d.scheduled}`}`} />
        ))}
      </div>
      <div className="axis"><span>{fmtDate(days[0].date, { day: "numeric", month: "short" })}</span><span>{fmtDate(days[days.length - 1].date, { day: "numeric", month: "short" })}</span></div>
      <div className="legend"><span><i style={{ background: "var(--lime)" }} />All done</span><span><i style={{ background: "var(--purple)" }} />Partly done</span><span><i style={{ background: "var(--line)" }} />Nothing scheduled</span></div>
    </>
  );
}

export function Progress() {
  const { me } = useSession();
  const premium = me?.entitlement.plan === "premium";
  const [range, setRange] = useState<Range>("week");
  const [offset, setOffset] = useState(0);
  const { data, error } = useLoad(() => api.get(`/stats?range=${range}&offset=${offset}`), [range, offset]);
  const ach = useLoad(() => api.get("/achievements"));
  const choose = (r: Range) => { setRange(r); setOffset(0); };
  return (
    <>
      <h1>Progress</h1>
      <div className="spread" style={{ marginBottom: 14 }}>
        <div className="seg" role="group" aria-label="Period">
          {(["week", "month", "year"] as Range[]).map((r) => <button key={r} aria-pressed={range === r} onClick={() => choose(r)}>{r[0].toUpperCase() + r.slice(1)}{r === "year" && !premium ? " ✦" : ""}</button>)}
        </div>
        <div className="row">
          <button className="btn ghost" onClick={() => setOffset(offset + 1)} aria-label="Previous period">‹ Earlier</button>
          <button className="btn ghost" onClick={() => setOffset(Math.max(0, offset - 1))} disabled={offset === 0} aria-label="Next period">Later ›</button>
        </div>
      </div>
      {error ? <ErrorBox error={error} /> : !data ? <p className="muted">Loading…</p> : (
        <>
          <p className="muted">{fmtDate(data.from, { day: "numeric", month: "short", year: "numeric" })} – {fmtDate(data.to, { day: "numeric", month: "short", year: "numeric" })}</p>
          <div className="stat-row">
            <div className="stat"><div className="v">{pct(data.summary.rate)}</div><div className="k">commitments kept ({data.summary.achieved} of {data.summary.expected})</div></div>
            <div className="stat"><div className="v">{data.trend === null ? "—" : <span className={data.trend >= 0 ? "trend-up" : "trend-down"}>{data.trend >= 0 ? "+" : ""}{Math.round(data.trend * 100)} pts</span>}</div><div className="k">vs previous {range}</div></div>
            <div className="stat"><div className="v">{Math.max(0, ...data.habits.map((h: any) => h.streak.best))}</div><div className="k">best streak (personal record)</div></div>
          </div>
          {data.days?.length > 0 && <div className="panel"><h2>Day by day</h2><Bars days={data.days} /></div>}
          {data.months && (
            <div className="panel"><h2>Month by month</h2>
              <div className="bars">{data.months.map((m: any) => <div key={m.month} className={`b ${m.rate === null ? "none" : ""}`} style={{ height: m.rate === null ? undefined : `${Math.max(2, m.rate * 100)}%` }} title={`${m.month}: ${pct(m.rate)}`} />)}</div>
              <div className="axis"><span>Jan</span><span>Dec</span></div></div>
          )}
          {data.categories.length > 0 && (
            <div className="panel"><h2>By life area</h2>
              {data.categories.map((c: any) => (
                <div key={c.name} style={{ marginBottom: 12 }}>
                  <div className="spread small"><span><span className="dot" style={{ background: c.color, marginRight: 8 }} />{c.name}</span><strong>{pct(c.rate)}</strong></div>
                  <Meter value={c.rate} label={`${c.name} consistency`} />
                </div>))}
            </div>
          )}
          <div className="panel"><h2>Habit consistency</h2>
            {data.habits.length === 0 ? <p className="muted">Nothing was due in this period yet.</p> : (
              <ul className="list">{data.habits.map((h: any) => (
                <li key={h.habitId} style={{ padding: "10px 0" }}>
                  <div className="spread"><Link to={`/habits/${h.habitId}`} style={{ fontWeight: 600, color: "inherit" }}>{h.name}</Link><span className="small"><strong>{pct(h.rate)}</strong> <span className="muted">{h.achieved}/{h.expected}{h.skipped ? ` · ${h.skipped} rest` : ""}{h.extra ? ` · +${h.extra} extra` : ""}</span></span></div>
                  <Meter value={h.rate} label={`${h.name} consistency`} />
                </li>))}</ul>
            )}
            <p className="hint" style={{ marginTop: 10 }}>Rates count only what was scheduled. Rest days are left out, never counted as done. Weekly-target habits are measured once each week ends.</p>
          </div>
          {premium && data.weekdayInsight && (
            <div className="panel"><h2>Insight</h2><p>You keep most commitments on <strong>{DAY_NAMES[data.weekdayInsight.strongest.weekday - 1]}</strong> ({pct(data.weekdayInsight.strongest.rate)}) and fewest on <strong>{DAY_NAMES[data.weekdayInsight.weakest.weekday - 1]}</strong> ({pct(data.weekdayInsight.weakest.rate)}). Consider a lighter plan for that day.</p></div>
          )}
          {!premium && <p className="small muted">Yearly reports, full history and habit insights are part of <Link to="/settings/billing">Premium</Link>.</p>}
        </>
      )}
      <Challenges />
      <div className="panel"><h2>Milestones</h2>
        {ach.data?.length ? <ul className="list">{ach.data.map((a: any, i: number) => (
          <li key={i} style={{ padding: "10px 0" }}><strong>{a.title}</strong>{a.habitName ? ` · ${a.habitName}` : ""}<div className="small muted">{a.description} {new Date(a.achievedAt).toLocaleDateString()}</div></li>))}</ul>
          : <p className="muted">Your first milestone comes with your first completed habit.</p>}
      </div>
    </>
  );
}

function Challenges() {
  const { data, reload } = useLoad(() => api.get("/challenges"));
  const habits = useLoad(() => api.get("/habits"));
  const [f, setF] = useState({ habitId: location.hash.replace("#challenge-", ""), targetCount: 7, windowDays: 10 });
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState(!!location.hash);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    const h = habits.data?.habits.find((x: any) => x.id === f.habitId);
    try { await api.post("/challenges", { ...f, title: `${h?.name}: ${f.targetCount} in ${f.windowDays} days` }); setOpen(false); reload(); } catch (x) { setErr(x); }
  };
  return (
    <div className="panel" id="challenges">
      <div className="spread"><h2>Personal challenges</h2><button className="btn ghost" onClick={() => setOpen(!open)}>{open ? "Close" : "New challenge"}</button></div>
      <p className="small muted">Optional. A private stretch goal for one habit — just you against yourself.</p>
      {open && (
        <form onSubmit={submit} style={{ marginBottom: 12 }}>
          <ErrorBox error={err} />
          <div className="field"><label htmlFor="ch">Habit</label><select id="ch" className="input" required value={f.habitId} onChange={(e) => setF({ ...f, habitId: e.target.value })}>
            <option value="">Choose a habit</option>{habits.data?.habits.filter((h: any) => h.status === "active").map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></div>
          <div className="row">
            <div className="field"><label htmlFor="tc">Times</label><input id="tc" type="number" className="input" min={1} max={365} value={f.targetCount} onChange={(e) => setF({ ...f, targetCount: +e.target.value })} /></div>
            <div className="field"><label htmlFor="wd">Within days</label><input id="wd" type="number" className="input" min={1} max={365} value={f.windowDays} onChange={(e) => setF({ ...f, windowDays: +e.target.value })} /></div>
          </div>
          <button className="btn">Start challenge</button>
        </form>
      )}
      {data?.length ? <ul className="list">{data.map((c: any) => (
        <li key={c.id} style={{ padding: "10px 0" }}>
          <div className="spread"><strong>{c.title}</strong><span className={`pill ${c.state === "completed" ? "lime" : ""}`}>{c.state === "completed" ? "Completed" : c.state === "ended" ? "Ended" : `${c.done}/${c.targetCount}`}</span></div>
          <Meter value={Math.min(1, c.done / c.targetCount)} label={c.title} />
          <div className="spread small muted"><span>Until {fmtDate(c.endDate, { day: "numeric", month: "short" })}</span><button className="btn ghost small" onClick={async () => { await api.del(`/challenges/${c.id}`); reload(); }}>Remove</button></div>
        </li>))}</ul> : !open && <p className="muted small">No challenges yet.</p>}
    </div>
  );
}
