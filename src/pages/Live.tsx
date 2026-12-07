import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Card, PageHeader, Select } from "../components/ui";
import { api, type ApiError } from "../lib/api";
import { type Account } from "../lib/mt5";
import { fmtDateTime, useTimezone } from "../lib/tz";
import { type PositionsOut, type Position, pnl, price } from "../lib/trades";
import { tone } from "../lib/format";

const th = "p-3 font-medium";
const side = (s: string) => <span className={`font-semibold ${s === "buy" ? "text-profit" : "text-loss"}`}>{s.toUpperCase()}</span>;

function Table({ rows, tz, pending }: { rows: Position[]; tz: string; pending?: boolean }) {
  return (
    <Card className="overflow-x-auto !p-0">
      <table className="w-full min-w-[760px] text-left text-sm">
        <thead className="border-b border-line text-xs text-muted">
          <tr><th className={th}>Account</th><th className={th}>Symbol</th><th className={th}>{pending ? "Type" : "Side"}</th><th className={`${th} text-right`}>Lots</th>
            <th className={`${th} text-right`}>{pending ? "Price" : "Open"}</th><th className={`${th} text-right`}>Now</th><th className={`${th} text-right`}>SL</th><th className={`${th} text-right`}>TP</th>
            <th className={th}>{pending ? "Placed" : "Opened"}</th>{!pending && <th className={`${th} text-right`}>P/L</th>}</tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className="border-b border-line/60 last:border-0">
              <td className="p-3 text-slate-300">{p.account_name}</td>
              <td className="p-3 font-semibold text-white">{p.symbol}</td>
              <td className="p-3">{pending ? <span className="text-slate-300">{(p.order_type ?? "").replace(/_/g, " ")}</span> : side(p.side)}</td>
              <td className="p-3 text-right text-white">{p.volume}</td>
              <td className="p-3 text-right text-slate-300">{price(p.open_price)}</td>
              <td className="p-3 text-right text-slate-300">{price(p.current_price)}</td>
              <td className="p-3 text-right text-slate-400">{price(p.sl)}</td>
              <td className="p-3 text-right text-slate-400">{price(p.tp)}</td>
              <td className="p-3 text-slate-400">{fmtDateTime(p.open_time, tz)}</td>
              {!pending && <td className={`p-3 text-right font-semibold ${tone(p.profit + p.swap)}`}>{pnl(p.profit + p.swap)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export default function Live() {
  const tz = useTimezone();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [acc, setAcc] = useState("");
  const [data, setData] = useState<PositionsOut | null>(null);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState<Date | null>(null);

  const load = useCallback(async () => {
    try {
      const [pos, accs] = await Promise.all([
        api<PositionsOut>(`/positions${acc ? `?account_id=${acc}` : ""}`),
        api<Account[]>("/accounts"),
      ]);
      setData(pos);
      setAccounts(accs);
      setError(""); setUpdated(new Date());
    } catch (e) { setError((e as ApiError).message); }
  }, [acc]);

  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load]);

  const open = data?.items.filter((i) => i.kind === "position") ?? [];
  const pend = data?.items.filter((i) => i.kind === "pending") ?? [];
  const anyConnected = accounts.some((a) => a.status === "connected");

  return (
    <>
      <PageHeader title="Live Trades" subtitle="Open positions and pending orders, as last reported by your MT5 terminals. Refreshes every 10 seconds."
        right={<Select value={acc} onChange={(e) => setAcc(e.target.value)} aria-label="Account">
          <option value="">All accounts</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.display_name}</option>)}
        </Select>} />
      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {data === null && !error && <p className="text-sm text-muted">Loading...</p>}
      {accounts.length === 0 && data && <Card><p className="text-sm text-muted">No accounts yet. <Link className="text-accent underline" to="/connections">Connect an MT5 account</Link> to see live trades.</p></Card>}
      {accounts.length > 0 && !anyConnected && data && (
        <p className="mb-4 rounded-lg border border-amber-400/40 bg-amber-400/10 p-3 text-sm text-amber-300">No account is connected right now, so these rows may be out of date. <Link className="underline" to="/connections">Check connections</Link>.</p>
      )}
      {data && accounts.length > 0 && (
        <>
          <div className="mb-4 grid grid-cols-3 gap-3">
            <Card className="!p-4"><p className="text-xs text-muted">Open positions</p><p className="mt-2 text-xl font-bold text-white">{data.position_count}</p></Card>
            <Card className="!p-4"><p className="text-xs text-muted">Pending orders</p><p className="mt-2 text-xl font-bold text-white">{data.pending_count}</p></Card>
            <Card className="!p-4"><p className="text-xs text-muted">Floating P/L</p><p className={`mt-2 text-xl font-bold ${tone(data.floating_profit)}`}>{pnl(data.floating_profit)}</p></Card>
          </div>
          <h2 className="mb-2 text-sm font-semibold text-white">Open positions</h2>
          {open.length ? <Table rows={open} tz={tz} /> : <Card><p className="text-sm text-muted">No open positions.</p></Card>}
          {pend.length > 0 && (<><h2 className="mb-2 mt-6 text-sm font-semibold text-white">Pending orders</h2><Table rows={pend} tz={tz} pending /></>)}
          {updated && <p className="mt-4 text-xs text-muted">Last refreshed {updated.toLocaleTimeString()}. P/L is in each account's own currency.</p>}
        </>
      )}
    </>
  );
}
