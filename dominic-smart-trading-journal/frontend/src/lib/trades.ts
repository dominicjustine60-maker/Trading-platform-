export type Trade = {
  id: string; account_id: string; account_name: string; broker_name: string; ticket: number; symbol: string;
  side: "buy" | "sell"; volume: number; open_price: number; close_price: number | null; sl: number | null; tp: number | null;
  open_time: string; close_time: string | null; duration_seconds: number | null; gross_profit: number;
  commission: number; swap: number; net_profit: number; magic: number; comment: string | null; status: "open" | "closed";
};
export type TradePage = { items: Trade[]; total: number; page: number; page_size: number; net_profit_total: number };
export type Position = {
  id: string; account_id: string; account_name: string; ticket: number; kind: "position" | "pending";
  order_type: string | null; symbol: string; side: "buy" | "sell"; volume: number; open_price: number;
  current_price: number | null; sl: number | null; tp: number | null; profit: number; swap: number; open_time: string;
};
export type PositionsOut = { items: Position[]; position_count: number; pending_count: number; floating_profit: number };

export const pnl = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const price = (n: number | null) => (n === null || n === 0 ? "-" : String(n));
