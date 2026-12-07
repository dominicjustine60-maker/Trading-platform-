"""Pure analytics maths (standard library only), so it can be tested without a database.

Definitions used everywhere
- A trade counts on the LOCAL date (user's timezone) of its close time.
- Net P/L = profit + commission + swap. Deposits and withdrawals are never trading P/L.
- Win = net > 0, loss = net < 0, break-even = net == 0. Win rate = wins / all closed trades.
- Profit factor = winning net sum / abs(losing net sum). None when gross_profit > 0 and gross_loss == 0.
- Drawdown ignores deposits and withdrawals by scaling the high-water mark proportionally on cashflows.
"""
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time as dtime, timedelta, timezone
from zoneinfo import ZoneInfo

SESSIONS = [
    ("asian", "Asian", "00-07"),
    ("london", "London", "07-12"),
    ("overlap", "London / NY", "12-16"),
    ("new_york", "New York", "16-21"),
    ("off_hours", "Off-hours", "21-24"),
]
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


@dataclass(frozen=True)
class TradeRow:
    account_name: str
    symbol: str
    side: str
    volume: float
    open_price: float
    close_price: float
    sl: float
    open_time: datetime
    close_time: datetime
    gross_profit: float
    net_profit: float
    commission: float
    swap: float
    duration_seconds: int | None = None


@dataclass(frozen=True)
class BalanceRow:
    time: datetime
    amount: float


@dataclass(frozen=True)
class SnapshotRow:
    taken_at: datetime
    balance: float
    equity: float


@dataclass(frozen=True)
class CurveInputs:
    trades: list[TradeRow]
    balance_deals: list[BalanceRow]
    snapshots: list[SnapshotRow]
    current_balance: float
    current_equity: float
    tz: ZoneInfo


def aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def local_date(dt: datetime, tz: ZoneInfo) -> date:
    return aware(dt).astimezone(tz).date()


def day_bounds(d: date, tz: ZoneInfo) -> tuple[datetime, datetime]:
    start = datetime.combine(d, dtime.min, tzinfo=tz).astimezone(timezone.utc)
    end = datetime.combine(d + timedelta(days=1), dtime.min, tzinfo=tz).astimezone(timezone.utc)
    return start, end


def r2(n: float) -> float:
    return round(n, 2)


def filter_range(
    rows: list[TradeRow],
    tz: ZoneInfo,
    date_from: date | None,
    date_to: date | None,
) -> list[TradeRow]:
    out = []
    for t in rows:
        d = local_date(t.close_time, tz)
        if date_from is not None and d < date_from:
            continue
        if date_to is not None and d > date_to:
            continue
        out.append(t)
    return out


def session_info(open_time: datetime) -> tuple[str, str, str]:
    h = aware(open_time).astimezone(timezone.utc).hour
    if h < 7:
        return SESSIONS[0]
    if h < 12:
        return SESSIONS[1]
    if h < 16:
        return SESSIONS[2]
    if h < 21:
        return SESSIONS[3]
    return SESSIONS[4]


def metrics(trades: list[TradeRow]) -> dict:
    ordered = sorted(trades, key=lambda t: (aware(t.close_time), aware(t.open_time)))
    nets = [float(t.net_profit) for t in ordered]
    total = len(nets)
    wins = sum(1 for n in nets if n > 0)
    losses = sum(1 for n in nets if n < 0)
    breakeven = sum(1 for n in nets if n == 0)
    gross_profit = r2(sum(n for n in nets if n > 0))
    gross_loss = r2(sum(n for n in nets if n < 0))
    net_profit = r2(sum(nets))
    commission = r2(sum(float(t.commission) for t in ordered))
    swap = r2(sum(float(t.swap) for t in ordered))
    win_rate = round((wins / total) * 100, 1) if total else 0.0
    if gross_loss < 0:
        profit_factor: float | None = round(gross_profit / abs(gross_loss), 2)
    elif gross_profit > 0:
        profit_factor = None
    else:
        profit_factor = 0.0
    avg_win = r2(gross_profit / wins) if wins else 0.0
    avg_loss = r2(abs(gross_loss) / losses) if losses else 0.0
    avg_rr = round(avg_win / avg_loss, 2) if avg_loss > 0 else None
    expectancy = r2(net_profit / total) if total else 0.0
    best_trade = r2(max(nets)) if nets else None
    worst_trade = r2(min(nets)) if nets else None

    win_streak = max_win_streak = 0
    loss_streak = max_loss_streak = 0
    for n in nets:
        if n > 0:
            win_streak += 1
            loss_streak = 0
            max_win_streak = max(max_win_streak, win_streak)
        elif n < 0:
            loss_streak += 1
            win_streak = 0
            max_loss_streak = max(max_loss_streak, loss_streak)
        else:
            win_streak = 0
            loss_streak = 0

    durations = [t.duration_seconds for t in ordered if t.duration_seconds is not None]
    avg_duration_seconds = round(sum(durations) / len(durations)) if durations else None
    total_lots = r2(sum(float(t.volume) for t in ordered))

    return {
        "trades": total,
        "wins": wins,
        "losses": losses,
        "breakeven": breakeven,
        "win_rate": win_rate,
        "total_profit": gross_profit,
        "total_loss": gross_loss,
        "gross_profit": gross_profit,
        "gross_loss": gross_loss,
        "net_profit": net_profit,
        "commission": commission,
        "swap": swap,
        "profit_factor": profit_factor,
        "avg_win": avg_win,
        "avg_loss": avg_loss,
        "avg_rr": avg_rr,
        "rr_basis": "payoff",
        "expectancy": expectancy,
        "best_trade": best_trade,
        "worst_trade": worst_trade,
        "max_win_streak": max_win_streak,
        "max_loss_streak": max_loss_streak,
        "avg_duration_seconds": avg_duration_seconds,
        "total_lots": total_lots,
    }


