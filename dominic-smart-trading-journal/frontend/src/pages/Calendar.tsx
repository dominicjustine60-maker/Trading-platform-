import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Card, PageHeader, Select } from "../components/ui";
import { CalendarDay, CalendarMonth } from "../lib/analytics";
import { api, ApiError } from "../lib/api";
import { signed, tone } from "../lib/format";
import { Account } from "../lib/mt5";
import { localToday } from "../lib/ranges";
import { TradePage, pnl, price } from "../lib/trades";
import { fmtDateTime, fmtDuration, useTimezone } from "../lib/tz";

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, 1))
  );
}

export default function Calendar() {
  const tz = useTimezone();
  const today = localToday(tz);
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [account, setAccount] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [cal, setCal] = useState<CalendarMonth | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [dayTrades, setDayTrades] = useState<TradePage | null>(null);
  const [loadingTrades, setLoadingTrades] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Account[]>("/accounts").then(setAccounts).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const p = new URLSearchParams({ month });
    if (account) p.set("account_id", account);
    api<CalendarMonth>(`/analytics/calendar?${p}`)
      .then((d) => {
        if (!cancelled) {
          setCal(d);
          setError("");
          setSelected((prev) => (prev && prev.startsWith(month) ? prev : null));
        }
      })
      .catch((e: ApiError) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [month, account]);

  useEffect(() => {
    if (!selected) {
      setDayTrades(null);
      return;
    }
    let cancelled = false;
    setLoadingTrades(true);
    const p = new URLSearchParams({ date_from: selected, date_to: selected, status: "closed", page_size: "100" });
    if (account) p.set("account_id", account);
    api<TradePage>(`/trades?${p}`)
      .then((d) => { if (!cancelled) setDayTrades(d); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingTrades(false); });
    return () => { cancelled = true; };
  }, [selected, account]);

  const byDate = useMemo(() => {
    const m = new Map<string, CalendarDay>();
    cal?.days.forEach((d) => m.set(d.date, d));
    return m;
  }, [cal]);

  const cells = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1));
    const offset = (first.getUTCDay() + 6) % 7; // Mon = 0 .. Sun = 6
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const out: (string | null)[] = Array(offset).fill(null);
    for (let d = 1; d <= daysInMonth; d++) {
      out.push(`${month}-${String(d).padStart(2, "0")}`);
    }
    while (out.length % 7 !== 0) out.push(null);
    return out;
  }, [month]);

  const selInfo = selected ? byDate.get(selected) : undefined;

  return (
    <>
      <PageHeader
        title="Calendar"
        subtitle={`Monthly P/L calendar in ${tz}. Select any day to inspect its closed trades.`}
        right={
          <>
            <Select value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Account">
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.display_name}</option>
              ))}
            </Select>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setMonth((m) => shiftMonth(m, -1))}
                className="rounded-lg border border-line bg-panel p-2 text-slate-200 hover:border-accent/60"
                aria-label="Previous month"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="min-w-[140px] text-center text-sm font-bold text-white">{monthLabel(month)}</span>
              <button
                onClick={() => setMonth((m) => shiftMonth(m, 1))}
                className="rounded-lg border border-line bg-panel p-2 text-slate-200 hover:border-accent/60"
                aria-label="Next month"
              >
                <ChevronRight size={16} />
              </button>
              <button
                onClick={() => setMonth(today.slice(0, 7))}
                className="ml-1 rounded-lg border border-line bg-panel px-3 py-2 text-xs font-semibold text-slate-200 hover:border-accent/60"
              >
                Today
              </button>
            </div>
          </>
        }
      />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}

      {cal && (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Card className="!p-4">
            <p className="text-xs text-muted">Month net P/L</p>
            <p className={`mt-2 text-xl font-bold ${tone(cal.month_net)}`}>{signed(cal.month_net)}</p>
          </Card>
          <Card className="!p-4">
            <p className="text-xs text-muted">Month trades</p>
            <p className="mt-2 text-xl font-bold text-white">{cal.month_trades}</p>
          </Card>
          <Card className="!p-4">
            <p className="text-xs text-muted">Winning days</p>
            <p className="mt-2 text-xl font-bold text-profit">{cal.winning_days}</p>
          </Card>
          <Card className="!p-4">
            <p className="text-xs text-muted">Losing days</p>
            <p className="mt-2 text-xl font-bold text-loss">{cal.losing_days}</p>
          </Card>
        </div>
      )}

      <Card className="!p-3 sm:!p-4">
        <div className="grid grid-cols-7 gap-1.5 text-center text-xs font-semibold text-muted">
          {WEEK.map((w) => (
            <div key={w} className="py-1">{w}</div>
          ))}
        </div>
        <div className="mt-1.5 grid grid-cols-7 gap-1.5">
          {cells.map((iso, idx) => {
            if (!iso) return <div key={idx} className="min-h-[76px] rounded-lg bg-ink/40" />;
            const d = byDate.get(iso);
            const isToday = iso === today;
            const isSelected = iso === selected;
            const tint = !d || d.trades === 0
              ? "bg-ink/70 border-line/70"
              : d.net_profit > 0
                ? "bg-profit/10 border-profit/30"
                : d.net_profit < 0
                  ? "bg-loss/10 border-loss/30"
                  : "bg-white/5 border-line";

            return (
              <button
                key={iso}
                type="button"
                onClick={() => setSelected(iso)}
                className={`flex min-h-[76px] flex-col justify-between rounded-lg border p-2 text-left transition-colors ${tint} ${
                  isSelected ? "ring-2 ring-accent" : "hover:border-accent/60"
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className={`font-semibold ${isToday ? "text-accent" : "text-slate-300"}`}>
                    {Number(iso.slice(8))}
                  </span>
                  {d && d.trades > 0 && (
                    <span className="text-[11px] text-muted">{d.trades}t</span>
                  )}
                </div>
                {d && d.trades > 0 ? (
                  <p className={`truncate text-xs font-bold sm:text-sm ${tone(d.net_profit)}`}>
                    {pnl(d.net_profit)}
                  </p>
                ) : (
                  <span className="text-[11px] text-muted/50">-</span>
                )}
              </button>
            );
          })}
        </div>
      </Card>

      {selected && (
        <Card className="mt-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-white">Trades on {selected}</h2>
              {selInfo ? (
                <p className="text-xs text-muted">
                  {selInfo.trades} trade{selInfo.trades === 1 ? "" : "s"} ({selInfo.wins}W / {selInfo.losses}L)
                  {" · "}Net <span className={`font-semibold ${tone(selInfo.net_profit)}`}>{pnl(selInfo.net_profit)}</span>
                  {(selInfo.deposits > 0 || selInfo.withdrawals > 0) &&
                    ` · Deposits ${pnl(selInfo.deposits)} · Withdrawals ${pnl(-selInfo.withdrawals)}`}
                </p>
              ) : (
                <p className="text-xs text-muted">No trading activity on this day.</p>
              )}
            </div>
            <button onClick={() => setSelected(null)} className="text-xs text-muted hover:text-white">
              Close
            </button>
          </div>

          {loadingTrades && <p className="text-sm text-muted">Loading trades...</p>}

          {!loadingTrades && dayTrades && dayTrades.items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="border-b border-line text-xs text-muted">
                  <tr>
                    <th className="p-2.5 font-medium">Account</th>
                    <th className="p-2.5 font-medium">Symbol</th>
                    <th className="p-2.5 font-medium">Side</th>
                    <th className="p-2.5 text-right font-medium">Lots</th>
                    <th className="p-2.5 font-medium">Closed</th>
                    <th className="p-2.5 font-medium">Duration</th>
                    <th className="p-2.5 text-right font-medium">Entry</th>
                    <th className="p-2.5 text-right font-medium">Exit</th>
                    <th className="p-2.5 text-right font-medium">Net P/L</th>
                  </tr>
                </thead>
                <tbody>
                  {dayTrades.items.map((t) => (
                    <tr key={t.id} className="border-b border-line/60 last:border-0">
                      <td className="p-2.5 text-slate-300">{t.account_name}</td>
                      <td className="p-2.5 font-semibold text-white">{t.symbol}</td>
                      <td className={`p-2.5 font-semibold uppercase ${t.side === "buy" ? "text-profit" : "text-loss"}`}>{t.side}</td>
                      <td className="p-2.5 text-right text-white">{t.volume}</td>
                      <td className="p-2.5 text-slate-400">{fmtDateTime(t.close_time, tz)}</td>
                      <td className="p-2.5 text-slate-400">{fmtDuration(t.duration_seconds)}</td>
                      <td className="p-2.5 text-right text-slate-300">{price(t.open_price)}</td>
                      <td className="p-2.5 text-right text-slate-300">{price(t.close_price)}</td>
                      <td className={`p-2.5 text-right font-semibold ${tone(t.net_profit)}`}>{pnl(t.net_profit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!loadingTrades && dayTrades && dayTrades.items.length === 0 && (
            <p className="text-sm text-muted">No closed trades recorded on {selected}.</p>
          )}
        </Card>
      )}
    </>
  );
}
