import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { useSession } from "../lib/session";
import { Logo, Crown } from "../components/Icons";
import { ErrorBox } from "../components/Ui";

type Sugg = Record<string, { name: string; schedule_type: "daily" | "weekly"; weekly_target?: number }[]>;
interface PickedHabit { name: string; category?: string; scheduleType: "daily" | "weekly"; weeklyTarget?: number }
const AREAS = ["Physical", "Mental", "Emotional", "Spiritual", "Academic & Professional", "Financial", "Personal"];
const MAX_HABITS = 3; // start small on purpose

export function Onboarding() {
  const { me, refresh } = useSession();
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const [sugg, setSugg] = useState<Sugg>({});
  const [mainGoals, setMainGoals] = useState("");
  const [goalTitle, setGoalTitle] = useState("");
  const [areas, setAreas] = useState<string[]>([]);
  const [habits, setHabits] = useState<PickedHabit[]>([]);
  const [custom, setCustom] = useState("");
  const [schedule, setSchedule] = useState<"morning" | "afternoon" | "evening" | "flexible">("flexible");
  const [reminderTime, setReminderTime] = useState("");
  const [timezone, setTimezone] = useState(me?.user.timezone ?? "UTC");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<Sugg>("/onboarding/suggestions").then(setSugg).catch(() => {}); }, []);

  const toggleHabit = (h: PickedHabit) => setHabits((cur) =>
    cur.some((x) => x.name === h.name) ? cur.filter((x) => x.name !== h.name) : cur.length >= MAX_HABITS ? cur : [...cur, h]);

  const finish = async (skipAll = false) => {
    setBusy(true); setError(null);
    try {
      await api.post("/onboarding", skipAll ? { timezone } : {
        mainGoals: mainGoals || undefined, focusAreas: areas, preferredSchedule: schedule,
        reminderTime: reminderTime || null, timezone, habits, goal: goalTitle ? { title: goalTitle } : undefined,
      });
      await refresh(); nav("/", { replace: true });
    } catch (e) { setError(e); setBusy(false); }
  };

  const steps = [
    // 0 — philosophy
    <div key="0">
      <Crown className="crown-big" />
      <h1>Hi {me?.user.display_name}. This is yours to own.</h1>
      <p>You can't control everything that happens to you. You can take responsibility for the decisions, habits and actions that shape your life.</p>
      <p className="muted">A few quick questions will set up your first day. Every question is optional, and you can change everything later.</p>
      <div className="row"><button className="btn" onClick={() => setStep(1)}>Let's begin</button><button className="btn ghost" onClick={() => finish(true)} disabled={busy}>Skip setup</button></div>
    </div>,
    // 1 — goals
    <div key="1">
      <h1>What do you want to own this season?</h1>
      <div className="field"><label htmlFor="mg">Your main personal goals</label>
        <textarea id="mg" className="input" maxLength={1000} placeholder="For example: get fit, finish my degree, save for a home, be more present with family." value={mainGoals} onChange={(e) => setMainGoals(e.target.value)} /></div>
      <div className="field"><label htmlFor="gt">One goal to track (optional)</label>
        <input id="gt" className="input" maxLength={120} placeholder="Improve my physical fitness" value={goalTitle} onChange={(e) => setGoalTitle(e.target.value)} />
        <span className="hint">The habits you pick next will be linked to it.</span></div>
    </div>,
    // 2 — areas
    <div key="2">
      <h1>Which areas of life matter most right now?</h1>
      <p className="muted">Pick any. These are starting points — rename them or create your own anytime.</p>
      <div className="chips">{AREAS.map((a) => (
        <button key={a} className="chip" aria-pressed={areas.includes(a)} onClick={() => setAreas((c) => (c.includes(a) ? c.filter((x) => x !== a) : [...c, a]))}>{a}</button>
      ))}</div>
    </div>,
    // 3 — habits
    <div key="3">
      <h1>Choose up to {MAX_HABITS} habits to start.</h1>
      <p className="muted">Fewer is stronger. You can add more once these feel natural. {habits.length}/{MAX_HABITS} chosen.</p>
      {(areas.length ? areas : AREAS.slice(0, 3)).map((a) => (
        <div key={a} style={{ marginBottom: 14 }}>
          <div className="label" style={{ marginBottom: 6 }}>{a}</div>
          <div className="chips">{(sugg[a] ?? []).map((s) => {
            const h: PickedHabit = { name: s.name, category: a, scheduleType: s.schedule_type, weeklyTarget: s.weekly_target };
            return <button key={s.name} className="chip" aria-pressed={habits.some((x) => x.name === s.name)} onClick={() => toggleHabit(h)}>
              {s.name}{s.schedule_type === "weekly" ? ` · ${s.weekly_target}×/week` : ""}</button>;
          })}</div>
        </div>
      ))}
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (custom.trim()) { toggleHabit({ name: custom.trim(), scheduleType: "daily", category: areas[0] }); setCustom(""); } }}>
        <input className="input" style={{ flex: 1 }} maxLength={80} placeholder="Or write your own habit" value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Your own habit" />
        <button className="btn secondary" disabled={habits.length >= MAX_HABITS}>Add</button>
      </form>
      {habits.some((h) => !Object.values(sugg).flat().some((s) => s.name === h.name)) && (
        <div className="chips" style={{ marginTop: 10 }}>{habits.filter((h) => !Object.values(sugg).flat().some((s) => s.name === h.name)).map((h) => (
          <button key={h.name} className="chip" aria-pressed onClick={() => toggleHabit(h)}>{h.name} ✕</button>))}</div>
      )}
    </div>,
    // 4 — schedule & reminders
    <div key="4">
      <h1>When do you do your best work?</h1>
      <div className="seg" role="group" aria-label="Preferred schedule" style={{ marginBottom: 18, flexWrap: "wrap" }}>
        {(["morning", "afternoon", "evening", "flexible"] as const).map((s) => <button key={s} aria-pressed={schedule === s} onClick={() => setSchedule(s)}>{s[0].toUpperCase() + s.slice(1)}</button>)}
      </div>
      <div className="field"><label htmlFor="rt">Daily reminder time (optional)</label>
        <input id="rt" type="time" className="input" style={{ maxWidth: 180 }} value={reminderTime} onChange={(e) => setReminderTime(e.target.value)} />
        <span className="hint">One gentle reminder per habit, only if it isn't done yet. Turn on notifications in Settings.</span></div>
      <div className="field"><label htmlFor="tz">Your time zone</label>
        <input id="tz" className="input" value={timezone} onChange={(e) => setTimezone(e.target.value)} /><span className="hint">Detected from your device. "Today" follows this time zone.</span></div>
    </div>,
  ];

  return (
    <div className="public">
      <header><Logo /></header>
      <main style={{ width: "min(640px, 100%)", margin: "0 auto", padding: "10px 18px 40px" }}>
        <div className="steps" aria-hidden="true">{steps.map((_, i) => <span key={i} className={i <= step ? "on" : ""} />)}</div>
        <ErrorBox error={error} />
        <div className="panel">{steps[step]}</div>
        {step > 0 && (
          <div className="spread">
            <button className="btn ghost" onClick={() => setStep(step - 1)}>Back</button>
            <div className="row">
              {step < steps.length - 1 && <button className="btn ghost" onClick={() => setStep(step + 1)}>Skip</button>}
              {step < steps.length - 1
                ? <button className="btn" onClick={() => setStep(step + 1)}>Continue</button>
                : <button className="btn" onClick={() => finish()} disabled={busy}>{busy ? "Setting up…" : "Open my dashboard"}</button>}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
