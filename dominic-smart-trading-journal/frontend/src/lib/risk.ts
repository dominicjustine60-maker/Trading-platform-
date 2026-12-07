export type RiskSettings = {
  daily_profit_target: number | null;
  daily_max_loss: number | null;
  max_drawdown_pct: number | null;
  risk_per_trade_pct: number | null;
  max_trades_per_day: number | null;
};

export type RiskItem = {
  key: keyof RiskSettings;
  label: string;
  unit: "amount" | "percent" | "count";
  limit: number | null;
  value: number | null;
  utilization: number | null;
  state: "unset" | "ok" | "warning" | "breached" | "reached" | "unknown";
  message: string;
};

export type ConsistencyStats = {
  trading_days: number;
  winning_days: number;
  green_day_rate: number | null;
  best_day_share: number | null;
};

export type RiskStatus = {
  alert_only: boolean;
  settings: RiskSettings;
  items: RiskItem[];
  alerts: RiskItem[];
  warnings: RiskItem[];
  daily_risk_utilization: number | null;
  consistency: ConsistencyStats;
  today: {
    realized: number;
    floating: number;
    trades_opened: number;
    balance: number;
  };
  currency: string | null;
  mixed_currencies: boolean;
};
