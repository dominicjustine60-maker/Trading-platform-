export type SummaryMetrics = {
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  win_rate: number;
  total_profit: number;
  total_loss: number;
  gross_profit: number;
  gross_loss: number;
  net_profit: number;
  commission: number;
  swap: number;
  profit_factor: number | null;
  avg_win: number;
  avg_loss: number;
  avg_rr: number | null;
  rr_basis: string;
  expectancy: number;
  best_trade: number | null;
  worst_trade: number | null;
  max_win_streak: number;
  max_loss_streak: number;
  avg_duration_seconds: number | null;
  total_lots: number;
  max_drawdown: number;
  max_drawdown_pct: number | null;
  deposits: number;
  withdrawals: number;
};

export type CurvePoint = {
  date: string;
  label: string;
  balance: number;
  equity: number;
  net_profit: number;
  cumulative_pl: number;
  drawdown: number;
  drawdown_pct: number;
};

export type BucketRow = {
  key: string;
  period: string;
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  win_rate: number;
  profit: number;
  loss: number;
  net: number;
  gross_profit: number;
  gross_loss: number;
  net_profit: number;
  commission: number;
  swap: number;
  lots: number;
  deposits: number;
  withdrawals: number;
};

export type SymbolRow = {
  symbol: string;
  key: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  profit: number;
  loss: number;
  net: number;
  gross_profit: number;
  gross_loss: number;
  net_profit: number;
  lots: number;
  profit_factor: number | null;
};

export type BreakdownRow = {
  key: string;
  label?: string;
  session?: string;
  hours_utc?: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  net: number;
  net_profit: number;
  lots?: number;
};

export type Overview = {
  has_accounts: boolean;
  has_trades: boolean;
  currency: string | null;
  mixed_currencies: boolean;
  accounts: {
    total: number;
    connected: number;
    balance: number;
    equity: number;
    floating_profit: number;
  };
  today: {
    profit: number;
    loss: number;
    net: number;
    total_profit: number;
    total_loss: number;
    net_profit: number;
    trades: number;
    wins: number;
    losses: number;
  };
  summary: SummaryMetrics;
  curve: CurvePoint[];
  curves: CurvePoint[];
  daily: BucketRow[];
  buckets: BucketRow[];
  by_symbol: SymbolRow[];
  by_session: BreakdownRow[];
  by_side: BreakdownRow[];
  by_weekday: BreakdownRow[];
};

export type AccountComparison = {
  id: string;
  display_name: string;
  broker_name: string;
  login: number;
  status: "connected" | "stale" | "disconnected";
  currency: string | null;
  leverage: number | null;
  balance: number;
  equity: number;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  gross_profit: number;
  gross_loss: number;
  net_profit: number;
  profit_factor: number | null;
  avg_rr: number;
  total_lots: number;
  max_drawdown: number;
  max_drawdown_pct: number;
};

export type CalendarDay = {
  date: string;
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  gross_profit: number;
  gross_loss: number;
  net_profit: number;
  deposits: number;
  withdrawals: number;
};

export type CalendarMonth = {
  month: string;
  timezone: string;
  month_net: number;
  month_trades: number;
  winning_days: number;
  losing_days: number;
  days: CalendarDay[];
};

export const num = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const signedNum = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}${num(Math.abs(n))}`;

export const fmtPF = (pf: number | null) => (pf === null ? "∞" : pf.toFixed(2));
