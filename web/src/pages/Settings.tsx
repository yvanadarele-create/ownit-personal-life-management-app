import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, money } from "../lib/api";
import { useSession } from "../lib/session";
import { ErrorBox, useLoad } from "../components/Ui";

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

function Billing() {
  const { me, refresh } = useSession();
  const { data, error, reload } = useLoad(() => Promise.all([api.get("/billing/pricing"), api.get("/billing/status")]));
  const [err, setErr] = useState<unknown>(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const checkout = new URLSearchParams(location.search).get("checkout");
  useEffect(() => {
    // Returning from checkout: payment is confirmed by the provider's webhook, so poll briefly for it.
    if (checkout !== "success") return;
    let n = 0;
    const t = setInterval(async () => { n++; await refresh(); reload(); if (n > 10) clearInterval(t); }, 3000);
    return () => clearInterval(t);
  }, [checkout]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <p className="muted">Loading plan…</p>;
  const [pricing, status] = data;
  const ent = status.entitlement;
  const run = async (fn: () => Promise<any>) => {
    setBusy(true); setErr(null); setMsg("");
    try { const r = await fn(); if (r?.url) { location.href = r.url; return; } await refresh(); reload(); return r; } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const providers: string[] = pricing.providers;
  const plans = Object.entries(pricing.plans) as [string, { label: string; amountMinor: number; interval: string }][];
  const monthly = pricing.plans.premium_monthly?.amountMinor, annual = pricing.plans.premium_annual?.amountMinor;
  return (
    <div className="panel" id="billing">
      <h2>Your plan</h2>
      <ErrorBox error={err} />
      {msg && <div className="success">{msg}</div>}
      {checkout === "success" && ent.plan !== "premium" && <div className="notice">Payment received by the provider — waiting for confirmation. This usually takes a few seconds.</div>}
      {checkout === "cancelled" && <div className="notice">Checkout cancelled. You haven't been charged.</div>}
      {ent.plan === "premium" ? (
        <>
          <p><strong>OWNIT Premium</strong>{ent.status === "trialing" && ent.trialEndsAt && <> — free trial until {new Date(ent.trialEndsAt).toLocaleDateString()}. You won't be charged if you cancel before then.</>}</p>
          {ent.status === "past_due" && <div className="notice">Your last payment didn't go through. Update your payment method to keep Premium.</div>}
          {ent.currentPeriodEnd && <p className="small muted">{ent.cancelAtPeriodEnd ? "Ends" : "Renews"} on {new Date(ent.currentPeriodEnd).toLocaleDateString()} via {ent.provider}.</p>}
          <div className="row">
            {ent.provider === "stripe" && <button className="btn secondary" disabled={busy} onClick={() => run(() => api.post("/billing/portal"))}>Manage payment & invoices</button>}
            {!ent.cancelAtPeriodEnd && <button className="btn ghost" disabled={busy} onClick={() => confirm("Cancel Premium? You keep it until the end of the paid period, and all your data stays.") && run(async () => { await api.post("/billing/cancel"); setMsg("Cancelled. Premium stays active until the end of your current period."); })}>Cancel subscription</button>}
          </div>
        </>
      ) : (
        <>
          <p>You're on the <strong>free plan</strong>: daily tracking, up to {me?.entitlement.limits.maxActiveHabits} active habits, {me?.entitlement.limits.maxActiveGoals} goal, the last {me?.entitlement.limits.historyDays} days of progress, reminders, your private journal and a few AI coach messages each month. Free forever.</p>
          <h3>Premium unlocks</h3>
          <ul className="premium-list">
            <li><strong>Your AI coach, every day.</strong> It knows your habits and streaks, plans routines with you and adds habits and goals for you.</li>
            <li><strong>A personal AI note each morning</strong> and an <strong>AI-written review of every week</strong>, with ideas for the next one.</li>
            <li><strong>Unlimited habits and goals.</strong></li>
            <li><strong>Your full history</strong>, monthly and yearly reports, weekday insights and streak summaries.</li>
            <li>Extra colour themes.</li>
          </ul>
          <div className="price-grid" style={{ margin: "14px 0" }}>
            {plans.map(([code, p]) => (
              <div key={code} className={`price ${code === "premium_annual" ? "featured" : ""}`}>
                <div className="label">{p.label}</div>
                <div className="amt">{money(p.amountMinor, pricing.currency)}<span className="small muted"> / {p.interval}</span></div>
                {code === "premium_annual" && monthly && annual && <div className="small muted">Saves {Math.round((1 - annual / (monthly * 12)) * 100)}% vs monthly</div>}
                <div className="row" style={{ marginTop: 10 }}>
                  {providers.includes("stripe") && <button className="btn" disabled={busy} onClick={() => run(() => api.post("/billing/checkout", { provider: "stripe", plan: code }))}>{status.trialAvailable ? `Start ${pricing.trialDays}-day free trial` : "Upgrade"}</button>}
                  {providers.includes("paystack") && <button className="btn secondary" disabled={busy} onClick={() => run(() => api.post("/billing/checkout", { provider: "paystack", plan: code }))}>
                    {(() => { const pp = pricing.providerPrices?.paystack?.[code]; return pp && (pp.currency !== pricing.currency || pp.amountMinor !== p.amountMinor) ? `Pay ${money(pp.amountMinor, pp.currency)} with Paystack` : "Pay with Paystack"; })()}</button>}
                </div>
              </div>
            ))}
          </div>
          {providers.length === 0
            ? <p className="notice">Premium isn't open for purchase yet. Everything on the free plan works fully in the meantime.</p>
            : <p className="hint">{status.trialAvailable && providers.includes("stripe") ? `Trial: ${pricing.trialDays} days free, then the price shown unless you cancel — you can cancel anytime in Settings. ` : ""}Payments are handled by the provider; OWNIT never sees or stores your card details.</p>}
          {providers.length > 0 && <button className="btn ghost small" disabled={busy} onClick={() => run(async () => { const r = await api.post("/billing/restore"); setMsg(r.restored ? "Subscription restored." : "We couldn't find a subscription for this account."); })}>Restore purchase</button>}
        </>
      )}
    </div>
  );
}

function Notifications() {
  const { me, refresh } = useSession();
  const { data, reload } = useLoad(() => api.get("/notifications/config"));
  const prefs = me?.user.preferences ?? {};
  const [err, setErr] = useState<unknown>(null), [msg, setMsg] = useState("");
  const supported = "serviceWorker" in navigator && "PushManager" in window;
  const enable = async () => {
    setErr(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setMsg("Notifications are blocked in your browser settings."); return; }
      const reg = await navigator.serviceWorker.register("/sw.js");
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(data.vapidPublicKey) });
      await api.post("/notifications/subscriptions", sub.toJSON());
      setMsg("Reminders are on for this device."); reload();
    } catch (e) { setErr(e); }
  };
  const save = async (p: object) => { try { await api.patch("/me", { preferences: p }); await refresh(); } catch (e) { setErr(e); } };
  return (
    <div className="panel">
      <h2>Reminders</h2>
      <ErrorBox error={err} />{msg && <div className="success">{msg}</div>}
      <label className="row" style={{ marginBottom: 12 }}><input type="checkbox" checked={prefs.remindersEnabled !== false} onChange={(e) => save({ remindersEnabled: e.target.checked })} /> Send habit reminders</label>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="field"><label htmlFor="qs">Quiet hours from</label><input id="qs" type="time" className="input" value={prefs.quietHoursStart ?? ""} onChange={(e) => save({ quietHoursStart: e.target.value || null })} /></div>
        <div className="field"><label htmlFor="qe">until</label><input id="qe" type="time" className="input" value={prefs.quietHoursEnd ?? ""} onChange={(e) => save({ quietHoursEnd: e.target.value || null })} /></div>
        <div className="field"><label htmlFor="mx">Max per day</label><select id="mx" className="input" value={prefs.maxRemindersPerDay ?? 5} onChange={(e) => save({ maxRemindersPerDay: +e.target.value })}>{[1, 2, 3, 5, 8].map((n) => <option key={n}>{n}</option>)}</select></div>
      </div>
      <p className="small muted">Reminders only arrive for habits you've set a reminder on, only if they aren't done yet, once a day each. Set times on each habit.</p>
      {!data ? null : !data.pushAvailable ? <p className="notice small">Push notifications aren't enabled on this server yet. Your reminder settings are saved and will apply once they are.</p>
        : !supported ? <p className="small muted">This browser doesn't support push notifications. On iPhone, add OWNIT to your Home Screen first.</p>
        : <div className="row"><button className="btn secondary" onClick={enable}>Turn on for this device</button><span className="small muted">{data.devices} device{data.devices === 1 ? "" : "s"} connected</span>
            {data.devices > 0 && <button className="btn ghost small" onClick={async () => { await api.del("/notifications/subscriptions"); reload(); }}>Turn off on all devices</button>}</div>}
    </div>
  );
}

export function Settings() {
  const { me, refresh } = useSession();
  const nav = useNavigate();
  const [p, setP] = useState({ displayName: me!.user.display_name, timezone: me!.user.timezone, mainGoals: me!.user.main_goals ?? "" });
  const [pw, setPw] = useState({ currentPassword: "", newPassword: "" });
  const [del, setDel] = useState({ password: "", confirm: "" });
  const [err, setErr] = useState<unknown>(null), [msg, setMsg] = useState("");
  const premium = me?.entitlement.plan === "premium";
  useEffect(() => {
    // After the shell's scroll-to-top on navigation: jump to #themes (from the payment page) or /settings/billing.
    const id = location.hash === "#themes" ? "themes" : location.pathname.endsWith("/billing") ? "billing" : null;
    if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));
  }, []);
  const go = async (fn: () => Promise<unknown>, ok: string) => { setErr(null); setMsg(""); try { await fn(); setMsg(ok); await refresh(); } catch (e) { setErr(e); } };
  const saveProfile = (e: FormEvent) => { e.preventDefault(); go(() => api.patch("/me", { ...p, mainGoals: p.mainGoals || null }), "Profile saved."); };
  return (
    <>
      <h1>Settings</h1>
      <ErrorBox error={err} />{msg && <div className="success" role="status">{msg}</div>}
      <Billing />
      <form className="panel" onSubmit={saveProfile}>
        <h2>Profile</h2>
        <div className="field"><label htmlFor="dn">Name</label><input id="dn" className="input" required maxLength={60} value={p.displayName} onChange={(e) => setP({ ...p, displayName: e.target.value })} /></div>
        <div className="field"><label htmlFor="tz">Time zone</label><input id="tz" className="input" value={p.timezone} onChange={(e) => setP({ ...p, timezone: e.target.value })} />
          <span className="hint">Your day starts at midnight here. This device says: {Intl.DateTimeFormat().resolvedOptions().timeZone} <button type="button" className="btn ghost small" onClick={() => setP({ ...p, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })}>Use this</button></span></div>
        <div className="field"><label htmlFor="mg">What you're working toward</label><textarea id="mg" className="input" maxLength={1000} value={p.mainGoals} onChange={(e) => setP({ ...p, mainGoals: e.target.value })} /></div>
        <button className="btn">Save profile</button>
      </form>
      <div className="panel" id="themes"><h2>Colour themes</h2>
        <div className="chips">{(["royal", "midnight", "forest", "sunrise"] as const).map((t) => (
          <button key={t} className="chip" aria-pressed={(me?.user.preferences?.theme ?? "royal") === t} disabled={!premium && t !== "royal"}
            onClick={() => go(() => api.patch("/me", { preferences: { theme: t } }), "Theme updated.")}>{t[0].toUpperCase() + t.slice(1)}</button>))}</div>
        {!premium && <p className="small muted" style={{ marginTop: 8 }}>Extra colour themes come with Premium.</p>}
      </div>
      <AiSettings />
      <Notifications />
      <form className="panel" onSubmit={(e) => { e.preventDefault(); go(async () => { await api.post("/auth/change-password", pw); setPw({ currentPassword: "", newPassword: "" }); }, "Password changed. Other devices were signed out."); }}>
        <h2>Password</h2>
        <div className="field"><label htmlFor="cp">Current password</label><input id="cp" type="password" className="input" autoComplete="current-password" required value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></div>
        <div className="field"><label htmlFor="np">New password</label><input id="np" type="password" className="input" autoComplete="new-password" minLength={10} required value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></div>
        <button className="btn secondary">Change password</button>
      </form>
      <div className="panel"><h2>Privacy & your data</h2>
        <p className="small">Your habits, goals and journal are visible only to you. If you turn on the AI coach, your habit data and coach messages are processed by Anthropic's Claude to answer you; your journal never is. Journal entries and weekly reflections are encrypted at rest. OWNIT shows no ads and doesn't sell data. <Link to="/privacy">Read the privacy notice</Link>.</p>
        <div className="row"><a className="btn secondary" href="/api/account/export" download>Download all my data</a>
          <button className="btn ghost" onClick={async () => { await api.post("/auth/logout-all"); await refresh(); nav("/"); }}>Sign out everywhere</button>
          <button className="btn ghost" onClick={async () => { await api.post("/auth/logout"); await refresh(); nav("/"); }}>Sign out</button></div>
      </div>
      <form className="panel" onSubmit={(e) => { e.preventDefault(); if (confirm("Permanently delete your account and everything in it?")) go(async () => { await api.del("/account", del); await refresh(); nav("/"); }, "Account deleted."); }}>
        <h2>Delete account</h2>
        <p className="small">This permanently deletes your account, habits, history, goals and journal, and cancels any subscription immediately. It can't be undone — consider downloading your data first.</p>
        <div className="field"><label htmlFor="dp">Password</label><input id="dp" type="password" className="input" autoComplete="current-password" required value={del.password} onChange={(e) => setDel({ ...del, password: e.target.value })} /></div>
        <div className="field"><label htmlFor="dc">Type DELETE to confirm</label><input id="dc" className="input" required value={del.confirm} onChange={(e) => setDel({ ...del, confirm: e.target.value })} /></div>
        <button className="btn danger" disabled={del.confirm !== "DELETE"}>Delete my account</button>
      </form>
    </>
  );
}

function AiSettings() {
  const { me, refresh } = useSession();
  const on = me?.user.preferences?.aiEnabled === true;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const toggle = async () => {
    if (on && !confirm("Turn off the AI coach? This also deletes your coach conversation and AI notes.")) return;
    setBusy(true); setErr(null);
    try { await api.post("/ai/consent", { enabled: !on }); await refresh(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="panel" id="ai"><h2>AI coach</h2>
      <p className="small">{on
        ? "On. Your coach can read your habits, streaks, goals and what you write to it — never your journal."
        : "Off. Turn it on to chat with your coach and get AI notes and weekly reviews."}</p>
      <ErrorBox error={err} />
      <div className="row"><button className={on ? "btn ghost" : "btn"} disabled={busy} onClick={toggle}>{on ? "Turn off AI coach" : "Turn on AI coach"}</button>
        {on && <Link className="btn secondary" to="/coach">Open coach</Link>}</div>
    </div>
  );
}
