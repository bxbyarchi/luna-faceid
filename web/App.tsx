import { useEffect, useState, type ReactNode } from "react";
import { Link, Route, Switch, Redirect, useLocation } from "wouter";
import { CalendarDays, ClipboardList, LayoutDashboard, LogOut, Menu, ScanFace, Settings as SettingsIcon, Sheet, Users, X } from "lucide-react";
import { api } from "./lib/api";
import { ROLE_RU } from "./lib/fmt";
import { ToastProvider, Spinner } from "./components/ui";
import Login from "./pages/Login";
import Board from "./pages/Board";
import Staff from "./pages/Staff";
import Schedule from "./pages/Schedule";
import Journal from "./pages/Journal";
import Timesheet from "./pages/Timesheet";
import Settings from "./pages/Settings";
import Kiosk from "./pages/Kiosk";

export interface Me { id: number; login: string; name: string; role: "admin" | "manager" | "kiosk" }

/** Fades out the brand splash from index.html (kept at least ~0.7 s so it does not flash). */
function hideSplash() {
  const el = document.getElementById("lg-splash");
  if (!el) return;
  const w = window as unknown as { __lgSplashStart?: number; __lgSplashTimer?: number };
  const wait = Math.max(0, 700 - (Date.now() - (w.__lgSplashStart ?? 0)));
  setTimeout(() => { el.classList.add("lg-hide"); clearInterval(w.__lgSplashTimer); setTimeout(() => el.remove(), 600); }, wait);
}

const NAV = [
  { href: "/", label: "Сейчас", icon: LayoutDashboard },
  { href: "/staff", label: "Сотрудники", icon: Users },
  { href: "/schedule", label: "График смен", icon: CalendarDays },
  { href: "/journal", label: "Журнал отметок", icon: ClipboardList },
  { href: "/timesheet", label: "Табель", icon: Sheet },
];

function Shell({ me, onLogout, children }: { me: Me; onLogout: () => void; children: ReactNode }) {
  const [loc] = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [loc]);
  const items = [...NAV, ...(me.role === "admin" ? [{ href: "/settings", label: "Настройки", icon: SettingsIcon }] : [])];
  const nav = (
    <nav className="flex flex-col gap-1">
      {items.map(({ href, label, icon: Icon }) => (
        <Link key={href} href={href} className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${loc === href ? "bg-white/15 text-white" : "text-white/75 hover:bg-white/10 hover:text-white"}`}>
          <Icon className="h-4.5 w-4.5" />{label}
        </Link>
      ))}
      <Link href="/kiosk" className="mt-3 flex items-center gap-3 rounded-lg bg-cream px-3 py-2.5 text-sm font-semibold text-brand hover:bg-white">
        <ScanFace className="h-4.5 w-4.5" />Открыть киоск
      </Link>
    </nav>
  );
  const footer = (
    <div className="border-t border-white/15 pt-3 text-sm text-white/80">
      <div className="font-medium text-white">{me.name}</div>
      <div className="text-xs text-white/60">{ROLE_RU[me.role]}</div>
      <button type="button" onClick={onLogout} className="mt-2 inline-flex items-center gap-1.5 text-xs text-white/70 hover:text-white"><LogOut className="h-3.5 w-3.5" />Выйти</button>
    </div>
  );
  return (
    <div className="min-h-dvh lg:pl-64">
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col justify-between bg-brand p-4 lg:flex">
        <div><img src="/logo-horizontal-white.svg" alt="Luna Garden" className="mb-6 h-10" /><div className="mb-3 px-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-cream/80">Учёт смен · Face ID</div>{nav}</div>
        {footer}
      </aside>
      <header className="sticky top-0 z-30 flex items-center justify-between bg-brand px-4 py-3 lg:hidden">
        <img src="/logo-horizontal-white.svg" alt="Luna Garden" className="h-8" />
        <button type="button" aria-label="Меню" onClick={() => setOpen(true)} className="rounded-md p-1.5 text-white"><Menu className="h-6 w-6" /></button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setOpen(false)}>
          <div className="flex h-full w-72 max-w-[85vw] flex-col justify-between bg-brand p-4" onClick={(e) => e.stopPropagation()}>
            <div><div className="mb-5 flex items-center justify-between"><img src="/logo-horizontal-white.svg" alt="" className="h-8" /><button type="button" aria-label="Закрыть" onClick={() => setOpen(false)} className="text-white"><X className="h-6 w-6" /></button></div>{nav}</div>
            {footer}
          </div>
        </div>
      )}
      <main className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-7">{children}</main>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState<{ needsSetup: boolean; user: Me | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const refresh = () => api<{ needsSetup: boolean; user: Me | null }>("/api/auth/status").then((s) => { setState(s); setFailed(false); }).catch(() => setFailed(true));
  useEffect(() => { void refresh(); }, []);
  useEffect(() => { if (state || failed) hideSplash(); }, [state, failed]);
  useEffect(() => {
    const on = () => setState((s) => (s ? { ...s, user: null } : s));
    window.addEventListener("lg:unauthorized", on);
    return () => window.removeEventListener("lg:unauthorized", on);
  }, []);
  // The server may be waking up (free hosting sleeps): keep retrying instead of showing an error.
  useEffect(() => { if (!failed) return; const t = setTimeout(refresh, 4000); return () => clearTimeout(t); }, [failed]);

  async function logout() { await api("/api/auth/logout", { method: "POST" }).catch(() => {}); void refresh(); }

  if (!state) return failed ? <div className="flex min-h-dvh flex-col items-center justify-center gap-2 bg-brand text-white"><Spinner /><div>Сервер просыпается, подождите…</div></div> : null;
  const me = state.user;
  return (
    <ToastProvider>
      {!me ? <Login setup={state.needsSetup} onDone={refresh} /> : me.role === "kiosk" ? <Kiosk me={me} onLogout={logout} /> : (
        <Switch>
          <Route path="/kiosk"><Kiosk me={me} onLogout={logout} /></Route>
          <Route>
            <Shell me={me} onLogout={logout}>
              <Switch>
                <Route path="/"><Board /></Route>
                <Route path="/staff"><Staff /></Route>
                <Route path="/schedule"><Schedule /></Route>
                <Route path="/journal"><Journal /></Route>
                <Route path="/timesheet"><Timesheet /></Route>
                <Route path="/settings">{me.role === "admin" ? <Settings me={me} /> : <Redirect to="/" />}</Route>
                <Route><Redirect to="/" /></Route>
              </Switch>
            </Shell>
          </Route>
        </Switch>
      )}
    </ToastProvider>
  );
}
