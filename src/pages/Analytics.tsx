import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import RangeBar from "../components/RangeBar";
import { BreakdownBarChart, DrawdownChart, EquityCurveChart } from "../components/charts";
import { Card, PageHeader, Stat } from "../components/ui";
import { fmtPF, type Overview } from "../lib/analytics";
import { api, ApiError } from "../lib/api";
import { pct, signed, tone } from "../lib/format";
import { pnl } from "../lib/trades";
import { fmtDuration } from "../lib/tz";
import { useFilters } from "../lib/useFilters";

const th = "p-3 font-medium";

export default function Analytics() {
  const f = useFilters("30d");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (f.invalid) return;
    let cancelled = false;
    setLoading(true);
    api<Overview>(`/analytics/overview?${f.qs}`)
      .then((d) => { if (!cancelled) { setData(d); setError(""); } })
      .catch((e: ApiError) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [f.qs, f.invalid]);

  const s = data?.summary;

  return (
    <>
      <PageHeader
        title="Analytics"
        subtitle="Profit factor, expectancy, drawdown, trading sessions, and instrument breakdowns."
      />
      <RangeBar f={f} />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {!data && loading && <p className="text-sm text-muted">Loading...</p>}

      {data && !data.has_accounts && (
        <Card>
          <p className="text-sm text-muted">
            No MT5 accounts yet. <Link className="text-accent underline" to="/connections">Connect an account</Link> to unlock analytics.
          </p>
        </Card>
      )}

      {data && data.has_accounts && s && (
        <>
          <div className={`grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6 ${loading ? "opacity-60" : ""}`}>
            <Stat label="Profit factor" value={fmtPF(s.profit_factor)} />
            <Stat label="Expectancy / trade" value={signed(s.expectancy)} n={s.expectancy} />
            <Stat label="Avg win" value={signed(s.avg_win)} n={s.avg_win} />
            <Stat label="Avg loss" value={signed(-s.avg_loss)} n={-s.avg_loss} />
            <Stat label="Avg R:R" value={s.avg_rr === null ? "-" : `1 : ${s.avg_rr.toFixed(2)}`} />
            <Stat label="Max drawdown" value={s.max_drawdown_pct === null ? "-" : pct(s.max_drawdown_pct)} n={s.max_drawdown_pct ? -s.max_drawdown_pct : 0} />
            <Stat label="Best trade" value={s.best_trade === null ? "-" : signed(s.best_trade)} n={s.best_trade ?? 0} />
            <Stat label="Worst trade" value={s.worst_trade === null ? "-" : signed(s.worst_trade)} n={s.worst_trade ?? 0} />
            <Stat label="Win streak" value={String(s.max_win_streak)} n={s.max_win_streak > 0 ? 1 : 0} />
            <Stat label="Loss streak" value={String(s.max_loss_streak)} n={s.max_loss_streak > 0 ? -1 : 0} />
            <Stat label="Avg duration" value={fmtDuration(s.avg_duration_seconds)} />
            <Stat label="Total lots" value={s.total_lots.toFixed(2)} />
          </div>

          <div className="mt-6 grid gap-4 xl:grid-cols-2">
            <Card>
              <h2 className="mb-4 text-sm font-semibold text-white">Balance & equity curve</h2>
              <EquityCurveChart data={data.curve} />
            </Card>
            <Card>
              <h2 className="mb-4 text-sm font-semibold text-white">Drawdown (%)</h2>
              <DrawdownChart data={data.curve} />
            </Card>
          </div>

          <div className="mt-6 grid gap-4 xl:grid-cols-2">
            <Card>
              <h2 className="mb-4 text-sm font-semibold text-white">Performance by session (UTC open time)</h2>
              <BreakdownBarChart data={data.by_session} nameKey="label" />
            </Card>
            <Card>
              <h2 className="mb-4 text-sm font-semibold text-white">Performance by weekday</h2>
              <BreakdownBarChart data={data.by_weekday} nameKey="label" />
            </Card>
          </div>

          <div className="mt-6 grid gap-4 xl:grid-cols-2">
            <Card className="overflow-x-auto !p-0">
              <div className="border-b border-line px-4 py-3">
                <h2 className="text-sm font-semibold text-white">By instrument</h2>
              </div>
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line text-xs text-muted">
                  <tr>
                    <th className={th}>Symbol</th>
                    <th className={`${th} text-right`}>Trades</th>
                    <th className={`${th} text-right`}>Win rate</th>
                    <th className={`${th} text-right`}>PF</th>
                    <th className={`${th} text-right`}>Lots</th>
                    <th className={`${th} text-right`}>Net P/L</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_symbol.map((r) => (
                    <tr key={r.key} className="border-b border-line/60 last:border-0">
                      <td className="p-3 font-semibold text-white">{r.key}</td>
                      <td className="p-3 text-right text-slate-300">{r.trades}</td>
                      <td className="p-3 text-right text-slate-300">{pct(r.win_rate)}</td>
                      <td className="p-3 text-right text-slate-300">{fmtPF(r.profit_factor)}</td>
                      <td className="p-3 text-right text-slate-300">{r.lots.toFixed(2)}</td>
                      <td className={`p-3 text-right font-semibold ${tone(r.net_profit)}`}>{pnl(r.net_profit)}</td>
                    </tr>
                  ))}
                  {data.by_symbol.length === 0 && (
                    <tr><td colSpan={6} className="p-6 text-center text-muted">No closed trades in this period.</td></tr>
                  )}
                </tbody>
              </table>
            </Card>

            <Card className="overflow-x-auto !p-0">
              <div className="border-b border-line px-4 py-3">
                <h2 className="text-sm font-semibold text-white">Buy vs Sell</h2>
              </div>
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line text-xs text-muted">
                  <tr>
                    <th className={th}>Side</th>
                    <th className={`${th} text-right`}>Trades</th>
                    <th className={`${th} text-right`}>Wins / Losses</th>
                    <th className={`${th} text-right`}>Win rate</th>
                    <th className={`${th} text-right`}>Net P/L</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_side.map((r) => (
                    <tr key={r.key} className="border-b border-line/60 last:border-0">
                      <td className={`p-3 font-semibold uppercase ${r.key === "buy" ? "text-profit" : "text-loss"}`}>{r.key}</td>
                      <td className="p-3 text-right text-slate-300">{r.trades}</td>
                      <td className="p-3 text-right text-slate-300">{r.wins} / {r.losses}</td>
                      <td className="p-3 text-right text-slate-300">{pct(r.win_rate)}</td>
                      <td className={`p-3 text-right font-semibold ${tone(r.net_profit)}`}>{pnl(r.net_profit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
