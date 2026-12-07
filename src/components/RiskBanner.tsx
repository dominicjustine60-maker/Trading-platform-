import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { api } from "../lib/api";
import type { RiskStatus } from "../lib/risk";

export default function RiskBanner({ accountId }: { accountId?: string }) {
  const [status, setStatus] = useState<RiskStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    const qs = accountId ? `?account_id=${encodeURIComponent(accountId)}` : "";
    api<RiskStatus>(`/risk/status${qs}`)
      .then((d) => { if (!cancelled) setStatus(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [accountId]);

  if (!status || (status.alerts.length === 0 && status.warnings.length === 0)) return null;

  const breaches = status.alerts.filter((a) => a.state === "breached");
  const reached = status.alerts.filter((a) => a.state === "reached");
  const warnings = status.warnings;

  const hasBreach = breaches.length > 0;
  const hasWarn = !hasBreach && warnings.length > 0;
  const tone = hasBreach
    ? "border-loss/40 bg-loss/10 text-red-100"
    : hasWarn
      ? "border-amber-400/40 bg-amber-400/10 text-amber-100"
      : "border-profit/40 bg-profit/10 text-emerald-100";

  return (
    <div className={`mb-5 flex flex-wrap items-start justify-between gap-3 rounded-xl2 border px-4 py-3 text-sm ${tone}`}>
      <div className="flex items-start gap-3">
        {hasBreach || hasWarn ? (
          <AlertTriangle size={18} className={`mt-0.5 shrink-0 ${hasBreach ? "text-loss" : "text-amber-300"}`} />
        ) : (
          <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-profit" />
        )}
        <div className="space-y-1">
          {[...breaches, ...warnings, ...reached].map((item) => (
            <p key={item.key}>
              <span className="font-semibold">{item.label}:</span> {item.message}
            </p>
          ))}
        </div>
      </div>
      <Link to="/risk" className="shrink-0 text-xs font-semibold text-accent underline">
        Manage limits
      </Link>
    </div>
  );
}
