import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Card, PageHeader, Select } from "../components/ui";
import { api } from "../lib/api";
import { type Account } from "../lib/mt5";
import { fmtDateTime, fmtDuration, useTimezone } from "../lib/tz";
import { type TradePage, pnl, price } from "../lib/trades";
import { tone } from "../lib/format";

type Filters = { account: string; q: string; side: string; result: string; status: string; from: string; to: string; sort: string; order: "asc" | "desc"; page: number };
const INIT: Filters = { account: "", q: "", side: "", result: "", status: "", from: "", to: "", sort: "close_time", order: "desc", page: 1 };
const input = "rounded-lg border border-line bg-panel px-3 py-2 text-sm text-slate-200 placeholder:text-muted";
const th = "p-3 font-medium";
const PAGE = 25;

export default function History() {
  const tz = useTimezone();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [f, setF] = useState<Filters>(INIT);
  const [qInput, setQInput] = useState("");
  const [data, setData] = useState<TradePage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) =>
    setF((p) => (p[k] === v ? p : { ...p, [k]: v, page: k === "page" ? (v as number) : 1 }));

  useEffect(() => {
    const loadAccounts = () => api<Account[]>("/accounts").then(setAccounts).catch(() => {});
    loadAccounts();
    const onVis = () => { if (document.visibilityState === "visible") loadAccounts(); };
    window.addEventListener("focus", loadAccounts);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("focus", loadAccounts);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);
  useEffect(() => { const t = setTimeout(() => set("q", qInput.trim()), 400); return () => clearTimeout(t); }, [qInput]);

  useEffect(() => {
    let cancelled = false;
    const load = (initial: boolean) => {
      if (initial) setLoading(true);
      const p = new URLSearchParams({ page: String(f.page), page_size: String(PAGE), sort: f.sort, order: f.order });
      if (f.account) p.set("account_id", f.account);
      if (f.q) p.set("symbol", f.q);
      if (f.side) p.set("side", f.side);
      if (f.result) p.set("result", f.result);
      if (f.status) p.set("status", f.status);
      if (f.from) p.set("date_from", f.from);
      if (f.to) p.set("date_to", f.to);
      api<TradePage>(`/trades?${p}`)
        .then((d) => { if (!cancelled) { setData(d); setError(""); } })
        .catch((e) => { if (!cancelled) setError(e.message); })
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
  }, [f]);

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;
  const reset = () => { setF(INIT); setQInput(""); };

  return (
    <>
      <PageHeader title="Trading History" subtitle="Every trade recorded from your MT5 accounts. Dates use your reporting timezone."
        right={<button onClick={reset} className="rounded-lg border border-line px-3 py-2 text-sm text-slate-200 hover:border-accent/60">Clear filters</button>} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={f.account} onChange={(e) => set("account", e.target.value)} aria-label="Account">
          <option value="">All accounts</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.display_name}</option>)}
        </Select>
        <input className={`${input} w-32`} placeholder="Symbol" value={qInput} onChange={(e) => setQInput(e.target.value)} aria-label="Search symbol" />
        <Select value={f.side} onChange={(e) => set("side", e.target.value)} aria-label="Side"><option value="">Buy and sell</option><option value="buy">Buy</option><option value="sell">Sell</option></Select>
        <Select value={f.result} onChange={(e) => set("result", e.target.value)} aria-label="Result"><option value="">Wins and losses</option><option value="win">Winning</option><option value="loss">Losing</option><option value="breakeven">Break-even</option></Select>
        <Select value={f.status} onChange={(e) => set("status", e.target.value)} aria-label="Status"><option value="">Open and closed</option><option value="closed">Closed</option><option value="open">Open</option></Select>
        <label className="flex items-center gap-1 text-xs text-muted">From <input type="date" className={input} value={f.from} onChange={(e) => set("from", e.target.value)} /></label>
        <label className="flex items-center gap-1 text-xs text-muted">To <input type="date" className={input} value={f.to} onChange={(e) => set("to", e.target.value)} /></label>
        <Select value={f.sort} onChange={(e) => set("sort", e.target.value)} aria-label="Sort by">
          <option value="close_time">Sort: time</option><option value="net_profit">Sort: profit / loss</option><option value="volume">Sort: lot size</option><option value="duration">Sort: duration</option>
        </Select>
        <button onClick={() => set("order", f.order === "desc" ? "asc" : "desc")} className="rounded-lg border border-line px-3 py-2 text-sm text-slate-200 hover:border-accent/60" aria-label="Toggle sort order">{f.order === "desc" ? "High to low" : "Low to high"}</button>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}

      {data && (
        <p className="mb-3 text-sm text-muted">{data.total} trade{data.total === 1 ? "" : "s"} - net <span className={`font-semibold ${tone(data.net_profit_total)}`}>{pnl(data.net_profit_total)}</span> (accounts in different currencies are added as plain numbers)</p>
      )}

      <Card className={`overflow-x-auto !p-0 ${loading ? "opacity-60" : ""}`}>
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="border-b border-line text-xs text-muted">
            <tr><th className={th}>Account</th><th className={th}>Symbol</th><th className={th}>Side</th><th className={`${th} text-right`}>Lots</th><th className={th}>Opened</th><th className={th}>Closed</th>
              <th className={th}>Duration</th><th className={`${th} text-right`}>Entry</th><th className={`${th} text-right`}>Exit</th><th className={`${th} text-right`}>Net P/L</th></tr>
          </thead>
          <tbody>
            {data?.items.map((t) => (
              <tr key={t.id} className="border-b border-line/60 last:border-0">
                <td className="p-3 text-slate-300">{t.account_name}</td>
                <td className="p-3 font-semibold text-white">{t.symbol}</td>
                <td className={`p-3 font-semibold ${t.side === "buy" ? "text-profit" : "text-loss"}`}>{t.side.toUpperCase()}</td>
                <td className="p-3 text-right text-white">{t.volume}</td>
                <td className="p-3 text-slate-400">{fmtDateTime(t.open_time, tz)}</td>
                <td className="p-3 text-slate-400">{t.status === "open" ? <span className="text-amber-300">Open</span> : fmtDateTime(t.close_time, tz)}</td>
                <td className="p-3 text-slate-400">{fmtDuration(t.duration_seconds)}</td>
                <td className="p-3 text-right text-slate-300">{price(t.open_price)}</td>
                <td className="p-3 text-right text-slate-300">{price(t.close_price)}</td>
                <td className={`p-3 text-right font-semibold ${tone(t.net_profit)}`} title={`Gross ${pnl(t.gross_profit)}, commission ${pnl(t.commission)}, swap ${pnl(t.swap)}`}>{pnl(t.net_profit)}</td>
              </tr>
            ))}
            {data && data.items.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted">No trades match these filters. Trades appear here after your MT5 terminal syncs.</td></tr>}
            {!data && loading && <tr><td colSpan={10} className="p-6 text-center text-muted">Loading...</td></tr>}
          </tbody>
        </table>
      </Card>

      {data && data.total > PAGE && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm text-slate-300">
          <button disabled={f.page <= 1} onClick={() => set("page", f.page - 1)} className="rounded-lg border border-line p-2 disabled:opacity-40" aria-label="Previous page"><ChevronLeft size={16} /></button>
          Page {f.page} of {pages}
          <button disabled={f.page >= pages} onClick={() => set("page", f.page + 1)} className="rounded-lg border border-line p-2 disabled:opacity-40" aria-label="Next page"><ChevronRight size={16} /></button>
        </div>
      )}
      <p className="mt-4 text-xs text-muted">CSV, Excel and PDF export arrives in Stage 6.</p>
    </>
  );
}
