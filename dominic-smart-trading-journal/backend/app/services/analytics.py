"""Database-backed analytics queries feeding Dashboard, Daily Performance, Analytics, Calendar, Accounts, Risk and Reports."""
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import AccountSnapshot, Broker, Deal, MT5Account, Position, Trade, User
from .analytics_core import (
    BalanceRow,
    CurveInputs,
    SnapshotRow,
    TradeRow,
    bucket,
    by_session,
    by_side,
    by_symbol,
    by_weekday,
    curves,
    filter_range,
    local_date,
    metrics,
    r2,
)


def check_owned_account(db: Session, user: User, account_id: uuid.UUID | None) -> None:
    if account_id is None:
        return
    ok = db.scalar(select(MT5Account.id).where(MT5Account.id == account_id, MT5Account.user_id == user.id))
    if ok is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Account not found")


def validate_dates(date_from: date | None, date_to: date | None) -> None:
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "date_from must be on or before date_to")


def _to_trade_rows(trades_db, acc_names: dict | None = None) -> list[TradeRow]:
    acc_names = acc_names or {}
    return [
        TradeRow(
            account_name=acc_names.get(t.account_id, ""),
            symbol=t.symbol,
            side=t.side,
            volume=float(t.volume),
            open_price=float(t.open_price),
            close_price=float(t.close_price) if t.close_price is not None else 0.0,
            sl=float(t.sl) if t.sl else 0.0,
            open_time=t.open_time,
            close_time=t.close_time,
            gross_profit=float(t.gross_profit),
            net_profit=float(t.net_profit),
            commission=float(t.commission),
            swap=float(t.swap),
            duration_seconds=t.duration_seconds,
        )
        for t in trades_db
    ]


def _to_balance_rows(deals_db) -> list[BalanceRow]:
    return [BalanceRow(time=d.time, amount=float(d.profit)) for d in deals_db]


def _to_snap_rows(snaps_db) -> list[SnapshotRow]:
    return [SnapshotRow(taken_at=s.taken_at, balance=float(s.balance), equity=float(s.equity)) for s in snaps_db]


def _in_date_range(d: date, date_from: date | None, date_to: date | None) -> bool:
    if date_from is not None and d < date_from:
        return False
    if date_to is not None and d > date_to:
        return False
    return True


@dataclass
class AnalyticsContext:
    user: User
    tz: ZoneInfo
    accounts: list[tuple[MT5Account, str]]
    rows: list[TradeRow]
    cash: list[BalanceRow]
    snaps: list[SnapshotRow]
    floating_profit: float
    inputs: CurveInputs


def load_context(
    db: Session,
    user: User,
    account_id: uuid.UUID | None,
    date_from: date | None,
    date_to: date | None,
) -> AnalyticsContext:
    check_owned_account(db, user, account_id)
    validate_dates(date_from, date_to)
    tz = ZoneInfo(user.timezone)
    cond = [MT5Account.user_id == user.id]
    if account_id is not None:
        cond.append(MT5Account.id == account_id)
    accounts = db.execute(
        select(MT5Account, Broker.name)
        .join(Broker, MT5Account.broker_id == Broker.id)
        .where(*cond)
        .order_by(MT5Account.created_at)
    ).all()
    acc_objs = [a for a, _ in accounts]
    acc_ids = [a.id for a in acc_objs]
    acc_names = {a.id: a.display_name for a in acc_objs}

    if not acc_ids:
        empty_inputs = CurveInputs([], [], [], 0.0, 0.0, tz)
        return AnalyticsContext(user, tz, accounts, [], [], [], 0.0, empty_inputs)

    trades_db = db.scalars(
        select(Trade).where(Trade.account_id.in_(acc_ids), Trade.status == "closed", Trade.close_time.is_not(None))
    ).all()
    deals_db = db.scalars(select(Deal).where(Deal.account_id.in_(acc_ids), Deal.kind == "balance")).all()
    snaps_db = db.scalars(
        select(AccountSnapshot).where(AccountSnapshot.account_id.in_(acc_ids)).order_by(AccountSnapshot.taken_at)
    ).all()
    pos_db = db.scalars(
        select(Position).where(Position.account_id.in_(acc_ids), Position.kind == "position")
    ).all()

    rows = _to_trade_rows(trades_db, acc_names)
    cash = _to_balance_rows(deals_db)
    snaps = _to_snap_rows(snaps_db)
    total_bal = r2(sum(float(a.balance) for a in acc_objs))
    total_eq = r2(sum(float(a.equity) for a in acc_objs))
    floating_profit = r2(sum(float(p.profit) + float(p.swap) for p in pos_db))
    inputs = CurveInputs(rows, cash, snaps, total_bal, total_eq, tz)
    return AnalyticsContext(user, tz, accounts, rows, cash, snaps, floating_profit, inputs)


