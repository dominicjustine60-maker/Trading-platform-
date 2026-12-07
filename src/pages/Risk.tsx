import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import RiskBanner from "../components/RiskBanner";
import { Card, PageHeader, Select, Stat } from "../components/ui";
import { api, ApiError } from "../lib/api";
import type { Account } from "../lib/mt5";
import { notifyUnreadChanged } from "../lib/notifications";
import { money, pct, signed } from "../lib/format";
import type { RiskSettings, RiskStatus } from "../lib/risk";

type FormState = Record<keyof RiskSettings, string>;

const EMPTY_FORM: FormState = {
  daily_profit_target: "",
  daily_max_loss: "",
  max_drawdown_pct: "",
  risk_per_trade_pct: "",
  max_trades_per_day: "",
};

const stateStyle: Record<string, { label: string; cls: string }> = {
  unset: { label: "No limit", cls: "border-line text-muted" },
  ok: { label: "Within limit", cls: "border-profit/40 bg-profit/10 text-profit" },
  warning: { label: "Near limit", cls: "border-amber-400/40 bg-amber-400/10 text-amber-300" },
  breached: { label: "Breached", cls: "border-loss/40 bg-loss/10 text-loss" },
  reached: { label: "Reached", cls: "border-profit/40 bg-profit/10 text-profit" },
  unknown: { label: "Waiting data", cls: "border-line text-muted" },
};

const barColor: Record<string, string> = {
  ok: "bg-accent",
  warning: "bg-amber-400",
  breached: "bg-loss",
  reached: "bg-profit",
};

const FIELDS: { key: keyof RiskSettings; label: string; hint: string; step: string }[] = [
  { key: "daily_profit_target", label: "Daily profit target (amount)", hint: "Realized closed P/L today.", step: "0.01" },
  { key: "daily_max_loss", label: "Daily max loss (amount)", hint: "Realized + floating loss today.", step: "0.01" },
  { key: "max_drawdown_pct", label: "Max drawdown (%)", hint: "Cashflow-neutral drawdown from equity peak.", step: "0.1" },
  { key: "risk_per_trade_pct", label: "Max loss per trade (%)", hint: "Largest single closed or floating loss today vs balance.", step: "0.1" },
  { key: "max_trades_per_day", label: "Max trades per day", hint: "Trades opened today (closed or still open).", step: "1" },
];

