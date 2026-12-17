const s = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
export const Crown = (p: { className?: string }) => (
  <svg viewBox="0 0 32 32" className={p.className} aria-hidden="true"><path d="M5 24 L6.5 10 L12 16 L16 7 L20 16 L25.5 10 L27 24 Z" fill="currentColor" /><rect x="5" y="26" width="22" height="2.5" rx="1.25" fill="currentColor" /></svg>
);
export const Logo = () => (
  <span className="brand"><svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#4B2386" /><path d="M14 44 L17 22 L26 32 L32 18 L38 32 L47 22 L50 44 Z" fill="#A8D93B" /><rect x="14" y="47" width="36" height="4" rx="2" fill="#A8D93B" /></svg>OWNIT</span>
);
export const IToday = () => <svg viewBox="0 0 24 24" {...s}><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></svg>;
export const IHabits = () => <svg viewBox="0 0 24 24" {...s}><path d="M4 6h16M4 12h16M4 18h10" /></svg>;
export const IProgress = () => <svg viewBox="0 0 24 24" {...s}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>;
export const IJournal = () => <svg viewBox="0 0 24 24" {...s}><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h11" /></svg>;
export const IMore = () => <svg viewBox="0 0 24 24" {...s}><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></svg>;
export const IGoals = () => <svg viewBox="0 0 24 24" {...s}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></svg>;
export const IReview = () => <svg viewBox="0 0 24 24" {...s}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>;
export const ICoach = () => <svg viewBox="0 0 24 24" {...s}><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>;
export const IAdmin = () => <svg viewBox="0 0 24 24" {...s}><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" /></svg>;
export const ICheck = () => <svg viewBox="0 0 24 24" fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>;
export const IDots = () => <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>;
