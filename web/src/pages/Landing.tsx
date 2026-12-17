import { Link } from "react-router-dom";
import { Logo, ICheck } from "../components/Icons";

const demo = [
  { name: "Morning run", meta: "3× a week · 2 of 3", done: true },
  { name: "Read 20 pages", meta: "Every day · 12-day streak", done: true },
  { name: "Log today's spending", meta: "Every day", done: false },
  { name: "Quiet time", meta: "Every day · 7-day streak", done: false },
];

export function Landing() {
  return (
    <div className="public">
      <header>
        <Logo />
        <div className="row"><Link className="btn ghost" to="/login">Sign in</Link><Link className="btn" to="/register">Start free</Link></div>
      </header>
      <main>
        <section className="hero">
          <div>
            <h1>Become the president of yourself.</h1>
            <p className="lede">You can't control everything that happens to you. You can own the decisions, habits and actions that shape your life. OWNIT shows you what you committed to today — and whether you kept your word.</p>
            <div className="row"><Link className="btn" to="/register">Start owning it — free</Link><Link className="btn ghost" to="/login">I have an account</Link></div>
          </div>
          <div className="hero-art" aria-label="Example of the OWNIT Today screen">
            <h2 style={{ color: "#fff" }}>Today</h2>
            <ul className="list" style={{ borderColor: "rgba(255,255,255,.15)" }}>
              {demo.map((d) => (
                <li key={d.name} className="habit-item" style={{ borderColor: "rgba(255,255,255,.12)" }}>
                  <span className={`check ${d.done ? "done" : ""}`} aria-hidden="true"><ICheck /></span>
                  <div className="body"><div className="name">{d.name}</div><div className="meta">{d.meta}</div></div>
                </li>
              ))}
            </ul>
            <div className="hero-coach" aria-label="Example of the OWNIT AI coach">
              <span className="coach-orb small" aria-hidden="true" />
              <p><strong>Your coach:</strong> 12 days of reading in a row — your longest yet. Spending slipped twice this week; try logging it right after dinner?</p>
            </div>
          </div>
        </section>
        <section className="areas" aria-label="What OWNIT covers">
          <div><h3>An AI coach that knows you</h3><p>Ask how you're doing, plan a routine, or say what's getting in the way. Your coach sees your real habits and streaks, adds habits for you, and writes your weekly review. It never reads your journal.</p></div>
          <div><h3>Every part of your life</h3><p>Body, mind, emotions, faith or spirit, study and work, money, and the personal things only you care about. Use our starting areas or name your own.</p></div>
          <div><h3>Honest progress</h3><p>Real completion rates, weekly reviews and streaks that reflect what you actually did. A missed day is a missed day — not the end of your progress.</p></div>
          <div><h3>Private by default</h3><p>Your journal is encrypted at rest and never shown to anyone else. Export or delete everything whenever you want. No ads.</p></div>
        </section>
      </main>
      <footer><div className="spread"><span>OWNIT — Own your habits. Own your life.</span><Link to="/privacy">Privacy</Link></div></footer>
    </div>
  );
}
