from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from app.services.analytics_core import (
    BalanceRow,
    CurveInputs,
    SnapshotRow,
    TradeRow,
    bucket,
    by_session,
    by_symbol,
    curves,
    metrics,
)

TZ = ZoneInfo("Africa/Dar_es_Salaam")


def tr(close_dt, net, symbol="EURUSD", side="buy", vol=0.1, dur=600, open_dt=None):
    open_dt = open_dt or close_dt
    return TradeRow(
        account_name="Gold",
        symbol=symbol,
        side=side,
        volume=vol,
        open_price=1.1,
        close_price=1.11,
        sl=0.0,
        open_time=open_dt,
        close_time=close_dt,
        gross_profit=net,
        net_profit=net,
        commission=0.0,
        swap=0.0,
        duration_seconds=dur,
    )


def test_metrics_and_streaks():
    rows = [
        tr(datetime(2026, 11, 1, 10, 0, tzinfo=timezone.utc), 100.0),
        tr(datetime(2026, 11, 1, 11, 0, tzinfo=timezone.utc), 50.0),
        tr(datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc), -30.0),
        tr(datetime(2026, 11, 1, 13, 0, tzinfo=timezone.utc), 0.0),
        tr(datetime(2026, 11, 1, 14, 0, tzinfo=timezone.utc), -20.0),
        tr(datetime(2026, 11, 1, 15, 0, tzinfo=timezone.utc), -10.0),
    ]
    m = metrics(rows)
    assert m["trades"] == 6
    assert m["wins"] == 2 and m["losses"] == 3 and m["breakeven"] == 1
    assert m["win_rate"] == 33.3
    assert m["gross_profit"] == 150.0 and m["gross_loss"] == -60.0 and m["net_profit"] == 90.0
    assert m["profit_factor"] == 2.5
    assert m["avg_win"] == 75.0 and m["avg_loss"] == 20.0 and m["avg_rr"] == 3.75
    assert m["expectancy"] == 15.0
    assert m["best_trade"] == 100.0 and m["worst_trade"] == -30.0
    assert m["max_win_streak"] == 2 and m["max_loss_streak"] == 2


def test_buckets_use_user_local_date():
    t = tr(datetime(2026, 11, 10, 22, 30, tzinfo=timezone.utc), 40.0)
    daily = bucket([t], TZ, "daily")
    assert len(daily) == 1 and daily[0]["period"] == "2026-11-11" and daily[0]["key"] == "2026-11-11"
    weekly = bucket([t], TZ, "weekly")
    assert weekly[0]["period"] == "2026-11-09"
    monthly = bucket([t], TZ, "monthly")
    assert monthly[0]["period"] == "2026-11"


def test_drawdown_ignores_deposits_and_withdrawals():
    d1 = datetime(2026, 11, 1, 10, 0, tzinfo=timezone.utc)
    d2 = datetime(2026, 11, 2, 10, 0, tzinfo=timezone.utc)
    d3 = datetime(2026, 11, 3, 10, 0, tzinfo=timezone.utc)
    d4 = datetime(2026, 11, 4, 10, 0, tzinfo=timezone.utc)

    cash = [BalanceRow(d1, 1000.0), BalanceRow(d4, -500.0)]
    trades = [tr(d2, 200.0), tr(d3, -120.0)]
    out = curves(CurveInputs(trades, cash, [], 580.0, 580.0, TZ), today=date(2026, 11, 4))
    assert out["max_drawdown"] == 120.0
    assert out["max_drawdown_pct"] == 10.0
    assert out["points"][-1]["balance"] == 580.0


def test_symbol_and_session_breakdowns():
    rows = [
        tr(datetime(2026, 11, 1, 9, 0, tzinfo=timezone.utc), 40.0, symbol="XAUUSD", open_dt=datetime(2026, 11, 1, 8, 0, tzinfo=timezone.utc)),
        tr(datetime(2026, 11, 1, 14, 0, tzinfo=timezone.utc), -10.0, symbol="EURUSD", open_dt=datetime(2026, 11, 1, 13, 0, tzinfo=timezone.utc)),
    ]
    syms = by_symbol(rows)
    assert [s["key"] for s in syms] == ["XAUUSD", "EURUSD"]
    sess = {s["key"]: s for s in by_session(rows)}
    assert sess["london"]["net_profit"] == 40.0
    assert sess["overlap"]["net_profit"] == -10.0


def test_snapshot_floating_equity_updates_curve():
    d1 = datetime(2026, 11, 1, 10, 0, tzinfo=timezone.utc)
    snaps = [SnapshotRow(d1, balance=1000.0, equity=900.0)]
    out = curves(CurveInputs([], [], snaps, 1000.0, 1000.0, TZ), today=date(2026, 11, 2))
    assert out["points"][0]["equity"] == 900.0 and out["max_drawdown"] == 100.0 and out["max_drawdown_pct"] == 10.0
