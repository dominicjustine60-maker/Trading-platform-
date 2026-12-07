"""Risk rules as pure functions (standard library only). ALERT ONLY: nothing here can trade.

How each limit is measured
- Daily profit target : realised net P/L of trades closed today (local date).
- Daily maximum loss  : today's realised net P/L PLUS the floating P/L of open positions. Only a loss counts.
- Maximum drawdown    : the current drawdown from the equity peak (deposits/withdrawals excluded).
- Risk per trade      : the largest single loss today (closed, or still floating) as a percent of the balance.
                        It is measured from real losses, not planned risk, because the EA does not send tick values.
- Maximum trades/day  : trades OPENED today (closed or still open). Going over the number is a breach.
A limit is "warning" from 80% used and "breached" at 100% (for trades per day: above the number).
"""
WARN_AT = 80.0

TITLES = {
    "profit_target_reached": "Daily profit target reached",
    "daily_loss_limit": "Daily loss limit reached",
    "drawdown_limit": "Maximum drawdown limit reached",
    "risk_per_trade_limit": "Risk per trade limit exceeded",
    "max_trades_limit": "Maximum trades per day exceeded",
}
KIND = {"daily_profit_target": "profit_target_reached", "daily_max_loss": "daily_loss_limit",
        "max_drawdown_pct": "drawdown_limit", "risk_per_trade_pct": "risk_per_trade_limit",
        "max_trades_per_day": "max_trades_limit"}
ONLY = " The journal only warns you; it never closes or changes trades."


def _m(x: float) -> str:
    return f"{x:,.2f}"


def _item(key, label, unit, limit, value, *, over_only=False):
    base = {"key": key, "label": label, "unit": unit, "limit": limit, "value": value,
            "utilization": None, "state": "unset", "message": "No limit set."}
    if limit is None:
        return base
    if value is None:
        return {**base, "state": "unknown", "message": "Not enough data yet (needs a balance from a connected terminal)."}
    util = value / limit * 100
    breached = value > limit if over_only else value >= limit
    state = "breached" if breached else ("warning" if util >= WARN_AT else "ok")
    return {**base, "utilization": round(util, 1), "state": state}


def evaluate(limits: dict, facts: dict) -> list[dict]:
    items = []

    # 1. profit target
    target, realized = limits.get("daily_profit_target"), facts["realized_today"]
    it = {"key": "daily_profit_target", "label": "Daily profit target", "unit": "amount", "limit": target,
          "value": round(realized, 2), "utilization": None, "state": "unset", "message": "No limit set."}
    if target is not None:
        it["utilization"] = round(max(realized, 0) / target * 100, 1)
        reached = realized >= target
        it["state"] = "reached" if reached else "ok"
        it["message"] = (f"Today's profit is {_m(realized)}, which reaches your target of {_m(target)}." if reached
                         else f"{_m(realized)} of {_m(target)} so far today.")
    items.append(it)

    # 2. daily maximum loss (realised + floating)
    limit = limits.get("daily_max_loss")
    loss = max(0.0, -(realized + facts["floating"]))
    it = _item("daily_max_loss", "Daily maximum loss", "amount", limit, round(loss, 2))
    if it["state"] == "breached":
        it["message"] = f"Today's loss, including open trades, is {_m(loss)}. This reaches your daily limit of {_m(limit)}." + ONLY
    elif limit is not None:
        it["message"] = f"Today's loss is {_m(loss)}: {it['utilization']:.0f}% of your {_m(limit)} limit."
    items.append(it)

    # 3. maximum drawdown
    limit = limits.get("max_drawdown_pct")
    dd = facts.get("drawdown_pct")
    it = _item("max_drawdown_pct", "Maximum drawdown", "percent", limit, None if dd is None else round(dd, 2))
    if it["state"] == "breached":
        it["message"] = f"Current drawdown is {dd:.2f}%, at or above your {limit:g}% limit." + ONLY
    elif it["state"] in ("ok", "warning"):
        it["message"] = f"Current drawdown is {dd:.2f}%: {it['utilization']:.0f}% of your {limit:g}% limit."
    items.append(it)

    # 4. risk per trade
    limit = limits.get("risk_per_trade_pct")
    w = facts.get("worst_loss_pct")
    it = _item("risk_per_trade_pct", "Risk per trade", "percent", limit, None if w is None else round(w, 2))
    if it["state"] == "breached":
        it["message"] = f"Your largest loss today is {w:.2f}% of the balance, at or above your {limit:g}% limit." + ONLY
    elif it["state"] in ("ok", "warning"):
        it["message"] = f"Largest loss today is {w:.2f}% of the balance (limit {limit:g}%)."
    items.append(it)

    # 5. maximum trades per day
    limit = limits.get("max_trades_per_day")
    n = facts["trades_opened_today"]
    it = _item("max_trades_per_day", "Maximum trades per day", "count", limit, n, over_only=True)
    if it["state"] == "breached":
        it["message"] = f"You opened {n} trades today, more than your limit of {limit}." + ONLY
    elif limit is not None:
        it["message"] = f"{n} of {limit} trades opened today."
    items.append(it)
    return items


def consistency(days: list[dict]) -> dict:
    """days: daily buckets (each with 'net'). Winning-day rate and how concentrated the profit is."""
    n = len(days)
    winners = [d["net"] for d in days if d["net"] > 0]
    total_pos = sum(winners)
    return {"trading_days": n, "winning_days": len(winners),
            "green_day_rate": round(len(winners) / n * 100, 1) if n else None,
            "best_day_share": round(max(winners) / total_pos * 100, 1) if winners else None}
