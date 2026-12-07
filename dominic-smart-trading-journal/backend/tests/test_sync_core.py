from dataclasses import dataclass
from datetime import date, datetime, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.services.sync_core import build_trade, day_bounds, local_date, vwap


@dataclass
class FakeDeal:
    deal_ticket: int
    kind: str
    entry: str | None
    symbol: str | None
    volume: Decimal
    price: Decimal
    profit: Decimal
    commission: Decimal
    swap: Decimal
    sl: Decimal
    tp: Decimal
    magic: int
    comment: str | None
    time: datetime


def d(ticket, kind, entry, vol, price, profit=0, comm=0, swap=0, sl=0, tp=0, mins=0, symbol="EURUSD"):
    return FakeDeal(
        deal_ticket=ticket,
        kind=kind,
        entry=entry,
        symbol=symbol,
        volume=Decimal(str(vol)),
        price=Decimal(str(price)),
        profit=Decimal(str(profit)),
        commission=Decimal(str(comm)),
        swap=Decimal(str(swap)),
        sl=Decimal(str(sl)),
        tp=Decimal(str(tp)),
        magic=0,
        comment="test",
        time=datetime(2026, 11, 10, 10, mins, tzinfo=timezone.utc),
    )


def test_build_trade_requires_opening_deal():
    out_only = [d(2, "sell", "out", "0.10", "1.105", profit="50")]
    assert build_trade(out_only) is None


def test_build_trade_partial_then_full_close_and_vwap():
    d_in = d(1, "buy", "in", "1.00", "1.10000", comm="-1.00", sl="1.095", tp="1.115", mins=0)
    d_out1 = d(2, "sell", "out", "0.40", "1.10500", profit="20.00", comm="-0.40", mins=10)
    open_trade = build_trade([d_in, d_out1])
    assert open_trade["status"] == "open"
    assert open_trade["close_time"] is None
    assert open_trade["gross_profit"] == Decimal("20.00")

    d_out2 = d(3, "sell", "out", "0.60", "1.11000", profit="45.00", comm="-0.60", swap="-0.25", mins=20)
    closed = build_trade([d_out2, d_in, d_out1])
    assert closed["status"] == "closed"
    assert closed["close_price"] == Decimal("1.10800")
    assert closed["net_profit"] == Decimal("62.75")
    assert closed["duration_seconds"] == 1200


def test_vwap_and_timezone_day_bounds():
    rows = [d(1, "buy", "in", "0.20", "1.10000"), d(2, "buy", "in", "0.80", "1.10500")]
    assert vwap(rows) == Decimal("1.10400")

    tz = ZoneInfo("Africa/Dar_es_Salaam")
    dt = datetime(2026, 11, 10, 22, 30, tzinfo=timezone.utc)
    assert local_date(dt, tz) == date(2026, 11, 11)
    start, end = day_bounds(date(2026, 11, 11), tz)
    assert start == datetime(2026, 11, 10, 21, 0, tzinfo=timezone.utc)
    assert end == datetime(2026, 11, 11, 21, 0, tzinfo=timezone.utc)
