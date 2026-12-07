import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Card, PageHeader, Select } from "../components/ui";
import { type AccountComparison, fmtPF } from "../lib/analytics";
import { api, ApiError } from "../lib/api";
import { pct, tone } from "../lib/format";
import { type Account, StatusBadge, fmt } from "../lib/mt5";
import { RANGE_OPTIONS, type RangePreset, resolveRange } from "../lib/ranges";
import { pnl } from "../lib/trades";
import { useTimezone } from "../lib/tz";

const th = "p-3 font-medium";

export default function Accounts() {
  const tz = useTimezone();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [comparison, setComparison] = useState<AccountComparison[]>([]);
  const [range, setRange] = useState<RangePreset>("all");
  const [error, setError] = useState("");

  useEffect(() => {
    const load = () => {
      api<Account[]>("/accounts")
        .then((a) => { setAccounts(a); setError(""); })
        .catch((e: ApiError) => setError(e.message));
    };
    load();
    const t = setInterval(load, 15000);
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  useEffect(() => {
    const { from, to } = resolveRange(range, "", "", tz);
    const p = new URLSearchParams();
    if (from) p.set("date_from", from);
    if (to) p.set("date_to", to);
    api<AccountComparison[]>(`/analytics/accounts?${p}`)
      .then(setComparison)
      .catch(() => {});
  }, [range, tz]);

  const currencies = new Set((accounts ?? []).map((a) => a.currency).filter(Boolean));
  const single = currencies.size === 1 ? [...currencies][0] : null;
  const totalBal = (accounts ?? []).reduce((t, a) => t + a.balance, 0);
  const totalEq = (accounts ?? []).reduce((t, a) => t + a.equity, 0);

  return (
    <>
      <PageHeader
        title="Trading Accounts"
        subtitle="Balance, equity, and performance comparison across all your MT5 accounts."
        right={
          <Select value={range} onChange={(e) => setRange(e.target.value as RangePreset)} aria-label="Comparison range">
            {RANGE_OPTIONS.filter((o) => o.value !== "custom").map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        }
      />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {accounts === null && !error && <p className="text-sm text-muted">Loading...</p>}
      {accounts?.length === 0 && (
        <Card>
          <p className="text-sm text-muted">
            No accounts yet. <Link className="text-accent underline" to="/connections">Add your first MT5 account</Link>.
          </p>
        </Card>
      )}

      {accounts && accounts.length > 0 && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Card className="!p-4"><p className="text-xs text-muted">Accounts</p><p className="mt-2 text-xl font-bold text-white">{accounts.length}</p></Card>
            <Card className="!p-4"><p className="text-xs text-muted">Connected</p><p className="mt-2 text-xl font-bold text-profit">{accounts.filter((a) => a.status === "connected").length}</p></Card>
            <Card className="!p-4"><p className="text-xs text-muted">Total balance</p><p className="mt-2 text-xl font-bold text-white">{single ? fmt(totalBal, single) : "Mixed currencies"}</p></Card>
            <Card className="!p-4"><p className="text-xs text-muted">Total equity</p><p className="mt-2 text-xl font-bold text-white">{single ? fmt(totalEq, single) : "Mixed currencies"}</p></Card>
          </div>

          <Card className="mb-6 overflow-x-auto !p-0">
            <div className="border-b border-line px-4 py-3">
              <h2 className="text-sm font-semibold text-white">Live account status</h2>
            </div>
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-line text-xs text-muted">
                <tr>
                  <th className={th}>Account</th>
                  <th className={th}>Broker</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>Balance</th>
                  <th className={`${th} text-right`}>Equity</th>
                  <th className={th}>Leverage</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-b border-line/60 last:border-0">
                    <td className="p-3"><p className="font-semibold text-white">{a.display_name}</p><p className="text-xs text-muted">#{a.login}</p></td>
                    <td className="p-3 text-slate-300">{a.broker_name}</td>
                    <td className="p-3"><StatusBadge status={a.status} /></td>
                    <td className="p-3 text-right text-white">{fmt(a.balance, a.currency)}</td>
                    <td className="p-3 text-right text-white">{fmt(a.equity, a.currency)}</td>
                    <td className="p-3 text-slate-300">{a.leverage ? `1:${a.leverage}` : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card className="overflow-x-auto !p-0">
            <div className="border-b border-line px-4 py-3">
              <h2 className="text-sm font-semibold text-white">Performance comparison</h2>
            </div>
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="border-b border-line text-xs text-muted">
                <tr>
                  <th className={th}>Account</th>
                  <th className={`${th} text-right`}>Trades</th>
                  <th className={`${th} text-right`}>Wins / Losses</th>
                  <th className={`${th} text-right`}>Win rate</th>
                  <th className={`${th} text-right`}>Profit factor</th>
                  <th className={`${th} text-right`}>Avg R:R</th>
                  <th className={`${th} text-right`}>Max DD</th>
                  <th className={`${th} text-right`}>Net P/L</th>
                </tr>
              </thead>
              <tbody>
                {comparison.map((c) => (
                  <tr key={c.id} className="border-b border-line/60 last:border-0">
                    <td className="p-3">
                      <p className="font-semibold text-white">{c.display_name}</p>
                      <p className="text-xs text-muted">{c.broker_name} · #{c.login}</p>
                    </td>
                    <td className="p-3 text-right text-slate-200">{c.trades}</td>
                    <td className="p-3 text-right text-slate-300">
                      <span className="text-profit">{c.wins}</span> / <span className="text-loss">{c.losses}</span>
                    </td>
                    <td className="p-3 text-right text-slate-300">{pct(c.win_rate)}</td>
                    <td className="p-3 text-right text-slate-300">{fmtPF(c.profit_factor)}</td>
                    <td className="p-3 text-right text-slate-300">1 : {c.avg_rr.toFixed(2)}</td>
                    <td className="p-3 text-right text-loss">{pct(c.max_drawdown_pct)}</td>
                    <td className={`p-3 text-right font-semibold ${tone(c.net_profit)}`}>{pnl(c.net_profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}
