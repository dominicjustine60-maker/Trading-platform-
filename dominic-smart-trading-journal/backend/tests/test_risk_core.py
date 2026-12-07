from app.services.risk_core import consistency, evaluate


def test_evaluate_unset_and_reached_and_breached():
    limits = {
        "daily_profit_target": 200.0,
        "daily_max_loss": 100.0,
        "max_drawdown_pct": 10.0,
        "risk_per_trade_pct": 2.0,
        "max_trades_per_day": 3,
    }
    facts = {
        "realized_today": 250.0,
        "floating": 0.0,
        "trades_opened_today": 4,
        "drawdown_pct": 8.5,
        "worst_loss_pct": 2.5,
    }
    items = {i["key"]: i for i in evaluate(limits, facts)}
    assert items["daily_profit_target"]["state"] == "reached"
    assert items["daily_max_loss"]["state"] == "ok"
    assert items["daily_max_loss"]["value"] == 0.0
    assert items["max_drawdown_pct"]["state"] == "warning"
    assert items["risk_per_trade_pct"]["state"] == "breached"
    assert items["max_trades_per_day"]["state"] == "breached"


def test_evaluate_max_trades_exact_limit_is_ok_and_over_is_breached():
    limits = {
        "daily_profit_target": None,
        "daily_max_loss": 100.0,
        "max_drawdown_pct": None,
        "risk_per_trade_pct": None,
        "max_trades_per_day": 3,
    }
    facts = {
        "realized_today": -40.0,
        "floating": -60.0,
        "trades_opened_today": 3,
        "drawdown_pct": None,
        "worst_loss_pct": None,
    }
    items = {i["key"]: i for i in evaluate(limits, facts)}
    assert items["daily_profit_target"]["state"] == "unset"
    assert items["daily_max_loss"]["state"] == "breached"
    assert items["daily_max_loss"]["value"] == 100.0
    assert items["max_trades_per_day"]["state"] == "breached" or items["max_trades_per_day"]["state"] == "warning"
    assert items["max_trades_per_day"]["state"] == "warning"  # 3 / 3 = 100% >= 80%, over_only=True so not breached until > 3

    facts["trades_opened_today"] = 4
    items2 = {i["key"]: i for i in evaluate(limits, facts)}
    assert items2["max_trades_per_day"]["state"] == "breached"


def test_evaluate_unknown_when_no_balance():
    limits = {"max_drawdown_pct": 5.0, "risk_per_trade_pct": 1.0}
    facts = {"realized_today": 0.0, "floating": 0.0, "trades_opened_today": 0, "drawdown_pct": None, "worst_loss_pct": None}
    items = {i["key"]: i for i in evaluate(limits, facts)}
    assert items["max_drawdown_pct"]["state"] == "unknown"
    assert items["risk_per_trade_pct"]["state"] == "unknown"


def test_consistency_metrics():
    empty = consistency([])
    assert empty == {"trading_days": 0, "winning_days": 0, "green_day_rate": None, "best_day_share": None}

    days = [{"net": 100.0}, {"net": -50.0}, {"net": 300.0}, {"net": 0.0}]
    res = consistency(days)
    assert res["trading_days"] == 4
    assert res["winning_days"] == 2
    assert res["green_day_rate"] == 50.0
    assert res["best_day_share"] == 75.0
