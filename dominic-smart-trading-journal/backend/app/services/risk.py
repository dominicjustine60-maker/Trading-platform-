"""Risk monitoring. ALERT ONLY: this module never opens, closes or changes a trade."""
import logging
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import MT5Account, Notification, Position, RiskSettings, Trade, User
from .analytics import load_context
from .analytics_core import TradeRow, bucket, curves, day_bounds, filter_range, metrics
from .risk_core import KIND, TITLES, consistency, evaluate

log = logging.getLogger("dstj.risk")
FIELDS = ("daily_profit_target", "daily_max_loss", "max_drawdown_pct", "risk_per_trade_pct", "max_trades_per_day")


def get_settings(db: Session, user: User) -> RiskSettings:
    row = db.scalar(select(RiskSettings).where(RiskSettings.user_id == user.id))
    if row is None:                      # users created before risk settings existed
        row = RiskSettings(user_id=user.id)
        db.add(row)
        db.commit()
        db.refresh(row)
    return row


def limits_dict(row: RiskSettings) -> dict:
    out = {}
    for k in FIELDS:
        v = getattr(row, k)
        out[k] = None if v is None else (int(v) if k == "max_trades_per_day" else float(v))
    return out


def _accounts(db: Session, user: User, account_id) -> list[MT5Account]:
    q = select(MT5Account).where(MT5Account.user_id == user.id)
    if account_id:
        q = q.where(MT5Account.id == account_id)
    return list(db.scalars(q))


def gather_facts(db: Session, user: User, accounts: list, account_id, now: datetime, *, full: bool, need_dd: bool) -> dict:
    tz = ZoneInfo(user.timezone)
    ids = [a.id for a in accounts]
    today = now.astimezone(tz).date()
    start, end = day_bounds(today, tz)
    nets = [float(x) for x in db.scalars(select(Trade.net_profit).where(
        Trade.account_id.in_(ids), Trade.status == "closed", Trade.close_time >= start, Trade.close_time < end))]
    opened = db.scalar(select(func.count()).select_from(Trade).where(
        Trade.account_id.in_(ids), Trade.open_time >= start, Trade.open_time < end)) or 0
    floats = [float(p) + float(s) for p, s in db.execute(select(Position.profit, Position.swap).where(
        Position.account_id.in_(ids), Position.kind == "position"))]
    balance = sum(float(a.balance or 0) for a in accounts)
    worst = max([-n for n in nets + floats if n < 0], default=0.0)
    currencies = {a.currency for a in accounts if a.currency}
    facts = {"realized_today": sum(nets), "floating": sum(floats), "trades_opened_today": opened, "balance": balance,
             "worst_loss_pct": (worst / balance * 100) if balance > 0 else None,
             "drawdown_pct": None, "max_drawdown_pct": None, "consistency": None,
             "mixed": len(currencies) > 1, "currency": next(iter(currencies)) if len(currencies) == 1 else None}
    if full or need_dd:
        ctx = load_context(db, user, account_id, None, None)
        cur = curves(ctx.inputs, None, None)
        facts["drawdown_pct"] = cur["points"][-1]["drawdown_pct"] if cur["points"] else 0.0
        facts["max_drawdown_pct"] = cur["max_drawdown_pct"]
        if full:
            last30 = filter_range(ctx.rows, tz, today - timedelta(days=29), today)
            facts["consistency"] = consistency(bucket(last30, tz, "daily"))
    return facts


def risk_status(db: Session, user: User, account_id=None, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    limits = limits_dict(get_settings(db, user))
    accounts = _accounts(db, user, account_id)
    facts = gather_facts(db, user, accounts, account_id, now, full=True, need_dd=True)
    items = evaluate(limits, facts)
    loss = next(i for i in items if i["key"] == "daily_max_loss")
    return {
        "alert_only": True, "settings": limits, "items": items,
        "alerts": [i for i in items if i["state"] in ("breached", "reached")],
        "warnings": [i for i in items if i["state"] == "warning"],
        "daily_risk_utilization": loss["utilization"],
        "consistency": facts["consistency"],
        "today": {"realized": round(facts["realized_today"], 2), "floating": round(facts["floating"], 2),
                  "trades_opened": facts["trades_opened_today"], "balance": round(facts["balance"], 2)},
        "currency": facts["currency"], "mixed_currencies": facts["mixed"],
    }


def _already_sent(db: Session, user: User, kind: str, start, end) -> bool:
    return db.scalar(select(Notification.id).where(Notification.user_id == user.id, Notification.kind == kind,
                                                    Notification.created_at >= start,
                                                    Notification.created_at < end).limit(1)) is not None


def raise_alerts(db: Session, user: User, now: datetime | None = None) -> list[str]:
    """Creates at most one notification per limit per local day. Returns the kinds it created."""
    now = now or datetime.now(timezone.utc)
    row = db.scalar(select(RiskSettings).where(RiskSettings.user_id == user.id))
    if row is None:
        return []
    limits = limits_dict(row)
    if all(v is None for v in limits.values()):
        return []
    accounts = _accounts(db, user, None)
    if not accounts:
        return []
    facts = gather_facts(db, user, accounts, None, now, full=False, need_dd=limits["max_drawdown_pct"] is not None)
    tz = ZoneInfo(user.timezone)
    start, end = day_bounds(now.astimezone(tz).date(), tz)
    created = []
    for it in evaluate(limits, facts):
        if it["state"] not in ("breached", "reached"):
            continue
        kind = KIND[it["key"]]
        if _already_sent(db, user, kind, start, end):
            continue
        db.add(Notification(user_id=user.id, kind=kind, title=TITLES[kind], body=it["message"]))
        created.append(kind)
    if created:
        db.commit()
    return created


def raise_daily_report(db: Session, user: User, now: datetime | None = None) -> bool:
    """One 'daily report available' notification per local day, for the previous day, if it had closed trades."""
    now = now or datetime.now(timezone.utc)
    tz = ZoneInfo(user.timezone)
    day = now.astimezone(tz).date() - timedelta(days=1)
    prefix = f"Daily report {day.isoformat()}"
    if db.scalar(select(Notification.id).where(Notification.user_id == user.id, Notification.kind == "daily_report",
                                               Notification.title.startswith(prefix)).limit(1)):
        return False
    ids = list(db.scalars(select(MT5Account.id).where(MT5Account.user_id == user.id)))
    if not ids:
        return False
    start, end = day_bounds(day, tz)
    rows = [TradeRow("", "", "buy", 0, 0, 0, 0, r.open_time, r.close_time, float(r.net_profit), float(r.net_profit), 0, 0)
            for r in db.execute(select(Trade.open_time, Trade.close_time, Trade.net_profit).where(
                Trade.account_id.in_(ids), Trade.status == "closed", Trade.close_time >= start, Trade.close_time < end))]
    if not rows:
        return False
    m = metrics(rows)
    db.add(Notification(user_id=user.id, kind="daily_report", title=f"{prefix}: {m['net_profit']:+.2f}",
                        body=f"{m['trades']} trades, {m['wins']} wins, {m['losses']} losses, win rate {m['win_rate']:.1f}%. "
                             "Open the Reports page to download it as a PDF."))
    db.commit()
    return True
