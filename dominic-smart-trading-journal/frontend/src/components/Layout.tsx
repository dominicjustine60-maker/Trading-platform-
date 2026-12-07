import { useState } from "react";
import { api, clearToken } from "../lib/api";
import { useUnread } from "../lib/notifications";
import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, PlugZap, Wallet, Activity, History, CalendarDays, BarChart3, CalendarRange,
  ShieldAlert, FileDown, Bell, Settings, LogOut, Menu, X,
} from "lucide-react";
import { OfflineIndicator } from "./OfflineIndicator";
import { PWAInstallButton } from "./PWAInstallButton";

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/connections", label: "MT5 Connections", icon: PlugZap },
  { to: "/accounts", label: "Trading Accounts", icon: Wallet },
  { to: "/live", label: "Live Trades", icon: Activity },
  { to: "/history", label: "Trading History", icon: History },
  { to: "/daily", label: "Daily Performance", icon: CalendarDays },
  { to: "/analytics", label: "Analytics", icon: BarChart3 },
  { to: "/calendar", label: "Calendar", icon: CalendarRange },
  { to: "/risk", label: "Risk Management", icon: ShieldAlert },
  { to: "/reports", label: "Reports", icon: FileDown },
  { to: "/notifications", label: "Notifications", icon: Bell, badge: true },
  { to: "/settings", label: "Settings", icon: Settings },
];

const MOBILE_TABS = [
  { to: "/", label: "Home", icon: LayoutDashboard },
  { to: "/live", label: "Live", icon: Activity },
  { to: "/history", label: "Trades", icon: History },
  { to: "/analytics", label: "Stats", icon: BarChart3 },
];

export default function Layout() {
  const [open, setOpen] = useState(false);
  const unread = useUnread();
  const nav = useNavigate();

  const links = (
    <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3">
      {NAV.map(({ to, label, icon: I, badge }) => (
        <NavLink key={to} to={to} end={to === "/"} onClick={() => setOpen(false)}
          className={({ isActive }) =>
            `flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
              isActive ? "bg-accent/15 text-white" : "text-muted hover:bg-white/5 hover:text-slate-200"}`}>
          <span className="flex items-center gap-3">
            <I size={18} /> {label}
          </span>
          {badge && unread > 0 && (
            <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-bold leading-none text-white">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );

  const brand = (
    <div className="px-6 py-5">
      <p className="text-base font-extrabold leading-tight text-white">Dominic Smart</p>
      <p className="text-sm font-semibold text-accent">Trading Journal</p>
    </div>
  );

  const footer = (
    <div className="space-y-1 p-3">
      <div className="px-1 pb-1">
        <PWAInstallButton variant="compact" />
      </div>
      <button onClick={() => { api("/auth/logout", { method: "POST" }).catch(() => {}); clearToken(); nav("/login"); }} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-muted hover:bg-white/5 hover:text-slate-200">
        <LogOut size={18} /> Log out
      </button>
    </div>
  );

  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-navy lg:flex">{brand}{links}{footer}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setOpen(false)} />
          <aside className="pt-safe pb-safe absolute left-0 top-0 flex h-full w-64 flex-col bg-navy">{brand}{links}{footer}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="pt-safe flex items-center justify-between gap-2 border-b border-line bg-navy px-4 py-3 lg:hidden">
          <div className="flex min-w-0 items-center gap-3">
            <button aria-label="Toggle menu" onClick={() => setOpen(!open)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-200 hover:bg-white/5">{open ? <X /> : <Menu />}</button>
            <span className="truncate font-bold text-white">DominicFX</span>
          </div>
          <div className="flex items-center gap-2.5">
            <PWAInstallButton variant="compact" />
            <Link to="/notifications" aria-label="Notifications" className="relative flex h-10 w-10 items-center justify-center rounded-lg text-slate-200 hover:bg-white/5 hover:text-white">
              <Bell size={20} />
              {unread > 0 && (
                <span className="absolute right-1 top-1 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </Link>
          </div>
        </header>
        <OfflineIndicator />
        <main className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-24 lg:p-8 lg:pb-8"><Outlet /></main>
        <nav aria-label="Mobile navigation" className="pb-safe fixed bottom-0 left-0 right-0 z-30 grid grid-cols-5 border-t border-line bg-navy/95 backdrop-blur-md lg:hidden">
          {MOBILE_TABS.map(({ to, label, icon: I }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                `flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors ${
                  isActive ? "text-accent" : "text-muted hover:text-slate-200"
                }`
              }
            >
              <I size={19} />
              <span>{label}</span>
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-semibold text-muted hover:text-slate-200"
          >
            <Menu size={19} />
            <span>Menu</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
