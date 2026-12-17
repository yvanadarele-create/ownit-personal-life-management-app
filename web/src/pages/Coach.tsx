import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";
import { ErrorBox, useLoad } from "../components/Ui";

interface Msg { id?: string; role: "user" | "assistant"; text: string; pending?: boolean; actions?: { type: string; name: string }[] }
interface Usage { plan: "free" | "premium"; used: number; limit: number; period: "day" | "month" }
interface CoachState { messages: Msg[]; usage: Usage; available: boolean; enabled: boolean }

const STARTERS = [
  "How am I doing this week?",
  "Help me build a morning routine",
  "Which habit should I focus on?",
  "I keep missing my habits. What should I change?",
];

export function Coach() {
  const { refresh } = useSession();
  const { data, error, reload, setData } = useLoad(() => api.get<CoachState>("/ai/coach"));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [data?.messages.length]);

  if (error) return <><h1>Coach</h1><ErrorBox error={error} /><button className="btn" onClick={reload}>Try again</button></>;
  if (!data) return <p className="muted" aria-busy="true">Waking your coach…</p>;

  if (!data.available) return (
    <><h1>Coach</h1><div className="panel"><p>Your AI coach isn't switched on yet. Everything else in OWNIT works as usual.</p></div></>
  );

  if (!data.enabled) return (
    <>
      <h1>Meet your coach</h1>
      <div className="panel coach-intro">
        <div className="coach-orb" aria-hidden="true" />
        <p>Your OWNIT coach is an AI that knows your habits, streaks and goals. Ask it how you're doing, plan a routine,
          or tell it what's getting in the way. It can add habits and goals for you when you ask.</p>
        <h3>What your coach can see</h3>
        <ul className="small">
          <li>Your name, main goals, habits, schedules, streaks and completion numbers, your goals, and what you write to it.</li>
          <li><strong>Never your journal</strong> or your weekly reflections.</li>
        </ul>
        <p className="small muted">The coach runs on Claude, an AI model made by Anthropic, which processes these messages to answer you. You can switch it off in Settings at any time; that also deletes your coach history.</p>
        <ErrorBox error={err} />
        <button className="btn" disabled={busy} onClick={async () => {
          setBusy(true); setErr(null);
          try { await api.post("/ai/consent", { enabled: true }); await refresh(); reload(); } catch (e) { setErr(e); } finally { setBusy(false); }
        }}>Turn on my coach</button>
      </div>
    </>
  );

  const left = Math.max(0, data.usage.limit - data.usage.used);
  const send = async (message: string) => {
    if (!message.trim() || busy) return;
    setErr(null); setBusy(true); setText("");
    setData({ ...data, messages: [...data.messages, { role: "user", text: message }, { role: "assistant", text: "", pending: true }] });
    try {
      const r = await api.post<{ reply: string; actions: Msg["actions"]; usage: Usage }>("/ai/coach", { message });
      setData({ ...data, usage: r.usage, messages: [...data.messages, { role: "user", text: message }, { role: "assistant", text: r.reply, actions: r.actions }] });
    } catch (e) {
      setData({ ...data, messages: data.messages });
      setText(message);
      setErr(e);
    } finally { setBusy(false); }
  };
  const onSubmit = (e: FormEvent) => { e.preventDefault(); send(text); };
  const limitHit = err instanceof ApiError && err.code === "ai_limit";

  return (
    <>
      <div className="spread"><h1>Coach</h1>
        <span className="small muted" aria-live="polite">{data.usage.plan === "premium" ? `${left} messages left today` : `${left} of ${data.usage.limit} free messages left this month`}</span>
      </div>
      <div className="panel coach">
        <div className="coach-log" role="log" aria-live="polite" aria-label="Conversation with your coach">
          {data.messages.length === 0 && (
            <div className="coach-empty">
              <div className="coach-orb" aria-hidden="true" />
              <p>Hi! I can see your habits and progress. What do you want to work on?</p>
            </div>
          )}
          {data.messages.map((m, i) => (
            <div key={m.id ?? i} className={`bubble ${m.role}`}>
              {m.pending ? <span className="typing" aria-label="Coach is thinking"><i /><i /><i /></span> : m.text}
              {m.actions?.map((a, j) => (
                <div key={j} className="bubble-action">{a.type === "habit_created" ? "Added habit" : "Added goal"}: <strong>{a.name}</strong> · <Link to={a.type === "habit_created" ? "/habits" : "/goals"}>View</Link></div>
              ))}
            </div>
          ))}
          <div ref={endRef} />
        </div>
        {data.messages.length === 0 && (
          <div className="row coach-starters">{STARTERS.map((s) => <button key={s} className="chip" disabled={busy || left === 0} onClick={() => send(s)}>{s}</button>)}</div>
        )}
        {limitHit && data.usage.plan === "free"
          ? <div className="notice spread"><span>{(err as Error).message}</span><Link className="btn" to="/settings/billing">See Premium</Link></div>
          : <ErrorBox error={err} />}
        {left === 0 && data.usage.plan === "free" && !limitHit && (
          <div className="notice spread"><span>You've used this month's free coach messages.</span><Link className="btn" to="/settings/billing">Unlock your coach</Link></div>
        )}
        <form className="coach-input" onSubmit={onSubmit}>
          <label htmlFor="coach-msg" className="sr-only">Message your coach</label>
          <textarea id="coach-msg" className="input" rows={1} maxLength={2000} placeholder="Ask your coach…" value={text} disabled={left === 0}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }} />
          <button className="btn" disabled={busy || !text.trim() || left === 0}>{busy ? "…" : "Send"}</button>
        </form>
        <p className="small muted" style={{ marginTop: 8 }}>AI can make mistakes. Your coach never sees your journal.</p>
      </div>
    </>
  );
}

