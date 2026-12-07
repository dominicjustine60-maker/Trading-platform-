import { useEffect, useState } from "react";
import { api } from "./api";

export type NotificationItem = {
  id: string;
  kind: string;
  title: string;
  body: string;
  account_id: string | null;
  read_at: string | null;
  created_at: string;
};

export type NotificationPage = {
  items: NotificationItem[];
  total: number;
  unread: number;
  page: number;
  page_size: number;
};

export type UnreadCount = {
  count: number;
};

export const KIND_LABELS: Record<string, string> = {
  profit_target_reached: "Profit target reached",
  daily_loss_limit: "Daily loss limit",
  drawdown_limit: "Drawdown limit",
  risk_per_trade_limit: "Risk per trade limit",
  max_trades_limit: "Max trades/day limit",
  trade_opened: "Trade opened",
  trade_closed: "Trade closed",
  connection_lost: "Connection lost",
  connection_restored: "Connection restored",
  daily_report: "Daily report",
};

const UNREAD_EVENT = "dstj:unread";

export function notifyUnreadChanged() {
  window.dispatchEvent(new Event(UNREAD_EVENT));
}

export function useUnread() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api<UnreadCount>("/notifications/unread-count")
        .then((d) => { if (!cancelled) setCount(d.count); })
        .catch(() => {});
    };
    load();
    const id = window.setInterval(load, 30_000);
    window.addEventListener(UNREAD_EVENT, load);
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      window.removeEventListener(UNREAD_EVENT, load);
      window.removeEventListener("focus", load);
    };
  }, []);

  return count;
}
