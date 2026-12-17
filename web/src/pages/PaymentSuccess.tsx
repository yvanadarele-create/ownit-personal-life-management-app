import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { api, ApiError, money } from "../lib/api";
import { useSession } from "../lib/session";

/**
 * One confirmation page for both plans. Nothing here is trusted from the URL: the reference is
 * sent to the server, which confirms it with Paystack before anything is shown as paid.
 */
type Payment = {
  reference: string; productName: string; planCode: string | null; planLabel: string | null; interval: "month" | "year" | null;
  amountMinor: number | null; currency: string | null; paidAt: string | null; nextBillingDate: string | null; savingsPct: number | null;
};
type VerifyResult = { status: "success" | "pending" | "failed" | "abandoned" | "rejected"; alreadyProcessed: boolean; reason?: string; payment: Payment };
type View =
  | { kind: "verifying" }
  | { kind: "result"; r: VerifyResult }
  | { kind: "invalid"; message: string }
  | { kind: "network"; message: string };

const PENDING_RETRY_DELAYS = [3000, 5000, 8000, 13000, 21000];
const REF_RE = /^[A-Za-z0-9._\-=]{6,100}$/;

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export function PaymentSuccess() {
  const { refresh } = useSession();
  const params = new URLSearchParams(useLocation().search);
  const reference = (params.get("reference") ?? params.get("trxref") ?? "").trim();
  const [view, setView] = useState<View>(() => (REF_RE.test(reference) ? { kind: "verifying" } : { kind: "invalid", message: "This page needs a payment reference from Paystack." }));
  const [checking, setChecking] = useState(false);
  const attempt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);

  const check = useCallback(async () => {
    if (!REF_RE.test(reference)) return;
    window.clearTimeout(timer.current);
    setChecking(true);
    try {
      const r = await api.post<VerifyResult>("/billing/paystack/verify", { reference });
      setView({ kind: "result", r });
      if (r.status === "success") await refresh(); // unlock themes immediately
      if (r.status === "pending" && attempt.current < PENDING_RETRY_DELAYS.length)
        timer.current = window.setTimeout(() => { attempt.current++; check(); }, PENDING_RETRY_DELAYS[attempt.current]);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, "Something went wrong.");
      if (err.code === "invalid_reference" || err.status === 400 || err.status === 404) setView({ kind: "invalid", message: err.message });
      else setView({ kind: "network", message: err.status === 0 ? "We couldn't reach OWNIT. Check your internet connection." : err.message });
    } finally { setChecking(false); }
  }, [reference, refresh]);

  useEffect(() => { check(); return () => window.clearTimeout(timer.current); }, [check]);
  useEffect(() => { heading.current?.focus(); }, [view.kind, view.kind === "result" ? view.r.status : null]);
  const retry = () => { attempt.current = 0; setView({ kind: "verifying" }); check(); };

  return (
    <div className="pay">
      <div className="pay-glow" aria-hidden="true" />
      <main className="pay-wrap" id="main">
        <img className="pay-logo" src="/brand/logo.webp" alt="OWNIT — Own your habits. Own your life." width={480} height={290} />
        <div aria-live="polite">{render()}</div>
      </main>
    </div>
  );

  function render(): ReactNode {
    if (view.kind === "verifying" || (checking && view.kind !== "result"))
      return (
        <section className="pay-card pay-center" aria-busy="true">
          <div className="pay-spinner" aria-hidden="true" />
          <h1 ref={heading} tabIndex={-1} className="pay-title">Confirming your payment…</h1>
          <p className="pay-sub">We're checking with Paystack. This only takes a moment — please keep this page open.</p>
        </section>
      );
    if (view.kind === "invalid")
      return (
        <State icon="!" tone="warn" title="We can't find this payment" heading={heading}
          body={<>{view.message} If you were charged, open <strong>Settings → Your plan</strong> and use <em>Restore purchase</em>, or contact support.</>}
          actions={<><Link className="pay-btn primary" to="/settings">Go to Settings</Link><Link className="pay-btn" to="/">Return to OWNIT</Link></>} />
      );
    if (view.kind === "network")
      return (
        <State icon="↻" tone="warn" title="We couldn't confirm your payment yet" heading={heading}
          body={<>{view.message} Your payment is safe: nothing is lost if this page can't load. Checking again is always safe and never charges you twice.</>}
          actions={<><button className="pay-btn primary" onClick={retry} disabled={checking}>Try again</button><Link className="pay-btn" to="/">Return to OWNIT</Link></>} />
      );
    const { r } = view;
    if (r.status === "success") return <Success r={r} heading={heading} />;
    if (r.status === "pending")
      return (
        <State icon="…" tone="info" title="Your payment is still processing" heading={heading}
          body={<>Paystack hasn't confirmed this payment yet. Some payment methods take a few minutes. {attempt.current < PENDING_RETRY_DELAYS.length ? "We'll keep checking automatically." : "You can check again now — it's safe and won't charge you twice."}</>}
          details={<Ref value={r.payment.reference} />}
          actions={<><button className="pay-btn primary" onClick={retry} disabled={checking}>{checking ? "Checking…" : "Check again"}</button><Link className="pay-btn" to="/">Return to OWNIT</Link></>} />
      );
    if (r.status === "rejected")
      return (
        <State icon="!" tone="bad" title="We couldn't confirm this payment" heading={heading}
          body={<>The payment details didn't match your plan, so we haven't activated anything. If you were charged, contact support with the reference below and we'll sort it out.</>}
          details={<Ref value={r.payment.reference} />}
          actions={<><Link className="pay-btn primary" to="/settings">View your plan</Link><Link className="pay-btn" to="/">Return to OWNIT</Link></>} />
      );
    return (
      <State icon="×" tone="bad" title={r.status === "abandoned" ? "Payment not completed" : "Payment unsuccessful"} heading={heading}
        body={r.status === "abandoned"
          ? <>The checkout was closed before payment finished. You haven't been charged.</>
          : <>Your payment didn't go through and you haven't been charged. You can try again with another card or payment method.</>}
        details={<Ref value={r.payment.reference} />}
        actions={<><Link className="pay-btn primary" to="/settings">Try again</Link><Link className="pay-btn" to="/">Return to OWNIT</Link></>} />
    );
  }
}

function Success({ r, heading }: { r: VerifyResult; heading: React.RefObject<HTMLHeadingElement | null> }) {
  const p = r.payment;
  const annual = p.planCode === "premium_annual";
  const rows: [string, ReactNode][] = [
    ["Product", p.productName],
    ["Plan", <>{p.planLabel ?? "—"}{annual && p.savingsPct ? <span className="pay-save">Save {p.savingsPct}%</span> : null}</>],
    ["Amount paid", p.amountMinor != null && p.currency ? money(p.amountMinor, p.currency) : "—"],
    ["Billing", p.interval === "year" ? "Annually · renews automatically" : p.interval === "month" ? "Monthly · renews automatically" : "—"],
    ["Status", <span className="pay-status"><span className="dot" aria-hidden="true" />Paid · verified</span>],
    ...(p.nextBillingDate ? [["Next billing date", fmtDay(p.nextBillingDate)] as [string, ReactNode]] : []),
    ["Reference", <code className="pay-ref">{p.reference}</code>],
  ];
  return (
    <section className="pay-card">
      <div className="pay-center">
        <svg className="pay-check" viewBox="0 0 96 96" aria-hidden="true">
          <circle className="ring" cx="48" cy="48" r="42" />
          <path className="tick" d="M30 49 l12 12 l24 -26" />
        </svg>
        <h1 ref={heading} tabIndex={-1} className="pay-title">PAYMENT SUCCESSFUL!</h1>
        <p className="pay-sub">Your OWNIT experience just got better.</p>
        {r.alreadyProcessed && <p className="pay-note">This payment was already confirmed — nothing was charged again.</p>}
      </div>
      <dl className="pay-details">
        {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <p className="pay-message">
        {annual
          ? "You're all set for a full year of personalization. Thank you for choosing the annual plan!"
          : "Your Extra Colour Themes subscription is now active. Enjoy more ways to personalize your OWNIT experience!"}
      </p>
      <div className="pay-actions">
        <Link className="pay-btn primary" to="/settings#themes">Explore Colour Themes</Link>
        <Link className="pay-btn" to="/">Return to OWNIT</Link>
      </div>
    </section>
  );
}

function State({ icon, tone, title, body, details, actions, heading }: {
  icon: string; tone: "warn" | "bad" | "info"; title: string; body: ReactNode; details?: ReactNode; actions: ReactNode;
  heading: React.RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <section className={`pay-card pay-center tone-${tone}`}>
      <div className="pay-badge" aria-hidden="true">{icon}</div>
      <h1 ref={heading} tabIndex={-1} className="pay-title sm">{title}</h1>
      <p className="pay-sub">{body}</p>
      {details}
      <div className="pay-actions">{actions}</div>
    </section>
  );
}

const Ref = ({ value }: { value: string }) => <p className="pay-sub small">Reference: <code className="pay-ref">{value}</code></p>;
