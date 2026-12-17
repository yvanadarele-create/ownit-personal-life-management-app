import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, pct, fmtDate, mondayOf, addDays } from "../lib/api";
import { useSession } from "../lib/session";
import { ErrorBox, Meter, useLoad } from "../components/Ui";
import { AiWeeklyReview } from "./Coach";

export function Review() {
  const { me } = useSession();
  const params = useParams();
  const nav = useNavigate();
  const thisMonday = mondayOf(me!.today);
  const week = params.week ?? addDays(thisMonday, -7);
  const { data, error } = useLoad(() => api.get(`/reviews/${week}`), [week]);
  const [f, setF] = useState({ wins: "", lessons: "", focus: "" });
  const [saved, setSaved] = useState(false), [err, setErr] = useState<unknown>(null);
  useEffect(() => { setF({ wins: data?.reflection?.wins ?? "", lessons: data?.reflection?.lessons ?? "", focus: data?.reflection?.focus ?? "" }); setSaved(false); }, [data]);
  const save = async () => { setErr(null); try { await api.put(`/reviews/${week}`, f); setSaved(true); } catch (e) { setErr(e); } };
  return (
    <>
      <h1>Weekly review</h1>
      <div className="spread" style={{ marginBottom: 12 }}>
        <button className="btn ghost" onClick={() => nav(`/review/${addDays(week, -7)}`)}>‹ Earlier</button>
        <strong>{fmtDate(week, { day: "numeric", month: "short" })} – {fmtDate(addDays(week, 6), { day: "numeric", month: "short" })}</strong>
        <button className="btn ghost" disabled={week >= thisMonday} onClick={() => nav(`/review/${addDays(week, 7)}`)}>Later ›</button>
      </div>
      {error ? <ErrorBox error={error} /> : !data ? <p className="muted">Loading…</p> : (
        <>
          {data.inProgress && <p className="notice">This week is still in progress — numbers will change until Sunday ends.</p>}
          <div className="stat-row">
            <div className="stat"><div className="v">{pct(data.summary.rate)}</div><div className="k">commitments kept</div></div>
            <div className="stat"><div className="v">{data.summary.totalCompletions}</div><div className="k">completions</div></div>
            {data.detail?.change != null && <div className="stat"><div className="v"><span className={data.detail.change >= 0 ? "trend-up" : "trend-down"}>{data.detail.change >= 0 ? "+" : ""}{Math.round(data.detail.change * 100)} pts</span></div><div className="k">vs the week before</div></div>}
          </div>
          <div className="panel"><h2>What you accomplished</h2>
            {data.consistent.length ? <ul>{data.consistent.map((h: any) => <li key={h.habitId}><strong>{h.name}</strong> — {h.achieved} of {h.expected}</li>)}</ul> : <p className="muted">No habit reached 80% this week. That's information, not a verdict.</p>}
          </div>
          {data.needsAttention.length > 0 && (
            <div className="panel"><h2>What slipped</h2>
              <ul>{data.needsAttention.map((h: any) => <li key={h.habitId}><strong>{h.name}</strong> — {h.achieved} of {h.expected}</li>)}</ul>
              <p className="small muted">Missed habits aren't failures. Ask what got in the way, and make next week's version easier to start.</p></div>
          )}
          {data.categories.length > 0 && <div className="panel"><h2>Life areas</h2>{data.categories.map((c: any) => (
            <div key={c.name} style={{ marginBottom: 10 }}><div className="spread small"><span>{c.name}</span><strong>{pct(c.rate)}</strong></div><Meter value={c.rate} label={c.name} /></div>))}</div>}
          {data.detail?.bestDay && <p className="muted">Your strongest day was {fmtDate(data.detail.bestDay.date, { weekday: "long" })} ({data.detail.bestDay.done}/{data.detail.bestDay.scheduled}).</p>}
          <AiWeeklyReview week={week} />
          <div className="panel"><h2>Next week</h2><ul>{data.suggestions.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul></div>
          <div className="panel"><h2>Your reflection</h2>
            <p className="small muted">Private and encrypted. Only you can read this.</p>
            <ErrorBox error={err} />
            <div className="field"><label htmlFor="w">What went well?</label><textarea id="w" className="input" maxLength={2000} value={f.wins} onChange={(e) => setF({ ...f, wins: e.target.value })} /></div>
            <div className="field"><label htmlFor="l">What got in the way?</label><textarea id="l" className="input" maxLength={2000} value={f.lessons} onChange={(e) => setF({ ...f, lessons: e.target.value })} /></div>
            <div className="field"><label htmlFor="fo">What will you focus on next week?</label><textarea id="fo" className="input" maxLength={1000} value={f.focus} onChange={(e) => setF({ ...f, focus: e.target.value })} /></div>
            <div className="row"><button className="btn" onClick={save}>Save reflection</button>{saved && <span className="trend-up" role="status">Saved</span>}</div>
          </div>
          {data.plan !== "premium" && <p className="small muted">Premium reviews add an AI-written review, week-over-week comparison, your strongest day and streak summaries. <Link to="/settings/billing">See Premium</Link></p>}
        </>
      )}
    </>
  );
}