export default function Risk() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountId, setAccountId] = useState("");
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [status, setStatus] = useState<RiskStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  function loadStatus(accId: string, syncForm = false) {
    setLoading(true);
    const qs = accId ? `?account_id=${encodeURIComponent(accId)}` : "";
    api<RiskStatus>(`/risk/status${qs}`)
      .then((d) => {
        setStatus(d);
        setError("");
        if (syncForm) {
          setForm({
            daily_profit_target: d.settings.daily_profit_target?.toString() ?? "",
            daily_max_loss: d.settings.daily_max_loss?.toString() ?? "",
            max_drawdown_pct: d.settings.max_drawdown_pct?.toString() ?? "",
            risk_per_trade_pct: d.settings.risk_per_trade_pct?.toString() ?? "",
            max_trades_per_day: d.settings.max_trades_per_day?.toString() ?? "",
          });
        }
      })
      .catch((e: ApiError) => setError(e.message))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    api<Account[]>("/accounts").then(setAccounts).catch(() => {});
  }, []);

  useEffect(() => {
    loadStatus(accountId, status === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  async function submitLimits(payload: RiskSettings) {
    setSaving(true);
    setMsg("");
    setError("");
    try {
      const saved = await api<RiskSettings>("/risk/settings", { method: "PUT", body: payload });
      setForm({
        daily_profit_target: saved.daily_profit_target?.toString() ?? "",
        daily_max_loss: saved.daily_max_loss?.toString() ?? "",
        max_drawdown_pct: saved.max_drawdown_pct?.toString() ?? "",
        risk_per_trade_pct: saved.risk_per_trade_pct?.toString() ?? "",
        max_trades_per_day: saved.max_trades_per_day?.toString() ?? "",
      });
      setMsg("Risk limits saved.");
      loadStatus(accountId, false);
      notifyUnreadChanged();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setSaving(false);
    }
  }

  function onSave(e: FormEvent) {
    e.preventDefault();
    const parseNum = (v: string) => (v.trim() === "" ? null : Number(v));
    const parseIntVal = (v: string) => (v.trim() === "" ? null : Math.trunc(Number(v)));
    submitLimits({
      daily_profit_target: parseNum(form.daily_profit_target),
      daily_max_loss: parseNum(form.daily_max_loss),
      max_drawdown_pct: parseNum(form.max_drawdown_pct),
      risk_per_trade_pct: parseNum(form.risk_per_trade_pct),
      max_trades_per_day: parseIntVal(form.max_trades_per_day),
    });
  }

  function onClearAll() {
    submitLimits({
      daily_profit_target: null,
      daily_max_loss: null,
      max_drawdown_pct: null,
      risk_per_trade_pct: null,
      max_trades_per_day: null,
    });
  }

  const cur = status?.currency ?? "USD";

  return (
    <>
      <PageHeader
        title="Risk Management"
        subtitle="Configure alert-only trading rules and review 30-day consistency. The journal never opens, closes, or modifies trades."
        right={
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label="Account scope">
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.display_name}</option>
            ))}
          </Select>
        }
      />

      <RiskBanner accountId={accountId} />

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {msg && <p className="mb-4 text-sm text-profit">{msg}</p>}

      {status && (
        <div className={`mb-6 grid grid-cols-2 gap-3 md:grid-cols-5 ${loading ? "opacity-60" : ""}`}>
          <Stat label="Today realized" value={signed(status.today.realized)} n={status.today.realized} />
          <Stat label="Open floating" value={signed(status.today.floating)} n={status.today.floating} />
          <Stat label="Trades opened today" value={String(status.today.trades_opened)} />
          <Stat label="Scoped balance" value={money(status.today.balance, cur)} />
          <Stat
            label="Daily risk used"
            value={status.daily_risk_utilization === null ? "-" : pct(status.daily_risk_utilization)}
            n={status.daily_risk_utilization && status.daily_risk_utilization >= 80 ? -1 : undefined}
          />
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <h2 className="text-base font-bold text-white">Alert limits</h2>
          <p className="mt-1 text-xs text-muted">Leave a field blank to disable that limit. Warnings trigger at 80% used.</p>
          <form onSubmit={onSave} className="mt-4 space-y-4">
            {FIELDS.map((f) => (
              <label key={f.key} className="block">
                <span className="text-xs font-semibold text-slate-200">{f.label}</span>
                <input
                  type="number"
                  min="0"
                  step={f.step}
                  placeholder="No limit"
                  value={form[f.key]}
                  onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-line bg-ink px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-accent focus:outline-none"
                />
                <span className="mt-1 block text-[11px] text-muted">{f.hint}</span>
              </label>
            ))}
            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
              >
                {saving ? "Saving..." : "Save limits"}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={onClearAll}
                className="rounded-lg border border-line px-4 py-2 text-sm font-medium text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-60"
              >
                Clear all
              </button>
            </div>
          </form>
        </Card>

        <div className="space-y-6 xl:col-span-3">
          <Card>
            <h2 className="mb-4 text-base font-bold text-white">Live rule status</h2>
            {!status ? (
              <p className="text-sm text-muted">Loading...</p>
            ) : (
              <div className="space-y-4">
                {status.items.map((item) => {
                  const st = stateStyle[item.state] ?? stateStyle.unset;
                  const util = Math.min(100, Math.max(0, item.utilization ?? 0));
                  return (
                    <div key={item.key} className="rounded-lg border border-line/80 bg-ink/50 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-white">{item.label}</span>
                        <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${st.cls}`}>
                          {st.label}
                          {item.utilization !== null ? ` (${item.utilization}%)` : ""}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-slate-300">{item.message}</p>
                      {item.utilization !== null && (
                        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-line">
                          <div
                            className={`h-full transition-all ${barColor[item.state] ?? "bg-accent"}`}
                            style={{ width: `${util}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card>
            <h2 className="mb-1 text-base font-bold text-white">30-day consistency</h2>
            <p className="mb-4 text-xs text-muted">Measures how steady your profitable days are across the past 30 days.</p>
            {status?.consistency ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-line bg-ink/50 p-3">
                  <p className="text-xs text-muted">Trading days</p>
                  <p className="mt-1 text-lg font-bold text-white">{status.consistency.trading_days}</p>
                </div>
                <div className="rounded-lg border border-line bg-ink/50 p-3">
                  <p className="text-xs text-muted">Winning days</p>
                  <p className="mt-1 text-lg font-bold text-profit">{status.consistency.winning_days}</p>
                </div>
                <div className="rounded-lg border border-line bg-ink/50 p-3">
                  <p className="text-xs text-muted">Green day rate</p>
                  <p className="mt-1 text-lg font-bold text-white">
                    {status.consistency.green_day_rate === null ? "-" : pct(status.consistency.green_day_rate)}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-ink/50 p-3">
                  <p className="text-xs text-muted">Best day share</p>
                  <p className="mt-1 text-lg font-bold text-white">
                    {status.consistency.best_day_share === null ? "-" : pct(status.consistency.best_day_share)}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted">No consistency data yet.</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
