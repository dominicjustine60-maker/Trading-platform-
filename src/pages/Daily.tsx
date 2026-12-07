import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import RangeBar from "../components/RangeBar";
import { CumulativePnlChart, DailyPnlBarChart } from "../components/charts";
import { Card, PageHeader, Select, Stat } from "../components/ui";
import type { Overview } from "../lib/analytics";
import { api, ApiError } from "../lib/api";
import { money, pct, signed, tone } from "../lib/format";
import { pnl } from "../lib/trades";
import { useFilters } from "../lib/useFilters";

type Granularity = "daily" | "weekly" | "monthly";
const th = "p-3 font-medium";

export default function Daily() {
  const f = useFilters("30d");
  const [granularity, setGranularity] = useState<Granularity>("daily");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (f.invalid) return;
    let cancelled = false;
    setLoading(true);
    const p = new URLSearchParams(f.qs);
    p.set("granularity", granularity);
    api<Overview>(`/analytics/overview?${p}`)
      .then((d) => { if (!cancelled) { setData(d); setError(""); } })
      .catch((e: ApiError) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [f.qs, f.invalid, granularity]);

  const s = data?.summary;
  const cur = data?.currency ?? "USD";
  const rows = [...(data?.buckets ?? [])].reverse();

  return (
    <>
      <PageHeader
        title="Daily Performance"
        subtitle={`Realized daily, weekly, and monthly profit/loss grouped by your reporting timezone (${f.tz}).`}
      />
      <RangeBar
        f={f}
        extra={
          <Select value={granularity} onChange={(e) => setGranularity(e.target.value as Granularity)} aria-label="Granularity">
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </Select>
        }
      />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {!data && loading && <p className="text-sm text-muted">Loading...</p>}

      {data && !data.has_accounts && (
        <Card>
          <p className="text-sm text-muted">
            No MT5 accounts yet. <Link className="text-accent underline" to="/connections">Connect an account</Link> to start tracking daily performance.
          </p>
        </Card>
      )}

      {data && data.has_accounts && s && (
        <>
          {data.mixed_currencies && (
            <p className="mb-4 text-xs text-muted">Accounts use different currencies; combined totals are summed as plain numbers.</p>
          )}
          <div className={`grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6 ${loading ? "opacity-60" : ""}`}>
            <Stat label="Net P/L" value={signed(s.net_profit)} n={s.net_profit} />
            <Stat label="Gross profit" value={signed(s.gross_profit)} n={s.gross_profit} />
            <Stat label="Gross loss" value={signed(s.gross_loss)} n={s.gross_loss} />
            <Stat label="Win rate" value={pct(s.win_rate)} />
            <Stat label="Deposits" value={money(s.deposits, cur)} />
            <Stat label="Withdrawals" value={money(s.withdrawals, cur)} />
          </div>

          <div className="mt-6 grid gap-4 xl:grid-cols-2">
            <Card>
              <h2 className="mb-4 text-sm font-semibold text-white">
                {granularity === "daily" ? "Daily" : granularity === "weekly" ? "Weekly" : "Monthly"} net P/L
              </h2>
              <DailyPnlBarChart data={data.buckets} />
            </Card>
            <Card>
              <h2 className="mb-4 text-sm font-semibold text-white">Cumulative P/L</h2>
              <CumulativePnlChart data={data.curve} />
            </Card>
          </div>

          <Card className="mt-6 overflow-x-auto !p-0">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="border-b border-line text-xs text-muted">
                <tr>
                  <th className={th}>{granularity === "daily" ? "Date" : granularity === "weekly" ? "Week of" : "Month"}</th>
                  <th className={`${th} text-right`}>Trades</th>
                  <th className={`${th} text-right`}>Wins / Losses</th>
                  <th className={`${th} text-right`}>Win rate</th>
                  <th className={`${th} text-right`}>Lots</th>
                  <th className={`${th} text-right`}>Gross profit</th>
                  <th className={`${th} text-right`}>Gross loss</th>
                  <th className={`${th} text-right`}>Fees / Swap</th>
                  <th className={`${th} text-right`}>Net P/L</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.period} className="border-b border-line/60 last:border-0">
                    <td className="p-3 font-semibold text-white">{r.period}</td>
                    <td className="p-3 text-right text-slate-200">{r.trades}</td>
                    <td className="p-3 text-right text-slate-300">
                      <span className="text-profit">{r.wins}</span> / <span className="text-loss">{r.losses}</span>
                    </td>
                    <td className="p-3 text-right text-slate-300">{pct(r.win_rate)}</td>
                    <td className="p-3 text-right text-slate-300">{r.lots.toFixed(2)}</td>
                    <td className="p-3 text-right text-profit">{pnl(r.gross_profit)}</td>
                    <td className="p-3 text-right text-loss">{pnl(r.gross_loss)}</td>
                    <td className="p-3 text-right text-slate-400">{pnl(r.commission + r.swap)}</td>
                    <td className={`p-3 text-right font-semibold ${tone(r.net_profit)}`}>{pnl(r.net_profit)}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-muted">
                      No closed trades or cashflows recorded in this range yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}
