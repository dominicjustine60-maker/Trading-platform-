import { TZ } from "./format";

export type RangePreset = "7d" | "30d" | "90d" | "month" | "year" | "all" | "custom";

export const RANGE_OPTIONS: { value: RangePreset; label: string }[] = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "month", label: "This month" },
  { value: "year", label: "This year" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

export function todayIn(tz: string = TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
}

export const localToday = todayIn;

export function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function resolveRange(preset: RangePreset | string, customFrom: string, customTo: string, tz: string = TZ): { from: string; to: string } {
  const today = todayIn(tz);
  if (preset === "all") return { from: "", to: "" };
  if (preset === "custom") return { from: customFrom, to: customTo };
  if (preset === "month" || preset === "mtd") return { from: `${today.slice(0, 7)}-01`, to: today };
  if (preset === "year" || preset === "ytd") return { from: `${today.slice(0, 4)}-01-01`, to: today };
  const days = Number.parseInt(preset, 10) || 30;
  return { from: shiftIsoDate(today, -(days - 1)), to: today };
}