def build_overview(
    ctx: AnalyticsContext,
    symbol: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    granularity: str = "daily",
) -> dict:
    tz = ctx.tz
    acc_objs = [a for a, _ in ctx.accounts]
    currencies = {a.currency for a in acc_objs if a.currency}
    currency = next(iter(currencies)) if len(currencies) == 1 else None
    mixed_currencies = len(currencies) > 1
    connected = sum(1 for a in acc_objs if a.status == "connected")

    scoped_rows = ctx.rows
    if symbol:
        q = symbol.strip().lower()
        scoped_rows = [t for t in scoped_rows if q in t.symbol.lower()]

    filtered_trades = filter_range(scoped_rows, tz, date_from, date_to)
    filtered_cash = [b for b in ctx.cash if _in_date_range(local_date(b.time, tz), date_from, date_to)]

    today_local = datetime.now(timezone.utc).astimezone(tz).date()
    today_trades = [t for t in scoped_rows if local_date(t.close_time, tz) == today_local]
    today_m = metrics(today_trades)

    summary = metrics(filtered_trades)
    cur_inputs = (
        ctx.inputs
        if not symbol
        else CurveInputs(scoped_rows, ctx.cash, ctx.snaps, ctx.inputs.current_balance, ctx.inputs.current_equity, tz)
    )
    curve_out = curves(cur_inputs, date_from, date_to, today_local)
    max_dd = curve_out["max_drawdown"]
    max_dd_pct = curve_out["max_drawdown_pct"]

    daily_rows = bucket(filtered_trades, tz, "daily", filtered_cash)
    weekly_rows = bucket(filtered_trades, tz, "weekly", filtered_cash)
    monthly_rows = bucket(filtered_trades, tz, "monthly", filtered_cash)
    yearly_rows = bucket(filtered_trades, tz, "yearly", filtered_cash)
    trade_days = [d for d in daily_rows if d["trades"] > 0]
    best_day = max(trade_days, key=lambda d: d["net"]) if trade_days else None
    worst_day = min(trade_days, key=lambda d: d["net"]) if trade_days else None
    syms = by_symbol(filtered_trades)
    most_prof = syms[0] if syms else None
    least_prof = min(syms, key=lambda x: (x["net"], x["symbol"])) if syms else None

    summary["max_drawdown"] = max_dd
    summary["max_drawdown_pct"] = max_dd_pct
    summary["deposits"] = r2(sum(b.amount for b in filtered_cash if b.amount > 0))
    summary["withdrawals"] = r2(-sum(b.amount for b in filtered_cash if b.amount < 0))
    summary["trading_days"] = len(trade_days)
    summary["best_day"] = {"key": best_day["key"], "net": best_day["net"]} if best_day else None
    summary["worst_day"] = {"key": worst_day["key"], "net": worst_day["net"]} if worst_day else None
    summary["most_profitable"] = {"symbol": most_prof["symbol"], "net": most_prof["net"]} if most_prof else None
    summary["least_profitable"] = {"symbol": least_prof["symbol"], "net": least_prof["net"]} if least_prof else None

    gran_map = {"daily": daily_rows, "weekly": weekly_rows, "monthly": monthly_rows, "yearly": yearly_rows}

    return {
        "has_accounts": len(acc_objs) > 0,
        "has_trades": len(ctx.rows) > 0,
        "currency": currency,
        "mixed_currencies": mixed_currencies,
        "accounts": {
            "total": len(acc_objs),
            "connected": connected,
            "balance": ctx.inputs.current_balance,
            "equity": ctx.inputs.current_equity,
            "floating_profit": ctx.floating_profit,
        },
        "today": {
            "profit": today_m["gross_profit"],
            "loss": today_m["gross_loss"],
            "net": today_m["net_profit"],
            "total_profit": today_m["gross_profit"],
            "total_loss": today_m["gross_loss"],
            "net_profit": today_m["net_profit"],
            "trades": today_m["trades"],
            "wins": today_m["wins"],
            "losses": today_m["losses"],
        },
        "summary": summary,
        "curve": curve_out["points"],
        "curves": curve_out["points"],
        "daily": daily_rows,
        "weekly": weekly_rows,
        "monthly": monthly_rows,
        "yearly": yearly_rows,
        "buckets": gran_map.get(granularity, daily_rows),
        "by_symbol": syms,
        "by_session": by_session(filtered_trades),
        "by_side": by_side(filtered_trades),
        "by_weekday": by_weekday(filtered_trades, tz),
    }


def overview(
    db: Session,
    user: User,
    account_id: uuid.UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    granularity: str = "daily",
    symbol: str | None = None,
) -> dict:
    ctx = load_context(db, user, account_id, date_from, date_to)
    return build_overview(ctx, symbol, date_from, date_to, granularity)


