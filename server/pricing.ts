/**
 * Pricing and plan limits are configuration, not code.
 * Override any of this at deploy time with the PRICING_JSON environment variable
 * (deep-merged), e.g. PRICING_JSON='{"plans":{"premium_monthly":{"amountMinor":399}}}'.
 * Amounts shown here are DISPLAY values: the amount actually charged is whatever the
 * price/plan configured at the payment provider says. Keep them in sync.
 */
export type PlanCode = "premium_monthly" | "premium_annual";

export interface PricingConfig {
  productName: string;                  // name shown on checkout confirmations
  currency: string;
  trialDays: number;                    // 0 disables the trial
  free: { maxActiveHabits: number; maxActiveGoals: number; historyDays: number };
  plans: Record<PlanCode, { label: string; amountMinor: number; interval: "month" | "year" }>;
}

const defaults: PricingConfig = {
  productName: "Extra Colour Themes",
  currency: "EUR",
  trialDays: 3,
  free: { maxActiveHabits: 7, maxActiveGoals: 2, historyDays: 30 },
  plans: {
    premium_monthly: { label: "Monthly", amountMinor: 499, interval: "month" },
    premium_annual: { label: "Annual", amountMinor: 3999, interval: "year" },
  },
};

function merge<T>(a: T, b: unknown): T {
  if (!b || typeof b !== "object" || Array.isArray(b)) return (b as T) ?? a;
  const out: any = { ...(a as any) };
  for (const [k, v] of Object.entries(b)) out[k] = k in out ? merge(out[k], v) : v;
  return out;
}

export const pricing: PricingConfig = process.env.PRICING_JSON
  ? merge(defaults, JSON.parse(process.env.PRICING_JSON))
  : defaults;

export const PLAN_CODES = Object.keys(pricing.plans) as PlanCode[];
