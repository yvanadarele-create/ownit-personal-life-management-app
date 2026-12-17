import { useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, fmtDate } from "../lib/api";
import { CrownRing, ErrorBox, Toast, useLoad } from "../components/Ui";
import { ICheck, IDots } from "../components/Icons";
import { DailyNote } from "./Coach";

interface Item {
  habitId: string; state: "done" | "skipped" | "pending"; flexible: boolean; weekDone?: number; weekTarget?: number;
  name: string; description: string | null; preferredTime: string | null; category: { name: string; color: string } | null;
  streak: { current: number; best: number; unit: "days" | "weeks" }; missedRecently: number;
}
interface Dash {
  greeting: string; name: string; today: string; reflection: string;
  progress: { done: number; total: number; skipped: number; percent: number | null };
  items: Item[]; metThisWeek: Item[]; pausedCount: number; hasHabits: boolean;
  week: { percent: number | null }; newAchievements: { code: string; title: string; description: string }[];
  weeklyReviewDue: string | null;
}

function HabitRow({ item, today, onChange }: { item: Item; today: string; onChange: (msg?: React.ReactNode) => void }) {
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const set = async (status: "done" | "skipped" | null) => {
    setBusy(true); setMenu(false);
    try {
      if (status === null) await api.del(`/habits/${item.habitId}/logs/${today}`);
      else {
        const r = await api.put(`/habits/${item.habitId}/logs/${today}`, { status });
        const a = r.achievements?.[0];
        onChange(a ? <><strong>{a.title}.</strong> {a.description}</> : undefined);
        return;
      }
      onChange();
    } catch (e: any) { onChange(e.message); } finally { setBusy(false); }
  };
  const s = item.streak;
  return (
    <li className={`habit-item ${item.state === "done" ? "is-done" : ""}`}>
      <button className={`check ${item.state}`} disabled={busy} aria-pressed={item.state === "done"}
        aria-label={item.state === "done" ? `Mark ${item.name} as not done` : `Mark ${item.name} as done`}
        onClick={() => set(item.state === "done" ? null : "done")}><ICheck /></button>
      <div className="body">
        <Link to={`/habits/${item.habitId}`} className="name" style={{ color: "inherit", textDecoration: "none" }}>{item.name}</Link>
        <div className="meta">
          {item.category && <span><span className="dot" style={{ background: item.category.color, marginRight: 6 }} />{item.category.name}</span>}
          {item.preferredTime && <span>{item.preferredTime}</span>}
          {item.flexible && <span>{item.weekDone} of {item.weekTarget} this week</span>}
          {s.current > 0 && <span>{s.current}-{s.unit === "days" ? "day" : "week"} streak</span>}
          {item.state === "skipped" && <span className="pill">Rest day</span>}
        </div>
      </div>
      <div style={{ position: "relative" }}>
        <button className="more" aria-label={`More options for ${item.name}`} aria-expanded={menu} onClick={() => setMenu(!menu)}><IDots /></button>
        {menu && (
          <div className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
            {item.state !== "skipped" && <button role="menuitem" onClick={() => set("skipped")}>Take a rest day</button>}
            {item.state !== "pending" && <button role="menuitem" onClick={() => set(null)}>Clear today</button>}
            <Link role="menuitem" to={`/habits/${item.habitId}`}>View history</Link>
            <Link role="menuitem" to={`/habits/${item.habitId}/edit`}>Edit habit</Link>
          </div>
        )}
      </div>
    </li>
  );
}

