import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, returnPath } from "../lib/api";
import { useSession } from "../lib/session";
import { Logo } from "../components/Icons";
import { ErrorBox } from "../components/Ui";

function AuthFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="public">
      <header><Link to="/" style={{ textDecoration: "none" }}><Logo /></Link></header>
      <main className="auth-card"><div className="panel"><h1>{title}</h1>{children}</div></main>
      <footer />
    </div>
  );
}

export function Login() {
  const { refresh } = useSession();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await api.post("/auth/login", { email, password }); await refresh(); nav(returnPath(loc.state?.from), { replace: true }); }
    catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <AuthFrame title="Welcome back">
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        <div className="field"><label htmlFor="email">Email</label><input id="email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="field"><label htmlFor="pw">Password</label><input id="pw" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        <button className="btn block" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <p className="small muted" style={{ marginTop: 16 }}>New to OWNIT? <Link to="/register">Create an account</Link></p>
    </AuthFrame>
  );
}

export function Register() {
  const { refresh } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ displayName: "", email: "", password: "" });
  const [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      await api.post("/auth/register", { ...f, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
      await refresh(); nav("/welcome", { replace: true });
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <AuthFrame title="Start owning it">
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        <div className="field"><label htmlFor="name">What should we call you?</label><input id="name" className="input" autoComplete="given-name" required maxLength={60} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} /></div>
        <div className="field"><label htmlFor="email">Email</label><input id="email" className="input" type="email" autoComplete="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        <div className="field"><label htmlFor="pw">Password</label><input id="pw" className="input" type="password" autoComplete="new-password" minLength={10} required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /><span className="hint">At least 10 characters. A short sentence works well.</span></div>
        <button className="btn block" disabled={busy}>{busy ? "Creating your account…" : "Create free account"}</button>
        <p className="hint" style={{ marginTop: 12 }}>By creating an account you agree to how we handle your data, described in our <Link to="/privacy">privacy notice</Link>.</p>
      </form>
      <p className="small muted">Already have an account? <Link to="/login">Sign in</Link></p>
    </AuthFrame>
  );
}
