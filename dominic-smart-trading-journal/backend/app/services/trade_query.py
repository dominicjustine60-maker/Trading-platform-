"""Filter conditions shared by the trade list and the trade reports."""
from datetime import date

from sqlalchemy import func

from ..models import MT5Account, Trade, User
from .analytics_core import day_bounds


def trade_conditions(user: User, tz, *, account_id=None, status_filter: str | None = None, symbol: str | None = None,
                     side: str | None = None, result: str | None = None, date_from: date | None = None,
                     date_to: date | None = None) -> list:
    when = func.coalesce(Trade.close_time, Trade.open_time)
    conds = [MT5Account.user_id == user.id]          # every query is limited to the logged-in user
    if account_id:
        conds.append(Trade.account_id == account_id)
    if status_filter:
        conds.append(Trade.status == status_filter)
    if symbol:
        conds.append(Trade.symbol.icontains(symbol, autoescape=True))
    if side:
        conds.append(Trade.side == side)
    if result == "win":
        conds.append(Trade.net_profit > 0)
    elif result == "loss":
        conds.append(Trade.net_profit < 0)
    elif result == "breakeven":
        conds.append(Trade.net_profit == 0)
    if date_from:
        conds.append(when >= day_bounds(date_from, tz)[0])
    if date_to:
        conds.append(when < day_bounds(date_to, tz)[1])
    return conds
