import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import RangeBar from "../components/RangeBar";
import RiskBanner from "../components/RiskBanner";
import { AXIS, BLUE, ChartCard, GRID, PLBars, TIP } from "../components/charts";
import { Card, PageHeader, Stat } from "../components/ui";
import { type Overview, fmtPF, num, signedNum } from "../lib/analytics";
import { api, ApiError } from "../lib/api";
import { pct } from "../lib/format";
import { useFilters } from "../lib/useFilters";

export default function Dashboard() {
  const f = useFilters("30d");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (f.invalid) return;
    let cancelled = false;
    const load = (initial: boolean) => {
      if (initial) setLoading(true);
      api<Overview>(`/analytics/overview?${f.qs}`)
        .then((d) => { if (!cancelled) { setData(d); setError(""); } })
        .catch((e: ApiError) => { if (!cancelled) setError(e.message); })
        .finally(() => { if (!cancelled && initial) setLoading(false); });
    };
    load(true);
    const t = setInterval(() => load(false), 15000);
    const onFocus = () => load(false);
    const onVis = () => { if (document.visibilityState === "visible") load(false); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [f.qs, f.invalid]);

  const s = data?.summary;
  const cur = data?.currency ? `${data.currency} ` : "";

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle="Combined or per-account performance from your synced MT5 accounts."
      />

      <RangeBar f={f} />
      <RiskBanner accountId={f.s.account} />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {!data && loading && <p className="text-sm text-muted">Loading...</p>}

      {data && !data.has_accounts && (
        <Card>
          <p className="text-sm text-muted">
            No MT5 accounts yet. <Link className="text-accent underline" to="/connections">Add your first MT5 account</Link> to start syncing trades and balances.
          </p>
        </Card>
      )}

      {data && data.has_accounts && s && (
        <>
          {!data.has_trades && (
            <Card className="mb-4 border-amber-400/30">
              <p className="text-sm text-amber-200">
                Your MT5 account is set up, and no closed trades have synced yet. Once your EA sends deals, real statistics will appear here automatically.
              </p>
            </Card>
          )}
          {data.mixed_currencies && (
            <p className="mb-4 text-xs text-muted">
              Selected accounts use different currencies; combined totals are added as plain numbers. Select a single account for exact currency formatting.
            </p>
          )}
          <div className={`grid grid-cols-2 gap-3 md:grid-cols-4 ${loading ? "opacity-60" : ""}`}>
            <Stat label="Total balance" value={`${cur}${num(data.accounts.balance)}`} />
            <Stat label="Total equity" value={`${cur}${num(data.accounts.equity)}`} />
            <Stat label="Overall profit" value={signedNum(s.total_profit)} n={s.total_profit} />
            <Stat label="Overall loss" value={signedNum(s.total_loss)} n={s.total_loss} />
            <Stat label="Net profit" value={signedNum(s.net_profit)} n={s.net_profit} />
            <Stat label="Today's profit" value={signedNum(data.today.total_profit)} n={data.today.total_profit} />
            <Stat label="Today's loss" value={signedNum(data.today.total_loss)} n={data.today.total_loss} />
            <Stat label="Today's net P/L" value={signedNum(data.today.net_profit)} n={data.today.net_profit} />
            <Stat label="Trading accounts" value={String(data.accounts.total)} />
            <Stat label="Active MT5 connections" value={String(data.accounts.connected)} />
            <Stat label="Total trades" value={String(s.trades)} />
            <Stat label="Win rate" value={pct(s.win_rate)} />
            <Stat label="Winning trades" value={String(s.wins)} n={s.wins > 0 ? 1 : 0} />
            <Stat label="Losing trades" value={String(s.losses)} n={s.losses > 0 ? -1 : 0} />
            <Stat label="Profit factor" value={fmtPF(s.profit_factor)} />
            <Stat label="Avg risk-to-reward" value={s.avg_rr === null ? "-" : `1 : ${s.avg_rr.toFixed(2)}`} />
            <Stat
              label="Max drawdown"
              value={s.max_drawdown_pct === null ? "-" : pct(s.max_drawdown_pct)}
              n={s.max_drawdown_pct ? -s.max_drawdown_pct : 0}
            />
          </div>

          <div className="mt-6 grid gap-4 xl:grid-cols-2">
            <ChartCard title="Equity & balance curve" empty={!data.curves.length && "No curve points in this date range yet."}>
              <AreaChart data={data.curves}>
                <defs>
                  <linearGradient id="eqGradDash" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={BLUE} stopOpacity={0.35} />
                    <stop offset="100%" stopColor={BLUE} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="label" stroke={AXIS} fontSize={11} tickLine={false} minTickGap={24} />
                <YAxis stroke={AXIS} fontSize={11} tickLine={false} width={60} domain={["auto", "auto"]} />
                <Tooltip contentStyle={TIP} />
                <Area type="monotone" dataKey="equity" name="Equity" stroke={BLUE} strokeWidth={2} fill="url(#eqGradDash)" />
                <Area type="monotone" dataKey="balance" name="Balance" stroke={AXIS} strokeWidth={1.5} fill="none" strokeDasharray="4 4" />
              </AreaChart>
            </ChartCard>
            <ChartCard title="Daily profit / loss" empty={!data.daily.length && "No daily trades in this date range yet."}>
              <PLBars data={data.daily} />
            </ChartCard>
          </div>
        </>
      )}
    </>
  );
}
