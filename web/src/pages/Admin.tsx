import { api, money } from "../lib/api";
import { ErrorBox, useLoad } from "../components/Ui";

const rate = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

export function Admin() {
  const { data, error, reload } = useLoad(() => api.get("/admin/metrics"));
  if (error) return <ErrorBox error={error} />;
  if (!data) return <p className="muted">Loading…</p>;
  const { users: u, subscriptions: s, retention: r } = data;
  const maxDau = Math.max(1, ...data.dailyActive.map((d: any) => d.users));
  return (
    <>
      <div className="spread"><h1>Founder dashboard</h1><button className="btn ghost" onClick={reload}>Refresh</button></div>
      <p className="small muted">Aggregates only. No journal content, habit names or personal records are available here by design. Generated {new Date(data.generatedAt).toLocaleString()}.</p>
      <h2>Users</h2>
      <div className="stat-row">
        <div className="stat"><div className="v">{u.total}</div><div className="k">registered (+{u.new7} this week, +{u.new30} in 30d)</div></div>
        <div className="stat"><div className="v">{u.dau}</div><div className="k">daily active</div></div>
        <div className="stat"><div className="v">{u.wau}</div><div className="k">weekly active</div></div>
        <div className="stat"><div className="v">{u.mau}</div><div className="k">monthly active</div></div>
        <div className="stat"><div className="v">{rate(u.onboarded, u.total)}</div><div className="k">finished onboarding</div></div>
      </div>
      {data.dailyActive.length > 0 && <div className="panel"><h3>Daily active users, last 30 days</h3>
        <div className="bars">{data.dailyActive.map((d: any) => <div key={d.day} className="b partial" style={{ height: `${(d.users / maxDau) * 100}%` }} title={`${d.day}: ${d.users}`} />)}</div></div>}
      <h2>Subscriptions</h2>
      <div className="stat-row">
        <div className="stat"><div className="v">{s.premium}</div><div className="k">Premium ({rate(s.premium, u.total)})</div></div>
        <div className="stat"><div className="v">{s.free}</div><div className="k">Free</div></div>
        <div className="stat"><div className="v">{s.in_trial}</div><div className="k">in trial now</div></div>
        <div className="stat"><div className="v">{rate(s.trials_converted, s.trials_started)}</div><div className="k">trial conversion ({s.trials_converted}/{s.trials_started})</div></div>
        <div className="stat"><div className="v">{s.cancellations30}</div><div className="k">cancellations, 30d ({s.pending_cancellations} pending)</div></div>
        <div className="stat"><div className="v">{s.past_due}</div><div className="k">payment issues now ({data.paymentFailures30} failures in 30d)</div></div>
      </div>
      <h2>Revenue</h2>
      <div className="stat-row">
        <div className="stat"><div className="v">{money(s.mrr_minor, s.currency)}</div><div className="k">estimated MRR (list prices)</div></div>
        {data.revenue.map((x: any) => <div className="stat" key={x.currency + x.provider}><div className="v">{money(x.last30_minor, x.currency)}</div><div className="k">collected 30d via {x.provider} ({money(x.all_time_minor, x.currency)} all time)</div></div>)}
      </div>
      {data.revenue.length === 0 && <p className="muted small">No payments recorded yet. Payment providers configured: {data.config.providers.join(", ") || "none"}.</p>}
      <h2>Retention</h2>
      <div className="stat-row">
        <div className="stat"><div className="v">{rate(r.w1_retained, r.w1_cohort)}</div><div className="k">week-1 retention ({r.w1_cohort} signups 7–14d ago)</div></div>
        <div className="stat"><div className="v">{rate(r.d30_retained, r.d30_cohort)}</div><div className="k">day-30 retention ({r.d30_cohort} signups 30–60d ago)</div></div>
      </div>
      <div className="panel"><h2>Feature usage, 30 days</h2>
        <ul className="list">{data.usage.map((e: any) => <li key={e.event} className="spread" style={{ padding: "8px 0" }}><span>{e.event.replace(/_/g, " ")}</span><span className="small">{e.n} events · {e.users} users</span></li>)}</ul></div>
      <div className="panel"><h2>Application errors</h2>
        <p className="small">{data.errors.last24h} in the last 24h · {data.errors.last7d} in 7 days</p>
        <ul className="list">{data.recentErrors.map((e: any, i: number) => <li key={i} style={{ padding: "8px 0" }} className="small"><strong>{e.status}</strong> {e.route} — {e.message} <span className="muted">{new Date(e.created_at).toLocaleString()}</span></li>)}</ul></div>
    </>
  );
}