export function Today() {
  const { data, error, reload, setData } = useLoad(() => api.get<Dash>("/dashboard"));
  const [toast, setToast] = useState<React.ReactNode>(null);
  const shownAchievements = useRef(false);
  const clearToast = useCallback(() => setToast(null), []);
  const changed = async (msg?: React.ReactNode) => {
    if (msg) setToast(msg);
    const d = await api.get<Dash>("/dashboard").catch(() => null);
    if (d) { setData(d); if (!msg && d.newAchievements[0]) setToast(<><strong>{d.newAchievements[0].title}.</strong> {d.newAchievements[0].description}</>); }
  };
  if (error) return <><ErrorBox error={error} /><button className="btn" onClick={reload}>Try again</button></>;
  if (!data) return <p className="muted" aria-busy="true">Loading your day…</p>;
  if (!shownAchievements.current && data.newAchievements[0] && !toast) { shownAchievements.current = true; setTimeout(() => setToast(<><strong>{data.newAchievements[0].title}.</strong> {data.newAchievements[0].description}</>), 0); }

  const pending = data.items.filter((i) => i.state === "pending");
  const finished = data.items.filter((i) => i.state !== "pending");
  const comeback = pending.find((i) => i.missedRecently >= 2);
  const allDone = data.progress.total > 0 && data.progress.done === data.progress.total;
  return (
    <>
      <section className="today-hero" aria-labelledby="greet">
        <div>
          <h1 id="greet">{data.greeting}, {data.name}.</h1>
          <div className="date">{fmtDate(data.today)}</div>
          <blockquote>{allDone ? "Every commitment kept today. That's ownership." : data.reflection}</blockquote>
        </div>
        <CrownRing done={data.progress.done} total={data.progress.total} />
      </section>

      <DailyNote />

      {data.weeklyReviewDue && (
        <div className="notice spread"><span>Your weekly review is ready. Five minutes to look back and set next week's focus.</span>
          <Link className="btn secondary" to={`/review/${data.weeklyReviewDue}`}>Open review</Link></div>
      )}
      {comeback && (
        <div className="comeback">Missed "{comeback.name}" for a few days? That's fine — your progress is still here. Do it once today and you're back.</div>
      )}

      {!data.hasHabits ? (
        <div className="panel empty">
          <h2>What will you own first?</h2>
          <p className="muted" style={{ margin: "0 auto 16px" }}>Start with one small habit you can keep even on a hard day.</p>
          <Link className="btn" to="/habits/new">Add your first habit</Link>
        </div>
      ) : (
        <>
          <div className="panel">
            <div className="spread"><h2>{pending.length ? `Still to do · ${pending.length}` : "Today"}</h2><Link className="btn ghost" to="/habits/new">+ Add habit</Link></div>
            {data.items.length === 0 && <p className="muted">Nothing scheduled today. Enjoy it, or get ahead on a weekly habit below.</p>}
            {pending.length === 0 && data.items.length > 0 && <p className="muted">All done for today.</p>}
            <ul className="list">{pending.map((i) => <HabitRow key={i.habitId} item={i} today={data.today} onChange={changed} />)}</ul>
          </div>
          {finished.length > 0 && (
            <div className="panel">
              <h2>Completed · {data.progress.done}{data.progress.skipped ? ` (+${data.progress.skipped} rest)` : ""}</h2>
              <ul className="list">{finished.map((i) => <HabitRow key={i.habitId} item={i} today={data.today} onChange={changed} />)}</ul>
            </div>
          )}
          {data.metThisWeek.length > 0 && (
            <div className="panel">
              <h2>Weekly target already met</h2>
              <p className="small muted">Want to do extra? It counts toward your history, not against you.</p>
              <ul className="list">{data.metThisWeek.map((i) => <HabitRow key={i.habitId} item={i} today={data.today} onChange={changed} />)}</ul>
            </div>
          )}
          <p className="small muted">This week so far: {data.week.percent === null ? "nothing due yet" : `${data.week.percent}% of commitments kept`}. {data.pausedCount > 0 && `${data.pausedCount} paused habit${data.pausedCount > 1 ? "s" : ""}.`} <Link to="/progress">See progress</Link></p>
        </>
      )}
      {toast && <Toast onDone={clearToast}>{toast}</Toast>}
    </>
  );
}