/** Today's personal AI note (Premium). Free users see what they're missing. */
export function DailyNote() {
  const { me } = useSession();
  const [note, setNote] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const premium = me?.entitlement.plan === "premium";
  const enabled = me?.user.preferences?.aiEnabled === true;
  useEffect(() => {
    if (!premium || !enabled) return;
    let live = true;
    setState("loading");
    api.get<{ text: string }>("/ai/daily").then((r) => { if (live) { setNote(r.text); setState("idle"); } }).catch(() => live && setState("error"));
    return () => { live = false; };
  }, [premium, enabled]);
  if (!premium) return (
    <div className="ai-card locked">
      <div className="coach-orb small" aria-hidden="true" />
      <div><strong>Your coach has a note for you today.</strong> <span className="muted">Premium members get a personal AI note every morning, based on their own progress.</span></div>
      <Link className="btn secondary" to="/coach">Try the coach</Link>
    </div>
  );
  if (!enabled) return (
    <div className="ai-card">
      <div className="coach-orb small" aria-hidden="true" />
      <div><strong>Turn on your AI coach</strong> <span className="muted">to get a personal note here every day.</span></div>
      <Link className="btn secondary" to="/coach">Turn on</Link>
    </div>
  );
  if (state === "error") return null;
  return (
    <div className="ai-card" aria-busy={state === "loading"}>
      <div className="coach-orb small" aria-hidden="true" />
      <div>{state === "loading" ? <span className="muted">Your coach is writing today's note…</span> : <>{note} <Link to="/coach">Talk to your coach</Link></>}</div>
    </div>
  );
}

/** AI-written review of a week (Premium). */
export function AiWeeklyReview({ week }: { week: string }) {
  const { me } = useSession();
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => { setText(null); setErr(null); }, [week]);
  const premium = me?.entitlement.plan === "premium";
  const enabled = me?.user.preferences?.aiEnabled === true;
  const run = async (refresh = false) => {
    setBusy(true); setErr(null);
    try { setText((await api.post<{ text: string }>("/ai/weekly-review", { weekStart: week, refresh })).text); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="panel ai-review">
      <div className="spread"><h2>Your coach's review</h2>{text && <button className="btn ghost small" disabled={busy} onClick={() => run(true)}>Rewrite</button>}</div>
      {!premium ? <p className="muted">Premium members get an AI-written review of every week, with three concrete ideas for the next one. <Link to="/settings/billing">See Premium</Link></p>
        : !enabled ? <p className="muted">Turn on your <Link to="/coach">AI coach</Link> to get a written review of each week.</p>
        : text ? <div className="ai-text">{text}</div>
        : <button className="btn" disabled={busy} onClick={() => run()}>{busy ? "Your coach is writing…" : "Write my weekly review"}</button>}
      <ErrorBox error={err} />
    </div>
  );
}
