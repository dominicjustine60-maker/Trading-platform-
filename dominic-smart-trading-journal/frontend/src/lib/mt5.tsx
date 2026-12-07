export type Broker = { id: number; name: string };
export type Account = {
  id: string; display_name: string; broker_id: number; broker_name: string; login: number; server: string;
  currency: string | null; leverage: number | null; is_enabled: boolean;
  status: "connected" | "stale" | "disconnected"; last_heartbeat_at: string | null; terminal_id: string | null;
  balance: number; equity: number; api_key_prefix: string; created_at: string | null;
};
export type AccountCreated = Account & { api_key: string };

const STYLE = {
  connected: "border-profit/40 bg-profit/10 text-profit",
  stale: "border-amber-400/40 bg-amber-400/10 text-amber-300",
  disconnected: "border-loss/40 bg-loss/10 text-loss",
};
const LABEL = { connected: "Connected", stale: "Stale", disconnected: "Disconnected" };

export const StatusBadge = ({ status }: { status: Account["status"] }) => (
  <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold ${STYLE[status]}`}>
    <span className="h-1.5 w-1.5 rounded-full bg-current" /> {LABEL[status]}
  </span>
);

export function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const fmt = (n: number, cur?: string | null) =>
  `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${cur ? " " + cur : ""}`;
