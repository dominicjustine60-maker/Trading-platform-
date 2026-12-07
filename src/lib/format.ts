export const TZ = "Africa/Dar_es_Salaam";
export const money = (n: number, cur = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: cur, maximumFractionDigits: 2 }).format(n);
export const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "-" : "") + money(Math.abs(n));
export const pct = (n: number) => `${n.toFixed(1)}%`;
export const tone = (n: number) => (n > 0 ? "text-profit" : n < 0 ? "text-loss" : "text-slate-300");
// Timestamps are stored in UTC; days are grouped in the reporting timezone.
export const dayKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
