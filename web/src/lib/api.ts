export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${url}`, {
      method,
      credentials: "same-origin",
      headers: { "X-Requested-With": "ownit", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Can't reach OWNIT. Check your internet connection and try again.", "network");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? (res.status >= 500
    ? "OWNIT's server is having a problem right now. This isn't on your side; please try again later."
    : "Something went wrong. Please try again."), data.code);
  return data as T;
}

export const api = {
  get: <T = any>(u: string) => request<T>("GET", u),
  post: <T = any>(u: string, b: unknown = {}) => request<T>("POST", u, b),
  put: <T = any>(u: string, b: unknown = {}) => request<T>("PUT", u, b),
  patch: <T = any>(u: string, b: unknown = {}) => request<T>("PATCH", u, b),
  del: <T = any>(u: string, b?: unknown) => request<T>("DELETE", u, b),
};

export const pct = (r: number | null | undefined) => (r === null || r === undefined ? "—" : `${Math.round(r * 100)}%`);
export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export function fmtDate(iso: string, opts: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" }) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: "UTC" });
}
export function scheduleLabel(h: { schedule_type: string; days_of_week: number[]; weekly_target: number | null }) {
  if (h.schedule_type === "daily") return "Every day";
  if (h.schedule_type === "weekly") return `${h.weekly_target}× a week`;
  if (h.days_of_week.length === 5 && !h.days_of_week.includes(6) && !h.days_of_week.includes(7)) return "Weekdays";
  return h.days_of_week.map((d) => DAY_NAMES[d - 1]).join(", ");
}
export function money(minor: number, currency: string) {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(minor / 100);
}
export function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
export function mondayOf(iso: string) {
  const d = new Date(`${iso}T12:00:00Z`); const wd = (d.getUTCDay() + 6) % 7; return addDays(iso, -wd);
}

/** Where to go after signing in: only same-site paths, never "//host" or absolute URLs. */
export function returnPath(from: unknown) {
  return typeof from === "string" && from.startsWith("/") && !from.startsWith("//") && !from.startsWith("/\\") ? from : "/";
}
