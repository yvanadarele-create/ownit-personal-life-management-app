import { useState, type FormEvent } from "react";
import { api, fmtDate } from "../lib/api";
import { ErrorBox, useLoad } from "../components/Ui";

const MOODS = [
  { v: 1, label: "Heavy" }, { v: 2, label: "Low" }, { v: 3, label: "Steady" }, { v: 4, label: "Good" }, { v: 5, label: "Great" },
];
const empty = { mood: null as number | null, thoughts: "", achievements: "", challenges: "", reflections: "" };

export function Journal() {
  const { data, error, reload } = useLoad(() => api.get("/journal?limit=50"));
  const [f, setF] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { editing ? await api.patch(`/journal/${editing}`, f) : await api.post("/journal", f); setF(empty); setEditing(null); reload(); }
    catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <>
      <h1>Journal</h1>
      <p className="muted">Private by default. Entries are encrypted at rest and never appear in any analytics or to anyone else.</p>
      <form className="panel" onSubmit={submit}>
        <h2>{editing ? "Edit entry" : "Today's entry"}</h2>
        <ErrorBox error={err} />
        <span className="label">How are you feeling?</span>
        <div className="chips" style={{ margin: "8px 0 14px" }} role="group" aria-label="Mood">{MOODS.map((m) => <button type="button" key={m.v} className="chip" aria-pressed={f.mood === m.v} onClick={() => setF({ ...f, mood: f.mood === m.v ? null : m.v })}>{m.label}</button>)}</div>
        <div className="field"><label htmlFor="t">Thoughts</label><textarea id="t" className="input" maxLength={10000} value={f.thoughts} onChange={(e) => setF({ ...f, thoughts: e.target.value })} /></div>
        <details open={!!(f.achievements || f.challenges || f.reflections)}>
          <summary className="label" style={{ cursor: "pointer", marginBottom: 10 }}>Wins, challenges and reflections</summary>
          <div className="field"><label htmlFor="a">What I achieved</label><textarea id="a" className="input" maxLength={4000} value={f.achievements} onChange={(e) => setF({ ...f, achievements: e.target.value })} /></div>
          <div className="field"><label htmlFor="c">What was hard</label><textarea id="c" className="input" maxLength={4000} value={f.challenges} onChange={(e) => setF({ ...f, challenges: e.target.value })} /></div>
          <div className="field"><label htmlFor="r">What I'm taking from today</label><textarea id="r" className="input" maxLength={4000} value={f.reflections} onChange={(e) => setF({ ...f, reflections: e.target.value })} /></div>
        </details>
        <div className="row"><button className="btn" disabled={busy}>{editing ? "Save changes" : "Save entry"}</button>{editing && <button type="button" className="btn ghost" onClick={() => { setEditing(null); setF(empty); }}>Cancel</button>}</div>
      </form>
      <ErrorBox error={error} />
      {data?.map((e: any) => (
        <article key={e.id} className="panel">
          <div className="spread"><h3 style={{ margin: 0 }}>{fmtDate(e.entryDate)}</h3>{e.mood && <span className="pill">{MOODS[e.mood - 1].label}</span>}</div>
          {e.thoughts && <p style={{ whiteSpace: "pre-wrap", marginTop: 10 }}>{e.thoughts}</p>}
          {e.achievements && <p style={{ whiteSpace: "pre-wrap" }}><strong>Achieved:</strong> {e.achievements}</p>}
          {e.challenges && <p style={{ whiteSpace: "pre-wrap" }}><strong>Hard:</strong> {e.challenges}</p>}
          {e.reflections && <p style={{ whiteSpace: "pre-wrap" }}><strong>Taking away:</strong> {e.reflections}</p>}
          <div className="row">
            <button className="btn ghost small" onClick={() => { setEditing(e.id); setF({ mood: e.mood, thoughts: e.thoughts, achievements: e.achievements, challenges: e.challenges, reflections: e.reflections }); window.scrollTo(0, 0); }}>Edit</button>
            <button className="btn ghost small" style={{ color: "var(--danger)" }} onClick={async () => { if (confirm("Delete this entry permanently?")) { await api.del(`/journal/${e.id}`); reload(); } }}>Delete</button>
          </div>
        </article>
      ))}
      {data?.length === 0 && <p className="muted">No entries yet. A sentence is enough.</p>}
    </>
  );
}