def _period_key(d: date, granularity: str) -> str:
    if granularity == "weekly":
        return (d - timedelta(days=d.weekday())).isoformat()
    if granularity == "monthly":
        return f"{d.year:04d}-{d.month:02d}"
    if granularity == "yearly":
        return f"{d.year:04d}"
    return d.isoformat()


def bucket(
    trades: list[TradeRow],
    tz: ZoneInfo,
    granularity: str = "daily",
    balance_deals: list[BalanceRow] | None = None,
) -> list[dict]:
    grouped_trades: dict[str, list[TradeRow]] = defaultdict(list)
    grouped_cash: dict[str, list[BalanceRow]] = defaultdict(list)
    for t in trades:
        grouped_trades[_period_key(local_date(t.close_time, tz), granularity)].append(t)
    for b in balance_deals or []:
        grouped_cash[_period_key(local_date(b.time, tz), granularity)].append(b)

    keys = sorted(set(grouped_trades.keys()) | set(grouped_cash.keys()))
    out = []
    for k in keys:
        m = metrics(grouped_trades.get(k, []))
        cash = grouped_cash.get(k, [])
        deposits = r2(sum(b.amount for b in cash if b.amount > 0))
        withdrawals = r2(-sum(b.amount for b in cash if b.amount < 0))
        out.append({
            "key": k,
            "period": k,
            "trades": m["trades"],
            "wins": m["wins"],
            "losses": m["losses"],
            "breakeven": m["breakeven"],
            "win_rate": m["win_rate"],
            "profit": m["gross_profit"],
            "loss": m["gross_loss"],
            "net": m["net_profit"],
            "gross_profit": m["gross_profit"],
            "gross_loss": m["gross_loss"],
            "net_profit": m["net_profit"],
            "commission": m["commission"],
            "swap": m["swap"],
            "lots": m["total_lots"],
            "deposits": deposits,
            "withdrawals": withdrawals,
        })
    return out


def by_symbol(trades: list[TradeRow]) -> list[dict]:
    groups: dict[str, list[TradeRow]] = defaultdict(list)
    for t in trades:
        groups[t.symbol or "UNKNOWN"].append(t)
    rows = []
    for sym, items in groups.items():
        m = metrics(items)
        rows.append({
            "symbol": sym,
            "key": sym,
            "trades": m["trades"],
            "wins": m["wins"],
            "losses": m["losses"],
            "win_rate": m["win_rate"],
            "profit": m["gross_profit"],
            "loss": m["gross_loss"],
            "net": m["net_profit"],
            "gross_profit": m["gross_profit"],
            "gross_loss": m["gross_loss"],
            "net_profit": m["net_profit"],
            "lots": m["total_lots"],
            "profit_factor": m["profit_factor"],
        })
    rows.sort(key=lambda r: (-r["net_profit"], -r["trades"], r["key"]))
    return rows


def by_session(trades: list[TradeRow]) -> list[dict]:
    groups: dict[str, list[TradeRow]] = defaultdict(list)
    for t in trades:
        key, _, _ = session_info(t.open_time)
        groups[key].append(t)
    rows = []
    for key, name, hours_utc in SESSIONS:
        m = metrics(groups.get(key, []))
        rows.append({
            "key": key,
            "session": name,
            "hours_utc": hours_utc,
            "label": f"{name} ({hours_utc} UTC)",
            "trades": m["trades"],
            "wins": m["wins"],
            "losses": m["losses"],
            "win_rate": m["win_rate"],
            "net": m["net_profit"],
            "net_profit": m["net_profit"],
            "lots": m["total_lots"],
        })
    return rows