def compare_accounts(
    db: Session,
    user: User,
    date_from: date | None = None,
    date_to: date | None = None,
) -> list[dict]:
    validate_dates(date_from, date_to)
    tz = ZoneInfo(user.timezone)
    accounts = db.execute(
        select(MT5Account, Broker.name)
        .join(Broker, MT5Account.broker_id == Broker.id)
        .where(MT5Account.user_id == user.id)
        .order_by(MT5Account.created_at)
    ).all()
    if not accounts:
        return []

    acc_ids = [a.id for a, _ in accounts]
    trades_db = db.scalars(
        select(Trade).where(Trade.account_id.in_(acc_ids), Trade.status == "closed", Trade.close_time.is_not(None))
    ).all()
    deals_db = db.scalars(select(Deal).where(Deal.account_id.in_(acc_ids), Deal.kind == "balance")).all()
    snaps_db = db.scalars(select(AccountSnapshot).where(AccountSnapshot.account_id.in_(acc_ids))).all()

    today_local = datetime.now(timezone.utc).astimezone(tz).date()
    out = []
    for acc, broker_name in accounts:
        t_rows = _to_trade_rows([t for t in trades_db if t.account_id == acc.id], {acc.id: acc.display_name})
        b_rows = _to_balance_rows([d for d in deals_db if d.account_id == acc.id])
        s_rows = _to_snap_rows([s for s in snaps_db if s.account_id == acc.id])
        filtered = filter_range(t_rows, tz, date_from, date_to)
        m = metrics(filtered)
        c_out = curves(
            CurveInputs(t_rows, b_rows, s_rows, float(acc.balance), float(acc.equity), tz),
            date_from,
            date_to,
            today_local,
        )
        out.append({
            "id": str(acc.id),
            "display_name": acc.display_name,
            "broker_name": broker_name,
            "login": acc.login,
            "status": acc.status,
            "currency": acc.currency,
            "leverage": acc.leverage,
            "balance": float(acc.balance),
            "equity": float(acc.equity),
            "trades": m["trades"],
            "wins": m["wins"],
            "losses": m["losses"],
            "win_rate": m["win_rate"],
            "gross_profit": m["gross_profit"],
            "gross_loss": m["gross_loss"],
            "net_profit": m["net_profit"],
            "profit_factor": m["profit_factor"],
            "avg_rr": m["avg_rr"] or 0.0,
            "total_lots": m["total_lots"],
            "max_drawdown": c_out["max_drawdown"],
            "max_drawdown_pct": c_out["max_drawdown_pct"] or 0.0,
        })
    return out


def calendar_month(
    db: Session,
    user: User,
    month: str | None = None,
    account_id: uuid.UUID | None = None,
) -> dict:
    check_owned_account(db, user, account_id)
    tz = ZoneInfo(user.timezone)
    if month is None:
        today_local = datetime.now(timezone.utc).astimezone(tz).date()
        month = f"{today_local.year:04d}-{today_local.month:02d}"
    try:
        year_s, mon_s = month.split("-")
        year, mon = int(year_s), int(mon_s)
        if not (1 <= mon <= 12):
            raise ValueError
    except ValueError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "month must be YYYY-MM")

    ctx = load_context(db, user, account_id, None, None)
    if not ctx.accounts:
        return {
            "month": month,
            "timezone": user.timezone,
            "month_net": 0.0,
            "month_trades": 0,
            "winning_days": 0,
            "losing_days": 0,
            "days": [],
        }

    t_rows = [
        t for t in ctx.rows
        if (d := local_date(t.close_time, tz)).year == year and d.month == mon
    ]
    b_rows = [
        b for b in ctx.cash
        if (d := local_date(b.time, tz)).year == year and d.month == mon
    ]
    daily_rows = bucket(t_rows, tz, "daily", b_rows)
    days = [
        {
            "date": r["period"],
            "trades": r["trades"],
            "wins": r["wins"],
            "losses": r["losses"],
            "breakeven": r["breakeven"],
            "gross_profit": r["gross_profit"],
            "gross_loss": r["gross_loss"],
            "net_profit": r["net_profit"],
            "deposits": r["deposits"],
            "withdrawals": r["withdrawals"],
        }
        for r in daily_rows
    ]
    return {
        "month": month,
        "timezone": user.timezone,
        "month_net": r2(sum(d["net_profit"] for d in days)),
        "month_trades": sum(d["trades"] for d in days),
        "winning_days": sum(1 for d in days if d["net_profit"] > 0),
        "losing_days": sum(1 for d in days if d["net_profit"] < 0),
        "days": days,
    }
