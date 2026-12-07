"""Pure trade-synchronisation maths (standard library only), testable without a database."""
from datetime import date, datetime, time as dtime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

D0 = Decimal("0")
EPS = Decimal("0.0001")
TRADE_KINDS = ("buy", "sell")
OUT_ENTRIES = ("out", "inout", "out_by")
RECENT = timedelta(hours=1)


def aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def q2(x) -> Decimal:
    return Decimal(str(x)).quantize(Decimal("0.01"))


def q5(x) -> Decimal:
    return Decimal(str(x)).quantize(Decimal("0.00001"))


def from_ts(ts: int) -> datetime:
    return datetime.fromtimestamp(ts, tz=timezone.utc)


def local_date(dt: datetime, tz: ZoneInfo) -> date:
    return aware(dt).astimezone(tz).date()


def day_bounds(d: date, tz: ZoneInfo) -> tuple[datetime, datetime]:
    start = datetime.combine(d, dtime.min, tzinfo=tz).astimezone(timezone.utc)
    end = datetime.combine(d + timedelta(days=1), dtime.min, tzinfo=tz).astimezone(timezone.utc)
    return start, end


def vwap(rows) -> Decimal | None:
    vol = sum((r.volume for r in rows), D0)
    if vol <= 0:
        return None
    return q5(sum((r.price * r.volume for r in rows), D0) / vol)


def build_trade(deals) -> dict | None:
    """Pure function: turns the deals of ONE position into the fields of a trade row."""
    deals = sorted(deals, key=lambda d: (aware(d.time), d.deal_ticket))
    ins = [d for d in deals if d.entry == "in"]
    if not ins:
        return None
    outs = [d for d in deals if d.entry in OUT_ENTRIES]
    in_vol = sum((d.volume for d in ins), D0)
    out_vol = sum((d.volume for d in outs), D0)
    closed = bool(outs) and out_vol + EPS >= in_vol
    gross = sum((d.profit for d in deals), D0)
    commission = sum((d.commission for d in deals), D0)
    swap = sum((d.swap for d in deals), D0)
    open_time = aware(ins[0].time)
    close_time = aware(outs[-1].time) if closed else None
    return dict(
        symbol=ins[0].symbol or "",
        side=ins[0].kind,
        volume=in_vol,
        open_price=vwap(ins),
        close_price=vwap(outs) if outs else None,
        sl=next((d.sl for d in reversed(deals) if d.sl), None),
        tp=next((d.tp for d in reversed(deals) if d.tp), None),
        open_time=open_time,
        close_time=close_time,
        duration_seconds=int((close_time - open_time).total_seconds()) if close_time else None,
        gross_profit=gross,
        commission=commission,
        swap=swap,
        net_profit=gross + commission + swap,
        magic=ins[0].magic or 0,
        comment=ins[0].comment,
        status="closed" if closed else "open",
    )
