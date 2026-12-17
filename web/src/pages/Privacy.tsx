import { Link } from "react-router-dom";
import { Logo } from "../components/Icons";

// Factual description of how this software handles data. The operator must review it with
// legal counsel and add their company identity and contact details before launch.
export function Privacy() {
  return (
    <div className="public">
      <header><Link to="/" style={{ textDecoration: "none" }}><Logo /></Link></header>
      <main style={{ maxWidth: 720, margin: "0 auto", padding: "0 18px 40px" }}>
        <h1>Privacy notice</h1>
        <p className="notice small">Draft describing how the OWNIT software handles data. The operator's legal name and contact address will be added before public launch.</p>
        <h2>What we store</h2>
        <ul>
          <li>Account: email, name, time zone, a salted password hash (Argon2id — we never store your password).</li>
          <li>Your habits, completions, goals, challenges and preferences.</li>
          <li>Journal entries and weekly reflections, encrypted at rest with AES-256-GCM.</li>
          <li>Subscription status from our payment provider (plan, status, renewal date). Card details are handled by the payment provider and never reach our servers.</li>
          <li>Product usage events containing only an event name and time (for example "habit completed") — never the content of what you wrote.</li>
          <li>If you enable reminders: your browser's push subscription address.</li>
          <li>If you turn on the AI coach: your conversation with the coach and the AI notes and reviews it writes for you, encrypted at rest.</li>
        </ul>
        <h2>The AI coach</h2>
        <p>The AI coach is off until you turn it on. When it's on, OWNIT sends Anthropic (the maker of the Claude AI model) what the coach needs to answer you: your name, the goals you wrote down, your habits, schedules, streaks and completion numbers, your goals, and the messages you write to the coach. <strong>Your journal entries and weekly reflections are never sent.</strong> Turning the coach off in Settings deletes your coach conversation and AI notes from OWNIT.</p>
        <h2>Who can see it</h2>
        <p>Only you (and, if you turn on the AI coach, the AI processing described below). There is no social feed or public profile. Our internal dashboard shows aggregate counts only and cannot display journal content, habit names or goals.</p>
        <h2>No ads, no data sales</h2>
        <p>OWNIT doesn't show advertising and doesn't sell or share your personal data for marketing.</p>
        <h2>Your controls</h2>
        <ul><li>Download all your data as JSON from Settings.</li><li>Delete your account from Settings — this permanently deletes everything and cancels any subscription.</li><li>Sign out of every device at once.</li></ul>
        <h2>Cookies</h2>
        <p>One strictly necessary cookie keeps you signed in. No tracking or advertising cookies.</p>
      </main>
    </div>
  );
}
