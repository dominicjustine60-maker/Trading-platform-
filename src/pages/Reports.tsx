import { useState } from "react";
import { FileDown, FileSpreadsheet, FileText } from "lucide-react";
import RangeBar from "../components/RangeBar";
import { Card, PageHeader, Select } from "../components/ui";
import { ApiError, download } from "../lib/api";
import { useFilters } from "../lib/useFilters";

type Fmt = "csv" | "xlsx" | "pdf";

export default function Reports() {
  const f = useFilters("30d");
  const [status, setStatus] = useState("");
  const [side, setSide] = useState("");
  const [result, setResult] = useState("");
  const [symbol, setSymbol] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function runDownload(kind: "trades" | "performance", fmt: Fmt) {
    if (f.invalid) return;
    const key = `${kind}:${fmt}`;
    setBusy(key);
    setError("");
    setDone("");
    try {
      const p = new URLSearchParams(f.qs);
      p.set("format", fmt);
      if (symbol.trim()) p.set("symbol", symbol.trim());
      if (kind === "trades") {
        if (status) p.set("status", status);
        if (side) p.set("side", side);
        if (result) p.set("result", result);
      }
      const stamp = new Date().toISOString().slice(0, 10);
      await download(`/reports/${kind}?${p}`, `dominic-journal-${kind}-${stamp}.${fmt}`);
      setDone(`Downloaded ${kind} report (${fmt.toUpperCase()}).`);
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  }

  const buttons = (kind: "trades" | "performance") => (
    <div className="mt-4 flex flex-wrap gap-2">
      <button
        type="button"
        disabled={busy !== null || f.invalid}
        onClick={() => runDownload(kind, "csv")}
        className="flex items-center gap-2 rounded-lg border border-line bg-ink px-3.5 py-2 text-xs font-semibold text-white hover:border-accent disabled:opacity-50"
      >
        <FileDown size={15} /> {busy === `${kind}:csv` ? "Preparing..." : "Download CSV"}
      </button>
      <button
        type="button"
        disabled={busy !== null || f.invalid}
        onClick={() => runDownload(kind, "xlsx")}
        className="flex items-center gap-2 rounded-lg border border-line bg-ink px-3.5 py-2 text-xs font-semibold text-white hover:border-accent disabled:opacity-50"
      >
        <FileSpreadsheet size={15} className="text-profit" /> {busy === `${kind}:xlsx` ? "Preparing..." : "Download Excel (.xlsx)"}
      </button>
      <button
        type="button"
        disabled={busy !== null || f.invalid}
        onClick={() => runDownload(kind, "pdf")}
        className="flex items-center gap-2 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
      >
        <FileText size={15} /> {busy === `${kind}:pdf` ? "Preparing..." : "Download PDF"}
      </button>
    </div>
  );

  return (
    <>
      <PageHeader
        title="Reports"
        subtitle={`Export trade logs and performance summaries in CSV, Excel, or PDF (timestamps in ${f.tz}).`}
      />

      <RangeBar
        f={f}
        extra={
          <input
            type="text"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            placeholder="Filter symbol (e.g. XAUUSD)"
            aria-label="Filter symbol"
            className="rounded-lg border border-line bg-panel px-3 py-2 text-xs text-slate-200 placeholder:text-muted focus:border-accent focus:outline-none"
          />
        }
      />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {done && <p className="mb-4 text-sm text-profit">{done}</p>}

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <h2 className="text-base font-bold text-white">Trade History Report</h2>
          <p className="mt-1 text-xs text-muted">
            Full unpaged trade list matching your account, date range, and trade filters. Spreadsheet exports neutralize formula prefixes.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Trade status">
              <option value="">All statuses</option>
              <option value="closed">Closed</option>
              <option value="open">Open</option>
            </Select>
            <Select value={side} onChange={(e) => setSide(e.target.value)} aria-label="Trade side">
              <option value="">Buy & Sell</option>
              <option value="buy">Buy only</option>
              <option value="sell">Sell only</option>
            </Select>
            <Select value={result} onChange={(e) => setResult(e.target.value)} aria-label="Trade result">
              <option value="">All results</option>
              <option value="win">Winners</option>
              <option value="loss">Losers</option>
              <option value="breakeven">Break-even</option>
            </Select>
          </div>
          {buttons("trades")}
        </Card>

        <Card>
          <h2 className="text-base font-bold text-white">Performance Summary Report</h2>
          <p className="mt-1 text-xs text-muted">
            Summary metrics, period breakdowns, instruments, and trading sessions. CSV exports the daily table; Excel includes all tabs; PDF formats a multi-section statement.
          </p>
          {buttons("performance")}
        </Card>
      </div>
    </>
  );
}