def by_side(trades: list[TradeRow]) -> list[dict]:
    groups: dict[str, list[TradeRow]] = defaultdict(list)
    for t in trades:
        groups[t.side].append(t)
    rows = []
    for side in ("buy", "sell"):
        m = metrics(groups.get(side, []))
        rows.append({
            "key": side,
            "trades": m["trades"],
            "wins": m["wins"],
            "losses": m["losses"],
            "win_rate": m["win_rate"],
            "net": m["net_profit"],
            "net_profit": m["net_profit"],
            "lots": m["total_lots"],
        })
    return rows


def by_weekday(trades: list[TradeRow], tz: ZoneInfo) -> list[dict]:
    groups: dict[int, list[TradeRow]] = defaultdict(list)
    for t in trades:
        groups[local_date(t.close_time, tz).weekday()].append(t)
    rows = []
    for idx, label in enumerate(WEEKDAYS):
        m = metrics(groups.get(idx, []))
        rows.append({
            "key": str(idx),
            "label": label,
            "trades": m["trades"],
            "wins": m["wins"],
            "losses": m["losses"],
            "win_rate": m["win_rate"],
            "net": m["net_profit"],
            "net_profit": m["net_profit"],
        })
    return rows


def curves(
    inputs: CurveInputs,
    date_from: date | None = None,
    date_to: date | None = None,
    today: date | None = None,
) -> dict:
    """Builds a daily balance/equity curve anchored to current_balance and computes cashflow-neutral max drawdown."""
    tz = inputs.tz
    all_trades = inputs.trades
    all_balance_deals = inputs.balance_deals
    snapshots = inputs.snapshots
    current_balance = inputs.current_balance
    current_equity = inputs.current_equity

    total_all_trades = sum(float(t.net_profit) for t in all_trades)
    total_all_cashflow = sum(float(b.amount) for b in all_balance_deals)
    anchor_start = max(0.0, current_balance - total_all_trades - total_all_cashflow)

    trade_by_day: dict[date, float] = defaultdict(float)
    cash_by_day: dict[date, float] = defaultdict(float)
    pre_trade = 0.0
    pre_cash = 0.0

    for t in all_trades:
        d = local_date(t.close_time, tz)
        if date_to is not None and d > date_to:
            continue
        if date_from is not None and d < date_from:
            pre_trade += float(t.net_profit)
        else:
            trade_by_day[d] += float(t.net_profit)

    for b in all_balance_deals:
        d = local_date(b.time, tz)
        if date_to is not None and d > date_to:
            continue
        if date_from is not None and d < date_from:
            pre_cash += float(b.amount)
        else:
            cash_by_day[d] += float(b.amount)

    float_by_day: dict[date, float] = {}
    snap_dates: set[date] = set()
    for s in sorted(snapshots, key=lambda x: aware(x.taken_at)):
        d = local_date(s.taken_at, tz)
        if date_from is not None and d < date_from:
            continue
        if date_to is not None and d > date_to:
            continue
        snap_dates.add(d)
        float_by_day[d] = float(s.equity) - float(s.balance)

    days = sorted(set(trade_by_day.keys()) | set(cash_by_day.keys()) | snap_dates)
    today_date = today or datetime.now(timezone.utc).astimezone(tz).date()
    if today_date in float_by_day or (
        (date_from is None or today_date >= date_from)
        and (date_to is None or today_date <= date_to)
        and abs(current_equity - current_balance) > 0.005
    ):
        if today_date not in days and abs(current_equity - current_balance) > 0.005:
            days.append(today_date)
            days.sort()
        float_by_day[today_date] = current_equity - current_balance

    running_balance = anchor_start + pre_trade + pre_cash
    peak = running_balance
    cum_pl = 0.0
    max_dd = 0.0
    max_dd_pct = 0.0
    points: list[dict] = []

    for d in days:
        cash = cash_by_day.get(d, 0.0)
        day_net = trade_by_day.get(d, 0.0)
        if cash != 0.0:
            if running_balance > 0 and running_balance + cash > 0:
                peak *= (running_balance + cash) / running_balance
                running_balance += cash
            else:
                running_balance += cash
                peak = max(running_balance, peak + cash)
        running_balance += day_net
        cum_pl += day_net
        floating = float_by_day.get(d, 0.0)
        eq = running_balance + floating
        peak = max(peak, eq)
        dd = max(0.0, peak - eq)
        dd_pct = round((dd / peak) * 100, 2) if peak > 0 else 0.0
        max_dd = max(max_dd, dd)
        max_dd_pct = max(max_dd_pct, dd_pct)
        points.append({
            "date": d.isoformat(),
            "label": d.strftime("%m-%d"),
            "balance": r2(running_balance),
            "equity": r2(eq),
            "net_profit": r2(day_net),
            "cumulative_pl": r2(cum_pl),
            "drawdown": r2(dd),
            "drawdown_pct": dd_pct,
        })

    return {
        "points": points,
        "max_drawdown": r2(max_dd),
        "max_drawdown_pct": round(max_dd_pct, 2) if points else None,
    }
