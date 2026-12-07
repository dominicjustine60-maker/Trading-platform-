import { useEffect, useState } from "react";
import { api, type User } from "./api";
import { TZ } from "./format";

let cached: string | null = null;

/** The user's reporting timezone (set in Settings). Defaults to Africa/Dar_es_Salaam. */
export function useTimezone(): string {
  const [tz, setTz] = useState(cached ?? TZ);
  useEffect(() => {
    if (cached) return;
    api<User>("/auth/me").then((u) => { cached = u.timezone; setTz(u.timezone); }).catch(() => {});
  }, []);
  return tz;
}

export const fmtDateTime = (iso: string | null, tz: string) =>
  iso ? new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso)) : "-";

export function fmtDuration(sec: number | null): string {
  if (sec === null || sec === undefined) return "-";
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;
}
