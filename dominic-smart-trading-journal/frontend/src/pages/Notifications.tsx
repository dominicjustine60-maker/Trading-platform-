import { useEffect, useState } from "react";
import { Bell, Check, CheckCheck, Trash2 } from "lucide-react";
import { Card, PageHeader, Select } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { KIND_LABELS, type NotificationPage, notifyUnreadChanged } from "../lib/notifications";

const KIND_STYLE: Record<string, string> = {
  daily_loss_limit: "border-loss/40 bg-loss/10 text-loss",
  drawdown_limit: "border-loss/40 bg-loss/10 text-loss",
  risk_per_trade_limit: "border-loss/40 bg-loss/10 text-loss",
  max_trades_limit: "border-loss/40 bg-loss/10 text-loss",
  connection_lost: "border-loss/40 bg-loss/10 text-loss",
  profit_target_reached: "border-profit/40 bg-profit/10 text-profit",
  connection_restored: "border-profit/40 bg-profit/10 text-profit",
  trade_opened: "border-accent/40 bg-accent/10 text-accent",
  trade_closed: "border-accent/40 bg-accent/10 text-accent",
  daily_report: "border-amber-400/40 bg-amber-400/10 text-amber-300",
};

export default function Notifications() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [kind, setKind] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<NotificationPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  function load(targetPage = page) {
    setLoading(true);
    const p = new URLSearchParams({ page: String(targetPage), page_size: "20" });
    if (unreadOnly) p.set("unread_only", "true");
    if (kind) p.set("kind", kind);
    api<NotificationPage>(`/notifications?${p}`)
      .then((d) => { setData(d); setError(""); })
      .catch((e: ApiError) => setError(e.message))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load(page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadOnly, kind, page]);

  async function markRead(id: string) {
    try {
      await api(`/notifications/${id}/read`, { method: "POST" });
      notifyUnreadChanged();
      load(page);
    } catch (e) {
      setError((e as ApiError).message);
    }
  }

  async function markAllRead() {
    try {
      await api("/notifications/read-all", { method: "POST" });
      notifyUnreadChanged();
      load(page);
    } catch (e) {
      setError((e as ApiError).message);
    }
  }

  async function remove(id: string) {
    try {
      await api(`/notifications/${id}`, { method: "DELETE" });
      notifyUnreadChanged();
      load(page);
    } catch (e) {
      setError((e as ApiError).message);
    }
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle="Trade alerts, risk limit warnings, terminal connection status changes, and daily report summaries."
        right={
          <button
            type="button"
            disabled={!data || data.unread === 0}
            onClick={markAllRead}
            className="flex items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs font-semibold text-slate-200 hover:border-accent disabled:opacity-40"
          >
            <CheckCheck size={15} /> Mark all read
          </button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          value={kind}
          onChange={(e) => { setKind(e.target.value); setPage(1); }}
          aria-label="Filter notification type"
        >
          <option value="">All notification types</option>
          {Object.entries(KIND_LABELS).map(([k, label]) => (
            <option key={k} value={k}>{label}</option>
          ))}
        </Select>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => { setUnreadOnly(e.target.checked); setPage(1); }}
            className="rounded border-line bg-panel text-accent"
          />
          Unread only {data ? `(${data.unread})` : ""}
        </label>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-loss">{error}</p>}
      {!data && loading && <p className="text-sm text-muted">Loading...</p>}

      {data && data.items.length === 0 && (
        <Card>
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <Bell size={28} className="mb-2 text-muted" />
            <p className="text-sm font-semibold text-white">No notifications to show</p>
            <p className="mt-1 text-xs text-muted">
              Trade executions, MT5 disconnections, risk limit alerts, and daily summaries will appear here automatically.
            </p>
          </div>
        </Card>
      )}

      {data && data.items.length > 0 && (
        <div className={`space-y-2.5 ${loading ? "opacity-60" : ""}`}>
          {data.items.map((n) => {
            const unread = n.read_at === null;
            const badgeCls = KIND_STYLE[n.kind] ?? "border-line text-muted";
            return (
              <Card key={n.id} className={`!p-4 ${unread ? "border-accent/40 bg-panel" : "bg-panel/60 opacity-80"}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {unread && <span className="h-2 w-2 rounded-full bg-accent" aria-label="Unread" />}
                      <span className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${badgeCls}`}>
                        {KIND_LABELS[n.kind] ?? n.kind}
                      </span>
                      <span className="text-xs text-muted">
                        {new Date(n.created_at).toLocaleString()}
                      </span>
                    </div>
                    <h3 className="mt-2 text-sm font-bold text-white">{n.title}</h3>
                    {n.body && <p className="mt-1 text-xs text-slate-300">{n.body}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    {unread && (
                      <button
                        type="button"
                        onClick={() => markRead(n.id)}
                        className="flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-accent"
                      >
                        <Check size={14} /> Read
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => remove(n.id)}
                      aria-label="Delete notification"
                      className="rounded-lg border border-line p-1.5 text-muted hover:border-loss/50 hover:text-loss"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </Card>
            );
          })}

          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-3 text-xs text-muted">
              <span>Page {data.page} of {totalPages} ({data.total} total)</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-line px-3 py-1 text-slate-200 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-line px-3 py-1 text-slate-200 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
