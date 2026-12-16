import { Navigate, NavLink, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { useEffect, type ReactNode } from "react";
import { useSession } from "./lib/session";
import { Logo, IToday, IHabits, IProgress, IJournal, IMore, IGoals, IReview, IAdmin } from "./components/Icons";
import { Landing } from "./pages/Landing";
import { Login, Register } from "./pages/Auth";
import { Onboarding } from "./pages/Onboarding";
import { Today } from "./pages/Today";
import { Habits, HabitDetail, HabitEditor } from "./pages/Habits";
import { Progress } from "./pages/Progress";
import { Review } from "./pages/Review";
import { Goals } from "./pages/Goals";
import { Journal } from "./pages/Journal";
import { Settings } from "./pages/Settings";
import { Admin } from "./pages/Admin";
import { Privacy } from "./pages/Privacy";

function Loading() { return <div className="main" aria-busy="true"><p className="muted">Loading…</p></div>; }

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!me) return loc.pathname === "/" ? <Landing /> : <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (!me.user.onboarding_completed_at && loc.pathname !== "/welcome") return <Navigate to="/welcome" replace />;
  return <>{children}</>;
}

const nav = [
  { to: "/", label: "Today", icon: <IToday />, end: true },
  { to: "/habits", label: "Habits", icon: <IHabits /> },
  { to: "/progress", label: "Progress", icon: <IProgress /> },
  { to: "/journal", label: "Journal", icon: <IJournal /> },
];

function Shell() {
  const { me } = useSession();
  const loc = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [loc.pathname]);
  return (
    <div className="shell">
      <nav className="rail" aria-label="Main">
        <NavLink to="/" end style={{ padding: 0, background: "none" }} aria-label="OWNIT home"><Logo /></NavLink>
        {nav.map((n) => <NavLink key={n.to} to={n.to} end={n.end}>{n.icon}{n.label}</NavLink>)}
        <NavLink to="/goals"><IGoals />Goals</NavLink>
        <NavLink to="/review"><IReview />Weekly review</NavLink>
        <div className="spacer" />
        {me?.user.role === "admin" && <NavLink to="/admin"><IAdmin />Founder</NavLink>}
        <NavLink to="/settings"><IMore />{me?.user.display_name ?? "Settings"}</NavLink>
      </nav>
      <main className="main" id="main"><Outlet /></main>
      <nav className="tabbar" aria-label="Main">
        {nav.map((n) => <NavLink key={n.to} to={n.to} end={n.end}>{n.icon}<span>{n.label}</span></NavLink>)}
        <NavLink to="/more"><IMore /><span>More</span></NavLink>
      </nav>
    </div>
  );
}

function More() {
  const { me } = useSession();
  return (
    <>
      <h1>More</h1>
      <ul className="list panel">
        {[["/goals", "Goals"], ["/review", "Weekly review"], ["/settings", "Settings & plan"], ...(me?.user.role === "admin" ? [["/admin", "Founder dashboard"]] : [])].map(([to, l]) => (
          <li key={to}><NavLink to={to} style={{ display: "block", padding: "14px 4px", fontWeight: 600, textDecoration: "none" }}>{l}</NavLink></li>
        ))}
      </ul>
    </>
  );
}

export function App() {
  const { me } = useSession();
  return (
    <Routes>
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/login" element={me ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/register" element={me ? <Navigate to="/" replace /> : <Register />} />
      <Route path="/welcome" element={<RequireAuth><Onboarding /></RequireAuth>} />
      <Route element={<RequireAuth><Shell /></RequireAuth>}>
        <Route index element={<Today />} />
        <Route path="habits" element={<Habits />} />
        <Route path="habits/new" element={<HabitEditor />} />
        <Route path="habits/:id" element={<HabitDetail />} />
        <Route path="habits/:id/edit" element={<HabitEditor />} />
        <Route path="progress" element={<Progress />} />
        <Route path="review" element={<Review />} />
        <Route path="review/:week" element={<Review />} />
        <Route path="goals" element={<Goals />} />
        <Route path="journal" element={<Journal />} />
        <Route path="settings" element={<Settings />} />
        <Route path="settings/billing" element={<Settings />} />
        <Route path="more" element={<More />} />
        <Route path="admin" element={<Admin />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
